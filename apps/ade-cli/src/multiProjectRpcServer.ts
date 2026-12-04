import { accountRepoScopeKey as repoScopeKeyOf } from "../../desktop/src/shared/accountSettingsScope";
import { pickLiveCheckout } from "../../desktop/src/shared/crossMachineHandoff";
import { BRAND } from "../../desktop/src/shared/brand";
import { BotCallError, readBotsCallParams, type BotHostRouter } from "./services/bots/botHostRouter";
import { BOTS_SUBSCRIBE_CHAT_EVENTS_METHOD, BOTS_UNSUBSCRIBE_CHAT_EVENTS_METHOD, subscribeBotChatEvents } from "./services/bots/botChatEventRpc";
import { BOTS_SCOPE_PROJECT_ID, botsScopePersonScreenRefusal, botsScopeProjectCommandRefusal, isBotsScopeRoot } from "./services/bots/botsScopeRouting";
import { botsCallRefusal, botsScreenStopRefusal, type BotsCallCaller } from "../../desktop/src/main/services/adeActions/actionPolicy";
import { runBotsRemoteCommand, type BotsSyncHost } from "./services/sync/botRemoteCommands";
import { BOT_ASK_MAX_TEXT_CHARS, isBotId, type BotAskArgs } from "../../desktop/src/shared/types/bots";
import { recordMachinesForgotten } from "../../desktop/src/main/services/remoteRuntime/machinesForgottenMarker";
import { readGitOriginUrl as readCheckoutOriginUrl } from "../../desktop/src/main/services/projects/recentProjectSummary";
import { repositoryKeysOnThisComputer, sameRepositoryOnThisComputer, withMainFolders } from "./services/projects/accountProjectAliases";
import type { BrainKeepAwakeService } from "./services/power/brainKeepAwakeService";
import { brainPingReply } from "./services/runtime/brainLoopWatchdog";
import { CHAT_LAUNCH_KINDS } from "../../desktop/src/shared/types/chatLaunch";
import { MACHINE_SCOPE_DOMAINS, MACHINE_SCOPE_PROJECT_ID, machineScopeActionAllowed, machineScopeRefusalMessage } from "../../desktop/src/shared/machineScope";
import { readDeletedChatOnDisk } from "../../desktop/src/main/services/chat/deletedChats";
import { resolveCurrentCliEntry } from "./lib/cliDelegation";
import { isInsideTempFolder } from "../../desktop/src/main/services/shared/pathCompare";
import { checkHostReachability } from "./services/sync/hostReachabilityCheck";
import { ACTION_NOT_CALLABLE_CODE, encodeCodedErrorMessage } from "../../desktop/src/shared/codedError";
import { captureError } from "../../desktop/src/shared/sentry/capture";
import { markExpected } from "../../desktop/src/shared/expectedError";
import { createAdeRpcRequestHandler } from "./adeRpcServer";
import { conditionalActionResult } from "./conditionalActionResult";
import { CONDITIONAL_ACTION_IF_NONE_MATCH_PARAM, CONDITIONAL_ACTION_PARAM } from "../../desktop/src/shared/conditionalActionResult";
import { BACKGROUND_JOB_PARAM, backgroundJobFingerprint, createBackgroundActionJobs } from "./backgroundActionJobs";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { browseProjectDirectories } from "../../desktop/src/main/services/projects/projectBrowserService";
import { measureProjectCopySize } from "../../desktop/src/main/services/storage/projectCopySize";
import { forgetCliSessionsToReopen } from "../../desktop/src/main/services/pty/cliReopenAfterRestart";
import type { PrWatchRestSnapshot } from "../../desktop/src/main/services/prs/prWatchService";
import {
  getProjectDetail,
  getProjectWorkSummary,
} from "../../desktop/src/main/services/projects/projectDetailService";
import { inspectProjectPath } from "../../desktop/src/main/services/projects/projectPathInspector";
import { createProjectScaffoldService } from "../../desktop/src/main/services/projects/projectScaffoldService";
import { runGit } from "../../desktop/src/main/services/git/git";
import { githubExtraHeaderGitEnv } from "../../desktop/src/main/services/git/gitTransportAuth";
import type { SyncHostRecoveryResult } from "../../desktop/src/shared/types/syncHostRecovery";
import type { Logger } from "../../desktop/src/main/services/logging/logger";
import { ADE_ACCOUNT_DELETE_MACHINE_CONFIRMATION, isSearchDocKind } from "../../desktop/src/shared/types";
import type { UsageResetCreditKind } from "../../desktop/src/shared/types";
import type {
  AttentionPreferences,
  AttentionPresence,
  CloneProjectInput,
  CloneProjectResult,
  CreateProjectInput,
  ListMyGitHubReposInput,
  PersonalChatSubscribeEventsArgs,
  PersonalChatSubscribeEventsResult,
  ProjectBrowseInput,
  RuntimeActivityCounts,
  RuntimeActivitySummary,
  RuntimeUpdateImpact,
  SearchDocKind,
  SearchQueryResult,
  SearchResultItem,
} from "../../desktop/src/shared/types";
import type { BufferedEvent } from "./eventBuffer";
import {
  isHighVolumeRuntimeEvent,
  passesPtyDataFilter,
  readPtyDataIds,
  runtimeEventFrameLaneId,
} from "./runtimeEventVolume";
import { joinOrStartMachineUpdate } from "./services/runtime/machineUpdateInFlight";
import { normalizeUpdateTrack } from "../../desktop/src/shared/updateTrack";
import { computeRuntimeBuildHash as hashRuntimeBuild } from "./services/runtime/runtimeBuildIdentity";
import type { MachineUpdateAndRestartDeps } from "./services/runtime/machineUpdateAndRestart";
import {
  JsonRpcError,
  JsonRpcErrorCode,
  type JsonRpcHandler,
  type JsonRpcNotifyOptions,
  type JsonRpcRequest,
} from "./jsonrpc";
import { createConnectionFrameDemand } from "./connectionFrameDemand";
import { readAppControlFrameDemand } from "../../desktop/src/shared/appControlFrameDemand";
import { resolveMachineAdeLayout } from "./services/projects/machineLayout";
import { readAccountProjectListForRpc } from "./services/projects/accountProjectSync";
import { setAccountProjectMainCheckout } from "./services/projects/accountProjectMain";
import { peekSharedUsageTrackingService } from "../../desktop/src/main/services/usage/sharedUsageTracking";
import { readProjectFolderPresence, readProjectFolderStates } from "./services/projects/projectFolderPresence";
import { createProjectCopyRemoval } from "./services/projects/projectCopyRemoval";
import {
  clearProjectIconOverride,
  decodeProjectIconUpload,
  importProjectIconBytes,
  REMOTE_ICON_MAX_DATA_URL_BYTES,
  removeProjectIconOverride,
  resolveRemoteProjectIcon,
  type RemoteProjectIconRecordMode,
} from "./services/projects/projectIconResolver";
import type { MachineProjectRecords } from "./services/projects/projectRecords";
import type { ProjectRecordIconDecision } from "../../desktop/src/main/services/projects/projectRecordHost";
import {
  PROJECT_RECORD_ICON_MAX_VALUE_BYTES,
  projectRecordIconValue,
  projectRecordNameValue,
  type ProjectRecordIconValue,
  type ProjectRecordNamedValue,
} from "../../desktop/src/shared/projectRecord";
import {
  ProjectRegistry,
  SYSTEM_PROJECT_REGISTRATION,
  type ProjectId,
  type ProjectRecord,
  type ProjectRegistrationIntent,
  type ProjectRegistrationSource,
} from "./services/projects/projectRegistry";
import { ProjectScopeRegistry, type ProjectScope } from "./services/projects/projectScope";
import type { AdeRuntime } from "./bootstrap";
import type { SessionToolUseDesktopKind, SessionToolUseTool } from "../../desktop/src/shared/sessionToolUse";
import type { AndroidEmulatorEvent } from "../../desktop/src/shared/types/androidEmulator";
import type { AndroidMachineSettingsService } from "../../desktop/src/main/services/android/androidMachineSettingsService";
import { PersonalChatScope } from "./services/personalChats/personalChatScope";
import { readRuntimeBusyFacts, readRuntimePrWatchSnapshots, summarizeRuntimeActivity, summarizeRuntimeUpdateImpact } from "./services/runtime/runtimeWorkSummary";
import type { CloudBusyFacts } from "./services/power/cloudKeepAwake";
import { readSessionToolTypeFromDisk } from "./services/sync/rosterBuilder";
import { resolveAdeLayout } from "../../desktop/src/shared/adeLayout";
import { querySearchIndexReadOnly } from "../../desktop/src/main/services/search/searchIndexQuery";
import type { ProviderStatusReport } from "../../desktop/src/main/services/ai/providerStatusProbe";
import { PROVIDER_STATUS_CACHE_TTL_MS } from "../../desktop/src/main/services/ai/providerStatusDetails";
import { createHeadlessGitHubService } from "./headlessLinearServices";
import { createHeadlessAccountVaultBridge } from "./services/account/accountRuntimeLifecycle";
import { getMachineAccountStores } from "./services/account/machineAccountStores";
import { publicProjectRecord as publicProjectRecordFor } from "./services/projects/publicProjectRecord";
import {
  isMachineAccountMethod,
  runMachineAccountAction,
  type MachineAccountDomains,
} from "./services/account/machineAccountActions";
import {
  callerHasRoleAtLeast,
  isCtoOnlyAdeAction,
  scopeAccountStatusForRole,
} from "../../desktop/src/main/services/adeActions/actionPolicy";
import { buildSendNotificationAction } from "../../desktop/src/main/services/adeActions/registry";
import { sendNotifyAsChatMessage } from "./services/push/chatMessageNotify";
import { callerIdentityIsAgent, normalizeAdeRuntimeRole, resolveSessionBoundRole } from "./runtimeRoles";
import { requestMachineRemovalFromUser } from "./services/account/machineRemovalRequest";
import { captureAgentCardAnalytics } from "../../desktop/src/main/services/analytics/featureProductAnalytics";
import { isRemoteMcpAction } from "../../desktop/src/shared/types/remoteMcp";
import { isDesktopClientName } from "../../desktop/src/shared/runtimeClientNames";
import { noteUserClientClosed, noteUserClientOpened, type IdleMemorySources } from "./services/runtime/brainIdleMemory";
import {
  isRemoteRuntimeEventCategory,
  sanitizeMachineName,
  sanitizeUpdateRequestedBy,
  type UpdateRequestClientKind,
  type UpdateRequestedBy,
} from "../../desktop/src/shared/types/remoteRuntime";
import {
  createSyncAccountDirectoryHealth,
  type SyncAccountDirectoryHealth,
  type SyncCloudRelayStatus,
  type SyncPeerDeviceType,
  type SyncRoleSnapshot,
} from "../../desktop/src/shared/types";
import {
  callAccountAction,
  getSignedInAccountAccessToken,
  type AccountAnalyticsIdentity,
  type AccountAuthService,
} from "./services/account/accountAuthService";
import {
  createSharedAttemptSignInAnalytics,
  type AccountSignInAnalytics,
} from "../../desktop/src/main/services/analytics/accountSignInAnalytics";
import type { ProductAnalyticsCapture } from "../../desktop/src/shared/types/productAnalytics";
import {
  getSharedAccountAttestationConfig,
  getSharedAccountDirectoryBaseUrl,
  getSharedAccountAuthService,
  registerAccountConfigProjectRoot,
} from "./services/account/sharedAccountAuthService";
import {
  AccountMachineDirectoryService,
  reconcileAccountOwnedMachineTrust,
  findHandAddedLocalTargets,
  removeHandAddedLocalTarget,
} from "./services/account/accountMachineDirectoryService";
import { buildDegradedProjectlessSyncSnapshot } from "./services/sync/projectlessSyncSnapshot";
import { createSyncCloudRelayStore } from "./services/sync/syncCloudRelayStore";
import {
  readMachineConnectionRoutes,
  readRelayEnabledArg,
  setMachineRelayEnabled,
} from "./services/sync/machineConnectionRoutes";
import { selectAccountMachine, shouldIgnoreDevelopmentAccountDirectoryUrl } from "../../desktop/src/shared/accountDirectory";
import { addProjectToAccount, type AccountProjectAddAnswer } from "./services/projects/accountProjectAdd";
import type { LaneShareDirectoryAccess } from "./services/sync/laneShareGrantService";
import { buildAccountMachineSnapshot, findMachineByMentionId } from "../../desktop/src/shared/accountMachineSnapshot";
import type { AdeAccountMachine, MachineConnectionRoutes } from "../../desktop/src/shared/types/account";
import {
  ATTENTION_CONTRACT_VERSION,
  ATTENTION_SNAPSHOT_INCLUDE_MESSAGES,
  type AttentionItem,
  type AttentionSnapshot,
} from "../../desktop/src/shared/types/attention";
import type { MachinePairingRepairResult } from "./services/account/machinePairingRepair";
import { mapPlatform } from "./services/sync/syncProtocol";
import { RUNTIME_COMPAT_LEVEL } from "../../desktop/src/shared/adeRuntimeProtocol";
import {
  REMOTE_CALLER_PARAM,
  EXPECTED_REPOSITORY_PARAM,
  foreignCallerSessionId,
  isAgentRemoteClientName,
  isRemoteBrainCallerClientName,
} from "../../desktop/src/shared/runtimeClientNames";
import type { AgentMachineBridge } from "./services/account/agentMachineBridge";
import type { CrossScopeChats } from "./services/chat/crossScopeChats";
import {
  rememberChildWakeToken,
  noteExternalChatTurn,
  rememberExternalChat,
} from "../../desktop/src/main/services/chat/externalChats";
import {
  AGENT_REMOTE_MACHINE_METHODS,
  MAX_FOREIGN_CALLER_HANDLERS,
  childParentSlot,
  createdChatSessionId,
  omitRemoteCaller,
  readMachineCallScope,
  remoteActionResult,
} from "./services/account/agentRemoteRpc";
import { gitRemoteIdentity, peerGitRemoteIdentity } from "../../desktop/src/main/services/github/githubSshAlias";
import { readPermissionLevel } from "../../desktop/src/shared/permissionLadder";
import { readInstalledDesktopAppVersion } from "../../desktop/src/main/services/native/nativeHelperPaths";
import { brainStartedAgoMs, readMachineUpdateBlock } from "./lib/hostUpdateFacts";
import { readDesktopUpdateInstallMode } from "../../desktop/src/main/services/native/desktopUpdateInstallMode";
import { resolveProjectAdeDir } from "../../desktop/src/shared/adeDirNames";

type HandlerEntry = {
  handler: JsonRpcHandler & { dispose?: () => void };
};

type RuntimeEventCategory = BufferedEvent["category"];
type JsonRpcNotifier = (method: string, params?: unknown, options?: JsonRpcNotifyOptions) => void;
type RuntimeEventSubscription = {
  id: string;
  /**
   * Null for the machine-scoped personal-chat stream, which has no project.
   * `disposeProjectRuntimeCaches` compares against a real project id, so a
   * personal subscription is never torn down by a project scope being disposed
   * — it lives and dies with the connection.
   */
  projectId: ProjectId | null;
  unsubscribe: () => void;
  /**
   * The terminals whose `pty_data` this subscription sends, or null for all.
   * `runtimeEvents.setPtyDataFilter` changes it; personal-chat streams have none.
   */
  ptyDataFilter?: { ids: Set<string> | null };
};

function decodeSearchQueryResult(
  value: unknown,
): Pick<SearchQueryResult, "results" | "totalByKind" | "nextCursor"> {
  if (!isRecord(value)) return { results: [], totalByKind: {}, nextCursor: null };
  const results = Array.isArray(value.results)
    ? value.results.filter((item): item is SearchResultItem =>
        isRecord(item)
        && isSearchDocKind(item.kind)
        && typeof item.id === "string"
        && typeof item.title === "string"
        && typeof item.snippet === "string"
        && Array.isArray(item.matchRanges)
        && (typeof item.laneId === "string" || item.laneId === null)
        && (typeof item.laneName === "string" || item.laneName === null)
        && (typeof item.sessionId === "string" || item.sessionId === null)
        && typeof item.deepLink === "string"
        && typeof item.updatedAt === "string")
    : [];
  const totalByKind: Partial<Record<SearchDocKind, number>> = {};
  if (isRecord(value.totalByKind)) {
    for (const [kind, count] of Object.entries(value.totalByKind)) {
      if (isSearchDocKind(kind) && typeof count === "number" && Number.isFinite(count)) {
        totalByKind[kind] = count;
      }
    }
  }
  const nextCursor = typeof value.nextCursor === "string" && value.nextCursor.trim()
    ? value.nextCursor
    : null;
  return { results, totalByKind, nextCursor };
}

/** Same shape the pin store enforces; checked here so the RPC error is typed. */
const MACHINE_PAIRING_PIN_PATTERN = /^\d{6}$/;

/**
 * Machine-level pairing controls for a brain that hosts phone sync with no
 * project scope.
 *
 * A machine that has never opened a project still hosts sync — it holds the
 * machine-wide lease and the shared listener is bound — but every `sync.*`
 * method resolved a project-scoped sync service and failed with "Sync service
 * is not available". Nothing could set the pairing PIN, so a fresh install
 * could not be paired at all. These controls are backed by the SAME stores the
 * projectless ingress handler verifies against (see brainMachineSyncStores),
 * so a PIN written here is live immediately instead of after a restart.
 *
 * Only the brain injects them. A handler built without them (tests, embedded
 * runtimes) keeps failing loudly rather than silently pretending to host.
 */
export type ProjectlessSyncControls = {
  getPin: () => string | null;
  setPin: (pin: string) => void;
  /** Sets and returns a fresh PIN. */
  generatePin: () => string;
  clearPin: () => void;
  getRequireDpop: () => boolean;
  setRequireDpop: (requireDpop: boolean) => boolean;
  /** Drops a paired device from the machine pairing file. */
  forgetDevice: (deviceId: string) => void;
  getCloudRelayStatus: () => SyncCloudRelayStatus;
};

/**
 * What a power-transition report actually achieved.
 *
 * `accepted` means the brain both recorded the announcement AND had somewhere
 * to publish it. A brain that recorded it locally but has no account-directory
 * publisher answers `{accepted: false, reason: "unsupported"}` — the same shape
 * an entirely unwired brain returns — so the desktop's hop can retry rather
 * than counting an unpersisted beat as landed.
 */
export type MachinePowerTransitionOutcome = {
  accepted: boolean;
  reason?: string;
};

/**
 * The provider-detection surface the machine RPC exposes.
 *
 * An interface rather than the probe module itself so the handler never
 * hard-depends on the desktop's resolvers: tests inject a stub, and a runtime
 * that cannot load them still constructs.
 */
export type ProviderStatusService = {
  status(args?: { refresh?: boolean }): Promise<ProviderStatusReport>;
  /** Advertised on initialize and runtime/info so clients can feature-detect. */
  capabilities(): { status: true; capabilities: true; cacheTtlMs: number };
};

/**
 * The cache lifetime `providers.status` advertises, in milliseconds.
 *
 * Re-exported from `providerStatusDetails`, which is a zero-import leaf: five
 * numbers and one frozen table of `detail` sentences. Importing it costs the
 * brain's startup nothing, so the constant does not need to be copied.
 *
 * It is deliberately NOT imported from `providerStatusProbe`. That would be a
 * value import of the whole detector and every provider resolver it pulls in,
 * which is exactly what the lazy `await import` below exists to avoid;
 * `capabilities()` is synchronous and cannot await.
 */
export { PROVIDER_STATUS_CACHE_TTL_MS } from "../../desktop/src/main/services/ai/providerStatusDetails";

const PROVIDER_ACCOUNT_ACTIONS = ["list", "create", "remove", "signOut", "rename", "setDefault", "refresh", "loginStart", "loginStatus", "loginSubmitCode", "loginCancel"] as const;
const CREDENTIAL_ACTIONS = ["list", "store", "remove", "verify"] as const;
const PRESET_ACTIONS = ["list", "create", "update", "remove"] as const;

/**
 * The real detector, loaded on first call.
 *
 * Deliberately lazy: a brain that never serves `providers.status` does not pay
 * for the provider resolvers at startup, and the failure mode of a missing
 * module is a JSON-RPC error on one method rather than a runtime that will not
 * boot.
 */
export function createProviderStatusService(options: {
  runtimeProfile?: "full" | "chat" | "embedded";
  adeHome?: string;
} = {}): ProviderStatusService {
  return {
    capabilities: () => ({ status: true, capabilities: true, cacheTtlMs: PROVIDER_STATUS_CACHE_TTL_MS }),
    async status(args) {
      const { probeProviderStatuses } = await import(
        "../../desktop/src/main/services/ai/providerStatusProbe"
      );
      return await probeProviderStatuses({
        refresh: args?.refresh === true,
        runtimeProfile: options.runtimeProfile,
        adeHome: options.adeHome,
      });
    },
  };
}

export type MultiProjectRpcHandlerOptions = {
  serverVersion: string;
  /**
   * The paired device a sync-channel peer authenticated as, or null for a
   * local socket. Only a paired peer can speak for another machine's agents
   * (`AGENT_REMOTE_CLIENT_NAME`); their calls are attributed to this device.
   */
  peerDeviceId?: string | null;
  /**
   * The device name the host stored in that peer's paired record. It names
   * who asked for a remote update in place of the client's own claim.
   */
  peerDeviceName?: string | null;
  /**
   * Backs `machines.call` / `machines.list`: this brain's agents reaching the
   * account's other machines. Absent on embedded and test runtimes, which then
   * refuse both methods.
   */
  agentMachineBridge?: Pick<AgentMachineBridge, "call" | "listMachines"> | null;
  /**
   * The account signed in on this machine, for the repository proof of a call
   * that names `EXPECTED_REPOSITORY_PARAM`. Defaults to the machine's shared
   * account stores.
   */
  getAccountUserId?: () => string | null;
  /**
   * Chats starting children outside their own scope (another project, the
   * personal scope, another machine) and the wakes that come back. Absent on
   * embedded and test runtimes: children then report only within one scope.
   */
  crossScopeChats?: Pick<
    CrossScopeChats,
    "rememberLocalCaller" | "recordRemoteChild" | "acceptRemoteWake" | "locateChat"
  > & Partial<Pick<CrossScopeChats, "findChat">> | null;
  projectRegistry?: ProjectRegistry;
  scopeRegistry?: ProjectScopeRegistry;
  disposeScopesOnDispose?: boolean;
  onShutdown?: (() => void) | null;
  /**
   * DAEX Scouts (`services/bots/botHostRouter.ts`): `bots.call` on a scout
   * hosted here, `bots.list`, `bots.subscribeEvents` (registry and status
   * changes, machine-level), and `bots.subscribeChatEvents` (one scout's chat
   * events, for a page watching it). Absent: no scouts on this runtime.
   */
  bots?: Pick<BotHostRouter, "call" | "list" | "subscribe"> & Partial<Pick<BotHostRouter, "resolve" | "port" | "subscribeChat" | "adoptChat" | "notifyFromChat" | "available">> | null;
  /**
   * DAEX Scouts: the host the phone's and the web client's `bots.*` sync
   * commands use. `bots.screenStop` here runs that same command for the
   * person's terminal (`daex scouts screen stop`). Absent: no scouts here.
   */
  botsSync?: BotsSyncHost | null;
  /**
   * DAEX Scouts: the bots scope's folder and its runtime when it is already
   * up. A scout's own `daex` commands carry its folder as their project
   * (`projects.add` answers `BOTS_SCOPE_PROJECT_ID` for it and registers
   * nothing), and a call with that id reaches this runtime only, never boots
   * it. Absent: no scouts on this brain.
   */
  botsScopeRuntime?: {
    stateRoot: string;
    bootedRuntime(): Promise<AdeRuntime | null>;
    /** True for a scout this bots scope hosts: the only screens the person's client may watch here. */
    hostsScout(botId: string): boolean;
  } | null;
  personalChatScope?: Pick<
    PersonalChatScope,
    "capabilities" | "call" | "streamEvents" | "dispose"
  > & Partial<Pick<PersonalChatScope, "activitySummary" | "updateImpact" | "subscribeEvents" | "providerAccountsCall" | "credentialsCall" | "presetsCall" | "runtimeForDelivery">>;
  /** Profile of the outer runtime, used to trust the sole embedded host. */
  runtimeProfile?: "full" | "chat" | "embedded";
  /**
   * The secret the SDK host handed this embedded runtime at spawn. Only the
   * connection that presents it in `ade/initialize` may manage provider
   * accounts, credentials and presets. Null outside the embedded profile, and
   * for an embedded runtime started without one (then nobody may).
   */
  embeddedHostToken?: string | null;
  /**
   * Backs `providers.status`: what each CLI-backed provider actually is on this
   * machine (installed, where, which version, signed in). Injected like
   * `personalChatScope` so a test can answer without touching the real
   * filesystem, and defaulted so every runtime profile — chat and embedded —
   * answers the method rather than 404ing an embedder's setup screen.
   */
  providerStatus?: ProviderStatusService;
  /**
   * Backs `keepAwake.call`: keep-awake is this machine's power policy, so
   * Settings reaches it with no project open. Absent on embedded runtimes,
   * which never own the machine's power settings.
   */
  /** On a cloud computer: interrupts work and writes the saved chat copy before a stop (`ade cloud prepare-stop`). */
  prepareCloudStop?: ((args: {
    timeoutMs: number;
    diskGrowToGb?: number | null;
    growId?: string | null;
    /** The server deletes the computer next: new work is frozen (`cloudDeleteFreeze.ts`). */
    forDelete?: boolean;
    /** The person's Sleep comes next: new work is frozen until it (`cloudDeleteFreeze.ts`). */
    forSleep?: boolean;
    /** An older server's Sleep: stop the turns and save the chats, with no lane backups. */
    chatsOnly?: boolean;
  }) => Promise<unknown>) | null;
  /** On a cloud computer: the server keeps a computer it prepared for a delete, so the freeze ends (`ade cloud unfreeze`). */
  unfreezeCloudComputer?: (() => Promise<unknown>) | null;
  /** On a cloud computer: commits and pushes every lane's work (`ade cloud push-work`). */
  pushCloudWork?: ((args: { check: boolean; message?: string | null }) => Promise<unknown>) | null;
  /** On a cloud computer: saves what clients read at rest, fork capsules too (`ade cloud save-for-rest`). */
  saveCloudForRest?: ((args: { capsules: boolean }) => Promise<unknown>) | null;
  /** On a cloud computer: sends the messages queued for its existing chats (`ade cloud messages drain`). */
  drainCloudMessages?: (() => Promise<unknown>) | null;
  /** On a cloud computer: keeps it awake while `run` works (a first clone), and counts the end as use. */
  holdCloudWork?: (<T>(reason: string, ttlMs: number, run: () => Promise<T>) => Promise<T>) | null;
  /** `ade providers sign-in --remote` and its code and status companions (remoteProviderSignIn.ts). */
  remoteProviderSignIn?: import("./services/account/remoteProviderSignIn").RemoteProviderSignIn | null;
  keepAwakeService?: Pick<
    BrainKeepAwakeService,
    "getSnapshot" | "setLevel" | "migrateLegacyPreference" | "fixSystemSleep"
  > | null;
  /**
   * The account-level action domains, over the machine's account stores
   * (`buildMachineAccountDomainServices`), for `cloud.call` and
   * `accountVault.call`. Without it, those methods answer unavailable.
   */
  machineAccountDomains?: MachineAccountDomains;
  /**
   * The account stores the machine scope is lent: the settings store, so a
   * provider's account-saved entries (OpenCode's cloud logins) reach the
   * account the same way a project copy's do, and Passwords. Null on a brain
   * with sync off, whose project runtimes have neither.
   */
  machineScopeAccountStores?: (() => MachineScopeAccountStores) | null;
  /**
   * The machine scope's Android settings (the SDK, its install, the machine
   * preferences): built once per machine-owned runtime, its events sent to
   * that runtime's feed. Absent on an embedded runtime.
   */
  machineScopeAndroid?: (() => Promise<(onEvent: (event: AndroidEmulatorEvent) => void) => AndroidMachineSettingsService>) | null;
  /**
   * The shared project record (a repository's name and icon on every machine
   * of the account). Without it, names and icons come from this machine only.
   */
  projectRecords?: MachineProjectRecords | null;
  accountAuthService?: AccountAuthService;
  productAnalyticsService?: AccountAnalyticsIdentity & {
    /** Present on the real service; records the account sign-in funnel. */
    capture?(input: ProductAnalyticsCapture): unknown;
  };
  getAccountDirectoryHealth?: () => SyncAccountDirectoryHealth;
  /** Truthful sync status for a brain hosting (or not hosting) sync with no project scope. */
  getProjectlessSyncSnapshot?: () => SyncRoleSnapshot;
  /**
   * True while the brain hosts machine-level sync itself, beside a project
   * scope that follows another machine. Machine-wide calls then answer for
   * this machine, not for that project's viewer.
   */
  holdsProjectlessSyncHostLease?: () => boolean;
  /**
   * Re-pair this machine into the account after an owner-side removal. Owned by
   * the brain (it holds the account machine publisher), injected here because
   * `account.repairMachinePairing` and interactive sign-in are the two places a
   * deliberate re-pair can originate.
   */
  repairMachinePairing?: (
    input?: { onlyIfRevoked?: boolean },
  ) => Promise<MachinePairingRepairResult>;
  /**
   * Start (or re-host) mobile sync on this machine from the desktop's
   * Connections card. The same repair the phone's "Fix connection" runs.
   */
  startSyncHost?: () => Promise<SyncHostRecoveryResult>;
  /** Machine-level pairing controls for a brain hosting sync with no project scope. */
  projectlessSyncControls?: ProjectlessSyncControls;
  /**
   * Backs `machine.updateAndRestart`. Absent for embedded/test runtimes, which
   * have no installed service to update -- the method then refuses rather than
   * pretending to have restarted something.
   */
  machineUpdateControls?: MachineUpdateAndRestartDeps;
  /**
   * This machine's "Continue chats after restarts" (`continueAfterRestartStore`),
   * reported in `runtime.updateImpact` so another machine's update dialog can
   * say what happens to the chats here. Absent (embedded, tests): not reported.
   */
  readContinueAfterRestart?: () => boolean;
  /**
   * Backs `machine.reportPowerTransition`: the desktop's OS-level pre-suspend
   * beat, forwarded into the brain.
   *
   * The brain is plain Node and gets no such beat of its own — its only native
   * signal is the heartbeat gap, which cannot be observed until the machine is
   * already back. Forwarding is what lets the account directory learn "asleep"
   * BEFORE the machine goes dark, so a phone says "Asleep" with confidence
   * instead of inferring it from silence. Absent on hosts with no desktop app
   * (every Linux machine), where the gap detector remains the whole story.
   */
  reportMachinePowerTransition?: (
    input: { kind: "suspend" | "resume"; budgetMs?: number },
  ) =>
    | Promise<MachinePowerTransitionOutcome | void>
    | MachinePowerTransitionOutcome
    | void;
  /**
   * Backs `machine.reportUpdateTransition`: this machine is about to stop to
   * install an update (`installing`), or an install it announced did not
   * happen (`cleared`). Records it for every device and the account directory.
   * Bounded by `budgetMs`; never throws into the install.
   */
  reportMachineUpdateTransition?: (
    input: { kind: "installing" | "cleared"; targetVersion: string | null; budgetMs?: number },
  ) =>
    | Promise<MachinePowerTransitionOutcome | void>
    | MachinePowerTransitionOutcome
    | void;
  getRuntimeStatus?: () => {
    syncPort: number | null;
    publishHealth: (Pick<
      SyncAccountDirectoryHealth,
      "state" | "failingSinceMs" | "lastLegDurations"
    > & {
      /**
       * Optional so an older embedder that predates the fields still satisfies
       * this shape; current brains always set them.
       */
      lastHttpStatus?: number | null;
      lastHttpReason?: string | null;
    }) | null;
    lastWedge: {
      lastCommand: string;
      blockedMs: number;
      ts: string;
    } | null;
    /** This brain started after the one before it stopped unplanned (`brainUnplannedRestart.ts`). Optional for older embedders. */
    lastUnplannedRestart?: {
      ts: string;
      chats: number;
      cliSessions: number;
    } | null;
  };
  registerAccountConfigRoot?: typeof registerAccountConfigProjectRoot;
  reconcileAccountOwnership?: typeof reconcileAccountOwnedMachineTrust;
};

type BootedRuntimeSources = {
  projectRegistry: Pick<ProjectRegistry, "list">;
  scopeRegistry: Pick<ProjectScopeRegistry, "getIfBooted">;
};

/**
 * One answer per project this brain has already booted. A project that is not
 * booted has nothing running, and asking must not boot it.
 */
async function mapBootedProjectRuntimes<T>(
  sources: BootedRuntimeSources,
  read: (runtime: AdeRuntime, record: ProjectRecord) => T | Promise<T>,
): Promise<T[]> {
  const answers = await Promise.all(
    sources.projectRegistry.list().map(async (record) => {
      const scope = await sources.scopeRegistry.getIfBooted(record.projectId)?.catch(() => null);
      return scope ? [await read(scope.runtime, record)] : [];
    }),
  );
  return answers.flat();
}

export async function readMachineRuntimeActivitySummary(args: BootedRuntimeSources & {
  personalChatScope: Partial<Pick<PersonalChatScope, "activitySummary">>;
}): Promise<RuntimeActivitySummary> {
  const parts: RuntimeActivityCounts[] = [
    ...await mapBootedProjectRuntimes(args, (runtime) => summarizeRuntimeActivity(runtime)),
    typeof args.personalChatScope.activitySummary === "function"
      ? await args.personalChatScope.activitySummary()
      : { activeAgentTurns: 0, activeWorkSessions: 0 },
  ];
  const activeAgentTurns = parts.reduce((total, part) => total + part.activeAgentTurns, 0);
  const activeWorkSessions = parts.reduce((total, part) => total + part.activeWorkSessions, 0);
  const activeAgentCliSessions = parts.reduce(
    (total, part) => total + (part.activeAgentCliSessions ?? 0),
    0,
  );
  return {
    idle: activeAgentTurns === 0 && activeWorkSessions === 0,
    activeAgentTurns,
    activeWorkSessions,
    ...(activeAgentCliSessions > 0 ? { activeAgentCliSessions } : {}),
  };
}

/** What the cloud busy list reads, across every project this brain booted and its personal chats. */
export async function readMachineBusyFacts(args: BootedRuntimeSources & {
  personalChatScope: Partial<Pick<PersonalChatScope, "busyFacts">>;
}): Promise<Pick<CloudBusyFacts, "chats" | "terminals" | "laneSetups" | "watchedTerminals">> {
  const parts: Array<Pick<CloudBusyFacts, "chats" | "terminals" | "laneSetups" | "watchedTerminals">> = [
    ...await mapBootedProjectRuntimes(args, (runtime) => readRuntimeBusyFacts(runtime)),
    typeof args.personalChatScope.busyFacts === "function"
      ? await args.personalChatScope.busyFacts()
      : { chats: [], terminals: [] },
  ];
  const laneSetups = parts.reduce((total, part) => total + (part.laneSetups ?? 0), 0);
  const watchedTerminals = parts.reduce((total, part) => total + (part.watchedTerminals ?? 0), 0);
  return {
    chats: parts.flatMap((part) => part.chats),
    terminals: parts.flatMap((part) => part.terminals),
    ...(laneSetups > 0 ? { laneSetups } : {}),
    ...(watchedTerminals > 0 ? { watchedTerminals } : {}),
  };
}

/** A read that must never throw: one broken source never hides the others' timers. */
function readTimerOrNull(runtime: AdeRuntime, source: string, read: () => number | null | undefined): number | null {
  try {
    const at = read();
    return typeof at === "number" && Number.isFinite(at) ? at : null;
  } catch (error) {
    runtime.logger?.warn("cloud.timer_read_failed", {
      source,
      projectId: runtime.projectId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * A runtime's timers, in epoch ms: scheduled chat wake-ups, automation
 * crons, scheduled sends (drafts), chat waits' deadlines, chat notify
 * webhooks' retries and PR watches' own deadlines (Ship's review-bot grace,
 * the no-CI warning, a merge notice to retry). Each fires on this machine, so
 * each needs it awake.
 */
async function scheduledWakeTimesOf(runtime: AdeRuntime, minAt?: number): Promise<number[]> {
  const chat = runtime.agentChatService;
  const items = await chat?.listScheduledWork?.({}).catch(() => []) ?? [];
  // Automations on a cron fire on this machine too.
  let rules: Array<{ enabled?: boolean; nextRunAt?: string | null }> = [];
  try {
    rules = runtime.automationService?.list?.() ?? [];
  } catch {
    rules = [];
  }
  return [
    ...[
      ...items.filter((item) => item.status === "scheduled").map((item) => item.nextRunAt),
      ...rules.filter((rule) => rule.enabled !== false).map((rule) => rule.nextRunAt),
    ].map((at) => (at ? Date.parse(at) : Number.NaN)),
    readTimerOrNull(runtime, "scheduled_draft", () => chat?.nextScheduledDraftAt?.(minAt)),
    readTimerOrNull(runtime, "chat_wait", () => chat?.nextChatWaitExpiryAt?.(minAt)),
    readTimerOrNull(runtime, "chat_webhook", () => chat?.nextChatWebhookWakeAt?.(minAt)),
    readTimerOrNull(runtime, "pr_watch", () => runtime.prWatchService?.nextDeadlineAt?.(minAt)),
  ].filter((at): at is number => typeof at === "number" && Number.isFinite(at) && (minAt == null || at >= minAt));
}

/**
 * The soonest scheduled wake-up of any chat in a project this brain has
 * booted, or in its personal chats, in epoch ms, or null. A project that is
 * not booted has none due: booting it is what loads its schedules (an ADE
 * Cloud computer opens its projects at the brain's start). Pass `minAt` to
 * skip timers that are too far overdue before taking the minimum, so a stuck
 * timer never hides later work.
 */
export async function readMachineNextScheduledWakeAt(args: BootedRuntimeSources & {
  personalChatScope: Partial<Pick<PersonalChatScope, "bootedRuntime">>;
  /** The DAEX Scouts scope (`botScope.ts`): its scouts' routines, only while it is up. */
  botsScope?: { bootedRuntime(): Promise<AdeRuntime | null> } | null;
  minAt?: number;
}): Promise<number | null> {
  const personal = typeof args.personalChatScope.bootedRuntime === "function"
    ? await args.personalChatScope.bootedRuntime()
    : null;
  const bots = args.botsScope ? await args.botsScope.bootedRuntime().catch(() => null) : null;
  const all = [
    ...(await mapBootedProjectRuntimes(args, (runtime) => scheduledWakeTimesOf(runtime, args.minAt))).flat(),
    ...(personal ? await scheduledWakeTimesOf(personal, args.minAt) : []),
    ...(bots ? await scheduledWakeTimesOf(bots, args.minAt) : []),
  ];
  return all.length ? Math.min(...all) : null;
}

/**
 * Every live PR watch (`daex prs watch`, `daex prs ship`) in the projects
 * this brain has booted, for a resting DAEX Cloud computer to hand to the
 * account server. Personal chats run no PR watches.
 */
export async function readMachineActivePrWatches(args: BootedRuntimeSources): Promise<{
  watches: PrWatchRestSnapshot[];
  /** A project's watches could not be read: the list is then unknown, not complete. */
  failed: boolean;
}> {
  const parts = await mapBootedProjectRuntimes(args, (runtime) => readRuntimePrWatchSnapshots(runtime));
  return { watches: parts.flatMap((part) => part.watches), failed: parts.some((part) => part.failed) };
}

/**
 * After an ADE Cloud computer wakes: every chat's scheduled work and
 * scheduled sends are armed again from the wall clock, in each project this
 * brain has booted and its personal chats. A timer counts the monotonic clock,
 * which stops while a Linux machine is frozen, so without this a check due
 * soon after the timed wake (`cloudWake.ts` wakes it two minutes early) fired
 * late by the whole time asleep. Never throws.
 */
export async function rearmMachineTimersAfterWake(args: BootedRuntimeSources & {
  personalChatScope: Partial<Pick<PersonalChatScope, "bootedRuntime">>;
  /** The DAEX Scouts scope: its scouts' routines are armed again too, only while it is up. */
  botsScope?: { bootedRuntime(): Promise<AdeRuntime | null> } | null;
}): Promise<void> {
  // Each service on its own: one that fails never holds the others back.
  const rearm = async (runtime: AdeRuntime): Promise<void> => {
    const warn = (source: string, error: unknown): void => {
      runtime.logger?.warn("cloud.wake_rearm_failed", {
        source,
        projectId: runtime.projectId,
        error: error instanceof Error ? error.message : String(error),
      });
    };
    try {
      // Scheduled work, scheduled sends (overdue ones go now), chat waits and notify webhooks.
      await runtime.agentChatService?.rearmScheduledWorkAfterFreeze?.();
    } catch (error) {
      warn("chat_timers", error);
    }
    try {
      runtime.automationService?.rearmSchedulesAfterFreeze?.();
    } catch (error) {
      warn("automations", error);
    }
    try {
      // A PR may have changed while the computer slept: read every watched one now.
      await runtime.prWatchService?.evaluate?.({ force: true });
    } catch (error) {
      warn("pr_watch", error);
    }
  };
  // The personal chats' lookup never holds the projects back.
  const personal = typeof args.personalChatScope.bootedRuntime === "function"
    ? args.personalChatScope.bootedRuntime().catch(() => null).then((runtime) => (runtime ? rearm(runtime) : undefined))
    : undefined;
  const bots = args.botsScope
    ? args.botsScope.bootedRuntime().catch(() => null).then((runtime) => (runtime ? rearm(runtime) : undefined))
    : undefined;
  await Promise.all([
    mapBootedProjectRuntimes(args, rearm).catch(() => []),
    personal,
    bots,
  ]);
}

/**
 * What restarting this machine's ADE would stop, across every project the
 * brain has booted and its personal chats.
 */
export async function readMachineUpdateImpact(args: BootedRuntimeSources & {
  personalChatScope: Partial<Pick<PersonalChatScope, "updateImpact">>;
  readContinueAfterRestart?: () => boolean;
}): Promise<RuntimeUpdateImpact> {
  const parts: RuntimeUpdateImpact[] = [
    ...await mapBootedProjectRuntimes(args, (runtime, record) => summarizeRuntimeUpdateImpact(runtime, record)),
    typeof args.personalChatScope.updateImpact === "function"
      ? await args.personalChatScope.updateImpact()
      : { chats: [], cliSessions: 0, terminals: 0 },
  ];
  let continueAfterRestart: boolean | undefined;
  try {
    continueAfterRestart = args.readContinueAfterRestart?.();
  } catch {
    continueAfterRestart = undefined;
  }
  return {
    chats: parts.flatMap((part) => part.chats),
    cliSessions: parts.reduce((total, part) => total + part.cliSessions, 0),
    terminals: parts.reduce((total, part) => total + part.terminals, 0),
    ...(typeof continueAfterRestart === "boolean" ? { continueAfterRestart } : {}),
    // This brain reopens its agent CLIs after a restart (`cliReopenAfterRestart.ts`).
    cliSessionsReopen: true,
  };
}

const RUNTIME_METHODS = new Set([
  "chats.locate",
  "machines.call",
  "machines.list",
  "machines.deliverWake",
  "machines.cloneForAgent",
  "ade/initialize",
  "ade/initialized",
  "ping",
  "shutdown",
  "exit",
  "runtime/info",
  "runtime.activitySummary",
  "runtime.updateImpact",
  "account.call",
  "remoteMcp.call",
  "keepAwake.call",
  "cloud.prepareStop",
  "cloud.unfreeze",
  "cloud.pushWork",
  "cloud.workState",
  "cloud.saveForRest",
  "cloud.drainMessages",
  "providers.remoteSignInStart",
  "providers.remoteSignInStatus",
  "providers.remoteSignInCode",
  "cloud.call",
  "accountVault.call",
  "accountSettings.call",
  "attention.call",
  "notify.send",
  "providers.status",
  "usage.getUsageRollup",
  "account.getMachineInventory",
  "usage.getLiveQuota",
  "usage.consumeResetCredit",
  "personalChats.call",
  "providerAccounts.call",
  "credentials.call",
  "presets.call",
  "personalChats.streamEvents",
  "personalChats.subscribeEvents",
  "personalChats.unsubscribeEvents",
  "bots.call",
  "bots.list",
  "bots.subscribeEvents",
  "bots.unsubscribeEvents",
  BOTS_SUBSCRIBE_CHAT_EVENTS_METHOD,
  BOTS_UNSUBSCRIBE_CHAT_EVENTS_METHOD,
  "bots.adoptChat",
  "bots.screenStop",
  "bots.route",
  "bots.ask",
  "botsRegistry.call",
  "machineInfo.get",
  "machine.updateAndRestart",
  "machine.switchUpdateTrack",
  "machine.reportPowerTransition",
  "machine.reportUpdateTransition",
  "projects.list",
  "projects.accountList",
  "projects.add",
  "projects.addToAccount",
  "projects.setCatalogVisibility",
  "projects.remove",
  "projects.inspectRemoval",
  "projects.removeCopy",
  "projects.copySize",
  "projects.setMainCheckout",
  "projects.pruneMissing",
  "projects.touch",
  "projects.retryOpen",
  "projects.checkOpen",
  "projects.setIcon",
  "projects.removeIcon",
  "projects.browseDirectories",
  "projects.getDetail",
  "projects.getWorkSummary",
  "projects.inspectPath",
  "projects.getDefaultParentDir",
  "projects.getHandoffStoragePreflight",
  "projects.create",
  "projects.clone",
  "projects.listMyGitHubRepos",
  "runtimeEvents.subscribe",
  "runtimeEvents.unsubscribe",
  "runtimeEvents.setPtyDataFilter",
  "appControl.setFrameDemand",
  "sync.switchHost",
  "sync.getStatus",
  "sync.runSelfProbe",
  "sync.checkReachability",
  "sync.refreshDiscovery",
  "sync.listDevices",
  "sync.updateLocalDevice",
  "sync.connectToBrain",
  "sync.disconnectFromBrain",
  "sync.forgetDevice",
  "sync.getTransferReadiness",
  "sync.transferBrainToLocal",
  "sync.getPin",
  "sync.setPin",
  "sync.generatePin",
  "sync.clearPin",
  "sync.getRuntimeName",
  "sync.setRuntimeName",
  "sync.clearRuntimeName",
  "sync.authorizeSshPairing",
  "sync.getDesktopPairingInfo",
  "sync.setActiveLanePresence",
  "sync.getCloudRelayStatus",
  "sync.getRequireDpop",
  "sync.setRequireDpop",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function safeParams(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/** Which sign-in an account action belongs to, for the sign-in funnel. */
const SIGN_IN_SOURCE_BY_ACTION: Readonly<Record<string, "browser" | "device_code">> = {
  startLogin: "browser",
  pollLogin: "browser",
  startDeviceLogin: "device_code",
  pollDeviceLogin: "device_code",
};

/** How old the machine's copy of the account vault may be when a clone reads the GitHub token from it. */
const MACHINE_GITHUB_VAULT_MAX_AGE_MS = 60_000;
/** The account whose GitHub token a clone with no project open last read; see createMultiProjectRpcRequestHandler. */
let machineGithubTokenUserId: string | null = null;

/** Chat ids Recently deleted did not have, and when: see `findDeletedChatOnThisMachine`. */
const deletedChatMisses = new Map<string, number>();
const DELETED_CHAT_MISS_TTL_MS = 60_000;

const machineProjectLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

function readOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

/**
 * Icon writes go through `.ade/local.yaml`, which would recreate a project
 * folder that was moved, deleted or unplugged.
 */
function assertProjectFolderPresent(rootPath: string): void {
  if (!fs.existsSync(rootPath)) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `Project folder not found: ${rootPath}`);
  }
}

function requireRegisteredProjectForIcon(
  projectRegistry: Pick<ProjectRegistry, "findByRootPath" | "list">,
  params: Record<string, unknown>,
  method: string,
): { rootPath: string; projectId: string } {
  const rootPath = readOptionalString(params.rootPath);
  if (!rootPath) {
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      `${method} requires rootPath.`,
    );
  }
  // The registered root as given first: normalizing reads the folder, which
  // for a refused project is the drive that froze the brain.
  const given = path.resolve(rootPath);
  const project = projectRegistry.list().find((record) => record.rootPath === given)
    ?? projectRegistry.findByRootPath(rootPath);
  if (!project) {
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      `${method}: no project is registered at ${rootPath} on this machine.`,
    );
  }
  return project;
}

function readProjectIconUpload(params: Record<string, unknown>): {
  fileName: string;
  data: Buffer;
} {
  try {
    return decodeProjectIconUpload(params, "projects.setIcon");
  } catch (error) {
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      error instanceof Error ? error.message : String(error),
    );
  }
}

function readProjectBrowseInput(
  params: Record<string, unknown>,
): ProjectBrowseInput {
  const input: ProjectBrowseInput = {};
  const partialPath = readOptionalString(params.partialPath);
  if (partialPath) input.partialPath = partialPath;
  if (typeof params.cwd === "string") input.cwd = params.cwd.trim() || null;
  if (typeof params.limit === "number" && Number.isFinite(params.limit))
    input.limit = params.limit;
  return input;
}

function readCreateProjectInput(
  params: Record<string, unknown>,
): CreateProjectInput {
  const name = readOptionalString(params.name);
  const parentDir = readOptionalString(params.parentDir);
  if (!name)
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      "projects.create requires name.",
    );
  if (!parentDir)
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      "projects.create requires parentDir.",
    );
  return { name, parentDir };
}

/** What a clone says about its account add: the project, or why it is not on the account. */
function accountAddSummary(answer: AccountProjectAddAnswer): Record<string, unknown> {
  return answer.ok
    ? { ok: true, accountProjectId: answer.project.id, name: answer.project.name, created: answer.created, revived: answer.revived, copy: answer.copy }
    : { ok: false, code: answer.code, message: answer.message };
}

async function readCloneProjectInput(
  params: Record<string, unknown>,
  fallbackParentDir: () => Promise<string>,
): Promise<CloneProjectInput> {
  const url = readOptionalString(params.url);
  // No folder named (`ade projects clone`, ADE MCP's projects_clone): beside the other projects.
  const parentDir = readOptionalString(params.parentDir) ?? await fallbackParentDir();
  const name = readOptionalString(params.name);
  const githubAuthHeader = readOptionalString(params.githubAuthHeader);
  if (!url)
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      "projects.clone requires url.",
    );
  if (!parentDir)
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      "projects.clone requires parentDir.",
    );
  // A relative path would land wherever this brain happens to run, so it is refused.
  const resolvedParentDir = expandRemoteHome(parentDir);
  if (!path.isAbsolute(resolvedParentDir))
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      `projects.clone needs a full folder path, not "${parentDir}".`,
    );
  return {
    url,
    parentDir: resolvedParentDir,
    ...(name ? { name } : {}),
    ...(githubAuthHeader ? { githubAuthHeader } : {}),
  };
}

function readListMyReposInput(
  params: Record<string, unknown>,
): ListMyGitHubReposInput {
  const search = readOptionalString(params.search);
  return search ? { search } : {};
}

/**
 * The scaffold service for a clone or a repo list, which run with no project
 * open. A machine that has never opened a project (a new cloud machine) has
 * never copied the account's GitHub token, so it is read from the account
 * vault here first; without it a private repository does not clone.
 */
/**
 * The account getters a machine-level GitHub service needs for the account's
 * GitHub App sign-in, so a clone on a new cloud computer can use it.
 */
function machineAccountAppGithubOptions(accountUserId: () => string | null) {
  return {
    getAccountAccessToken: (options?: { forceRefresh?: boolean }) =>
      getSignedInAccountAccessToken(getSharedAccountAuthService({ logger: machineProjectLogger }), options),
    getAccountUserId: accountUserId,
    getAccountDirectoryBaseUrl: () => getSharedAccountDirectoryBaseUrl() || null,
  };
}

/** The account stores a machine scope is lent while sync is on. */
export type MachineScopeAccountStores = {
  settings: NonNullable<AdeRuntime["accountSettingsStore"]>;
  passwords: NonNullable<AdeRuntime["passwordService"]>;
};

/** What the machine scope is lent beyond the machine-owned runtime's own services. */
type MachineScopeLent = {
  account: MachineScopeAccountStores | null;
  keepAwake: AdeRuntime["keepAwakeService"] | null;
  android: AndroidMachineSettingsService | null;
};

/**
 * The machine scope's Android service: its settings only. Lanes, devices and
 * recordings need a project, and `machineScopeActionAllowed` keeps every
 * other action from reaching here; this says so if one ever does.
 */
function machineScopeAndroidService(settings: AndroidMachineSettingsService): NonNullable<AdeRuntime["androidEmulatorService"]> {
  return new Proxy(settings, {
    get(target, property) {
      if (Object.hasOwn(target, property)) return target[property as keyof AndroidMachineSettingsService];
      return () => Promise.reject(new Error("Android devices need a project; this computer's settings have none."));
    },
  }) as unknown as NonNullable<AdeRuntime["androidEmulatorService"]>;
}

/** One overlay per machine-owned runtime, so every connection shares it. */
const lentMachineScopeRuntimes = new WeakMap<AdeRuntime, AdeRuntime>();

/**
 * The machine-owned runtime (sync off, chat profile) with what the machine
 * route needs lent to it: this brain's account stores (only when sync is on),
 * its keep-awake service, and the machine's Android settings. A prototype
 * overlay keeps the runtime's getters and methods live. It is made once per
 * runtime, and `lend` is called once with it: what the action registry hangs
 * on a runtime (the sign-in status bridges) is then added once, and disposing
 * the runtime runs the overlay's teardown first (the lent Android settings,
 * then whatever wraps the overlay), then the runtime's own.
 */
function withLentMachineServices(runtime: AdeRuntime, lend: (runtime: AdeRuntime) => MachineScopeLent): AdeRuntime {
  const cached = lentMachineScopeRuntimes.get(runtime);
  if (cached) return cached;
  const lent = lend(runtime);
  const scoped = Object.create(runtime) as AdeRuntime;
  const define = <K extends keyof AdeRuntime>(key: K, value: AdeRuntime[K]) =>
    Object.defineProperty(scoped, key, { value, enumerable: true });
  if (lent.account) {
    define("accountSettingsStore", lent.account.settings);
    define("passwordService", lent.account.passwords);
  }
  if (lent.keepAwake) define("keepAwakeService", lent.keepAwake);
  if (lent.android) define("androidEmulatorService", machineScopeAndroidService(lent.android));
  const ownDispose = runtime.dispose;
  // The overlay's own `dispose` ends in the runtime's; whatever wraps it
  // (`ensureAuthStatusRelayBridges`) runs first.
  Object.defineProperty(scoped, "dispose", {
    value: (reason?: Parameters<AdeRuntime["dispose"]>[0]) => {
      lent.android?.dispose();
      return ownDispose(reason);
    },
    writable: true,
    enumerable: true,
  });
  runtime.dispose = (reason) => {
    lentMachineScopeRuntimes.delete(runtime);
    return scoped.dispose(reason);
  };
  lentMachineScopeRuntimes.set(runtime, scoped);
  return scoped;
}

async function createMachineProjectScaffoldService() {
  const account = getMachineAccountStores(machineProjectLogger);
  const githubService = createHeadlessGitHubService(
    process.cwd(),
    machineProjectLogger,
    {
      getAccountVault: () => createHeadlessAccountVaultBridge(() => account.vault),
      ...machineAccountAppGithubOptions(account.accountUserId),
    },
  );
  const userId = account.accountUserId();
  if (userId) {
    // Recorded before the awaits, so a sign-in as another account meanwhile purges it.
    machineGithubTokenUserId = userId;
    await account.vault.sync({ maxAgeMs: MACHINE_GITHUB_VAULT_MAX_AGE_MS }).catch((err) => {
      console.warn(`[multiProjectRpcServer] vault sync failed: ${err instanceof Error ? err.message : String(err)}`);
    });
    await githubService.hydratePatFromVault();
    // The account changed while the token was read: it is not this account's
    // to keep. A newer request that read the new account's token recorded that
    // account, and its copy stays.
    const newerAccountRead = machineGithubTokenUserId != null && machineGithubTokenUserId !== userId;
    if (account.accountUserId() !== userId && !newerAccountRead) {
      githubService.purgeAccountPat();
      machineGithubTokenUserId = null;
    }
  }
  return createProjectScaffoldService({
    logger: machineProjectLogger,
    githubService: githubService as never,
  });
}

type ResolvedProjectIcon = ReturnType<typeof resolveRemoteProjectIcon>;

// Frozen so the shared fallback can't be mutated by a consumer and corrupt
// every subsequent budget-exceeded project record.
const EMPTY_PROJECT_ICON: ResolvedProjectIcon = Object.freeze({
  dataUrl: null,
  sourcePath: null,
  mimeType: null,
});

// `projects.list` is on the connect-critical path (bootstrapRemoteRuntime awaits
// it before a target is "connected"), so bound the icon work it does: resolve at
// most this many icons and this many inlined bytes per call. A large or
// slow-filesystem registry then can't stall a connect just to render tab
// artwork — projects past the budget fall back to a null icon.
const LIST_ICON_COUNT_BUDGET = 24;
const LIST_ICON_BYTE_BUDGET = 512 * 1024;
const LIST_ICON_RESOLVE_BUDGET_MS = 750;
/**
 * After a set or remove, one icon is resolved for one caller who is waiting
 * on it, so a cold worker start (slow on Windows) must not turn a saved icon
 * into an empty reply.
 */
const ICON_WRITE_RESOLVE_BUDGET_MS = 8_000;

/**
 * What the shared project record asks of one icon resolve (see
 * `RemoteProjectIconRecordMode`), and where a `migrate` answer's shrunk copy
 * of this machine's own icon goes.
 */
type ProjectIconRecordRequest = {
  mode: RemoteProjectIconRecordMode;
  /** `undefined`: this machine has no custom icon; `null`: it has one that does not fit the record. */
  onRecordValue?: (value: ProjectRecordIconValue | null | undefined) => void;
};

type ProjectIconResolver = (
  rootPath: string,
  timeoutMs: number,
  record?: ProjectIconRecordRequest,
) => ResolvedProjectIcon | Promise<ResolvedProjectIcon>;

function projectIconWorkerInvocation(rootPath: string, mode: RemoteProjectIconRecordMode): {
  command: string;
  args: string[];
} {
  // A positional after the root, so an older argument parser still reads the root.
  const modeArgs = mode === "off" ? [] : [`record:${mode}`];
  const entryPath = process.argv[1] ?? "";
  const isCliScript = /(^|[/\\])cli\.(?:ts|js|cjs)$/i.test(entryPath)
    && fs.existsSync(entryPath);
  return isCliScript
    ? {
        command: process.execPath,
        args: [
          ...process.execArgv,
          entryPath,
          "__ade-project-icon-worker",
          rootPath,
          ...modeArgs,
        ],
      }
    : {
        // Node SEA executables re-enter the bundled CLI directly. Its SEA
        // banner restores the synthetic cli.cjs argv entry before parsing.
        command: process.execPath,
        args: ["__ade-project-icon-worker", rootPath, ...modeArgs],
      };
}

function isResolvedProjectIcon(value: unknown): value is ResolvedProjectIcon {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const icon = value as Record<string, unknown>;
  return [icon.dataUrl, icon.sourcePath, icon.mimeType].every(
    (field) => field === null || typeof field === "string",
  );
}

// Icon discovery includes synchronous directory scans and a native rasterizer.
// Run it outside the RPC process so the connect-critical event loop remains
// responsive; the caller's deadline is enforced by `resolveIconBeforeDeadline`,
// and a worker that hangs is killed at `timeoutMs`. `null` when the worker
// failed or ran out of time, which is not an answer worth keeping.
type ProjectIconWorkerAnswer = { icon: ResolvedProjectIcon; recordValue: ProjectRecordIconValue | null | undefined };

function runProjectIconWorker(
  rootPath: string,
  timeoutMs: number,
  mode: RemoteProjectIconRecordMode,
): Promise<ProjectIconWorkerAnswer | null> {
  const invocation = projectIconWorkerInvocation(rootPath, mode);
  return new Promise((resolve) => {
    execFile(
      invocation.command,
      invocation.args,
      {
        timeout: Math.max(1, Math.floor(timeoutMs)),
        killSignal: "SIGKILL",
        maxBuffer: REMOTE_ICON_MAX_DATA_URL_BYTES + PROJECT_RECORD_ICON_MAX_VALUE_BYTES + 16 * 1024,
        encoding: "utf8",
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim()) as unknown;
          if (!isResolvedProjectIcon(parsed)) {
            resolve(null);
            return;
          }
          // Only the icon goes to callers; the record copy is for this brain.
          const recordValue = (parsed as { recordValue?: unknown }).recordValue;
          const decoded = recordValue === undefined
            ? undefined
            : recordValue && typeof recordValue === "object"
                && typeof (recordValue as { dataUrl?: unknown }).dataUrl === "string"
              ? projectRecordIconValue((recordValue as { dataUrl: string }).dataUrl)
              : null;
          resolve({
            icon: { dataUrl: parsed.dataUrl, sourcePath: parsed.sourcePath, mimeType: parsed.mimeType },
            recordValue: decoded,
          });
        } catch {
          resolve(null);
        }
      },
    );
  });
}

/**
 * The worker's answers, kept in this process. Every `projects.list` (each CLI
 * call, each desktop and phone connect) resolved up to 24 icons, and each was
 * a new node process loading the whole CLI bundle, whose own result cache died
 * with it: measured, a dev brain answering a lane list every 3 s started 24
 * such processes a minute. An answer is reused while the same signature the
 * in-process resolver trusts still holds (the folders it scans, the project's
 * `.ade/local.yaml` icon setting, the icon file itself). Past its age limit
 * an answer whose signature still holds is served while one worker re-checks
 * in the background, so a list never waits on a cold worker for an icon it
 * already has. The stats are async: a project on a dead network mount must
 * not stop the event loop.
 *
 * The age limit is an hour, not five minutes. Each re-check is a new node
 * process that loads the whole CLI bundle (about 0.5 to 1 s of CPU and a
 * short 60 to 120 MB peak), and a held signature already says that nothing
 * the scan reads at the top level changed. An icon write drops the answer at
 * once (`forgetProjectIconAnswer`), so only a new icon file deep in a folder
 * the signature does not stat waits for the re-check.
 */
const PROJECT_ICON_ANSWER_TTL_MS = 60 * 60_000;
/**
 * How long a worker may run. The list's caller stops waiting at its own
 * budget (750 ms) and shows no icon, as before, but the worker finishes and
 * its answer serves the next list. Killed at the caller's budget, a worker
 * whose cold start alone took longer (775 ms on a loaded Mac, longer on
 * Windows) never answered, so the icon never came and every list paid for
 * another worker.
 */
const PROJECT_ICON_WORKER_TIMEOUT_MS = 15_000;
/** How long a failed worker's "no icon" stands before a list re-checks it in the background. */
const PROJECT_ICON_FAILURE_TTL_MS = 60_000;
const PROJECT_ICON_ANSWERS_MAX = 256;
// Keyed by record mode and root: an answer made while the record had no icon
// keeps this machine's override, which a `detected` answer must not reuse.
const projectIconAnswers = new Map<string, { signature: string; icon: ResolvedProjectIcon; expiresAtMs: number }>();
const projectIconResolves = new Map<string, Promise<ResolvedProjectIcon | null>>();
const RECORD_MODES: readonly RemoteProjectIconRecordMode[] = ["off", "detected", "migrate"];

function projectIconAnswerKey(rootPath: string, mode: RemoteProjectIconRecordMode): string {
  return mode === "off" ? rootPath : `${mode}\u0000${rootPath}`;
}

function statStamp(entry: string): Promise<string> {
  return fs.promises.stat(entry).then((stat) => `${stat.mtimeMs}:${stat.size}`, () => "-");
}

async function projectIconSignature(rootPath: string, sourcePath: string | null): Promise<string> {
  const watched = [
    rootPath,
    path.join(rootPath, "apps"),
    path.join(rootPath, "packages"),
    path.join(resolveProjectAdeDir(rootPath), "local.yaml"),
    ...(sourcePath ? [sourcePath] : []),
  ];
  return (await Promise.all(watched.map(statStamp))).join("|");
}

/**
 * Drop a kept answer and stop sharing a resolve that started before the
 * change, so a just-set icon is read afresh. A resolve still running keeps
 * the signature from before the change, so its answer is never trusted later.
 */
function forgetProjectIconAnswer(rootPath: string): void {
  for (const mode of RECORD_MODES) {
    projectIconAnswers.delete(projectIconAnswerKey(rootPath, mode));
    projectIconResolves.delete(projectIconAnswerKey(rootPath, mode));
  }
}

async function resolveRemoteProjectIconInWorker(
  rootPath: string,
  timeoutMs: number,
  record: ProjectIconRecordRequest = { mode: "off" },
): Promise<ResolvedProjectIcon> {
  if (timeoutMs <= 0) return EMPTY_PROJECT_ICON;
  const kept = projectIconAnswers.get(projectIconAnswerKey(rootPath, record.mode));
  if (kept && kept.signature === await projectIconSignature(rootPath, kept.icon.sourcePath)) {
    if (kept.expiresAtMs <= Date.now()) void startProjectIconResolve(rootPath, timeoutMs, record);
    return kept.icon;
  }
  return (await startProjectIconResolve(rootPath, timeoutMs, record)) ?? EMPTY_PROJECT_ICON;
}

/** One worker per project at a time: two lists at once (a desktop and a phone connecting) share it. */
function startProjectIconResolve(
  rootPath: string,
  timeoutMs: number,
  record: ProjectIconRecordRequest,
): Promise<ResolvedProjectIcon | null> {
  const key = projectIconAnswerKey(rootPath, record.mode);
  const existing = projectIconResolves.get(key);
  if (existing) return existing;
  const self: { promise: Promise<ResolvedProjectIcon | null> | null } = { promise: null };
  const resolving = (async () => {
    // Taken before the worker reads, so a change while it runs is not hidden.
    const folders = await projectIconSignature(rootPath, null);
    const answer = await runProjectIconWorker(rootPath, Math.max(timeoutMs, PROJECT_ICON_WORKER_TIMEOUT_MS), record.mode);
    const icon = answer?.icon ?? null;
    // A worker that failed (it crashed, ran out of time, or printed more than
    // it may) is kept as "no icon" for a minute. Not keeping it made every
    // list wait out its whole budget for a worker that fails again: measured
    // on Windows, `projects.list` took 751 ms on every call.
    const kept = icon ?? EMPTY_PROJECT_ICON;
    const signature = icon?.sourcePath ? `${folders}|${await statStamp(icon.sourcePath)}` : folders;
    // A resolve that an icon write superseded keeps its answer to itself, and
    // records nothing: an old worker must not undo a newer choice (a removed
    // icon coming back on every machine).
    if (projectIconResolves.get(key) !== self.promise) return icon;
    // A fresh answer only, so a kept one never retries an upload.
    if (answer && record.mode === "migrate") record.onRecordValue?.(answer.recordValue);
    projectIconAnswers.delete(key);
    projectIconAnswers.set(key, {
      signature,
      icon: kept,
      expiresAtMs: Date.now() + (icon ? PROJECT_ICON_ANSWER_TTL_MS : PROJECT_ICON_FAILURE_TTL_MS),
    });
    if (projectIconAnswers.size > PROJECT_ICON_ANSWERS_MAX) {
      const oldest = projectIconAnswers.keys().next().value;
      if (oldest !== undefined) projectIconAnswers.delete(oldest);
    }
    return icon;
  })();
  self.promise = resolving;
  projectIconResolves.set(key, resolving);
  void resolving.finally(() => {
    if (projectIconResolves.get(key) === resolving) projectIconResolves.delete(key);
  });
  return resolving;
}

async function resolveIconBeforeDeadline(
  resolveIcon: ProjectIconResolver,
  rootPath: string,
  timeoutMs: number,
  record?: ProjectIconRecordRequest,
): Promise<ResolvedProjectIcon> {
  if (timeoutMs <= 0) return EMPTY_PROJECT_ICON;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      Promise.resolve().then(() => (record ? resolveIcon(rootPath, timeoutMs, record) : resolveIcon(rootPath, timeoutMs))),
      new Promise<ResolvedProjectIcon>((resolve) => {
        timer = setTimeout(() => resolve(EMPTY_PROJECT_ICON), timeoutMs);
      }),
    ]);
  } catch {
    return EMPTY_PROJECT_ICON;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Stamp a single project record with its host-resolved icon so a remote desktop
// can render the real project logo. Used for the records returned by
// add/create/clone (which feed the desktop's cached connection.projects), so a
// freshly registered project opens with its icon instead of a blank folder.
// Best-effort: a failed resolve degrades to a null icon and never throws.
async function decorateProjectWithIcon<T extends { rootPath: string; gitOriginUrl?: string | null; displayName?: string }>(
  record: T,
  projectRecords: MachineProjectRecords | null = null,
): Promise<T & { icon: ResolvedProjectIcon }> {
  const decision = projectRecords?.iconDecision(record) ?? null;
  const name = projectRecords?.name(record) ?? null;
  const named = name && typeof record.displayName === "string" ? { ...record, displayName: name } : record;
  if (decision?.use === "record") return { ...named, icon: decision.icon };
  return {
    ...named,
    icon: await resolveIconBeforeDeadline(
      resolveRemoteProjectIconInWorker,
      record.rootPath,
      LIST_ICON_RESOLVE_BUDGET_MS,
      projectIconRecordRequest(record, decision, projectRecords),
    ),
  };
}

/** The worker mode for a project whose record did not settle its icon. */
function projectIconRecordRequest(
  project: { rootPath: string; gitOriginUrl?: string | null; projectId?: string },
  decision: ProjectRecordIconDecision | null,
  projectRecords: MachineProjectRecords | null,
): ProjectIconRecordRequest | undefined {
  if (!decision || !projectRecords) return undefined;
  if (decision.use === "detected") return { mode: "detected" };
  // A refused project's icon is not migrated: that reads its `.ade` folder here.
  if (decision.use === "local" && decision.migrate && projectRecords.readsFolder(project)) {
    return { mode: "migrate", onRecordValue: (value) => projectRecords.completeMigration(project, value) };
  }
  return undefined;
}

// Decorate a full project list with icons under the connect-path budget above.
// Icons are resolved for the most-recently-opened projects first (those most
// likely to be open as tabs) while the returned array stays in registry order.
export async function decorateProjectListWithIcons<T extends { rootPath: string; lastOpenedAt: number; gitOriginUrl?: string | null }>(
  records: readonly T[],
  resolveIcon: ProjectIconResolver = resolveRemoteProjectIconInWorker,
  resolveBudgetMs = LIST_ICON_RESOLVE_BUDGET_MS,
  projectRecords: MachineProjectRecords | null = null,
): Promise<Array<T & { icon: ResolvedProjectIcon }>> {
  const icons = new Map<number, ResolvedProjectIcon>();
  let count = 0;
  let bytes = 0;
  const startedAt = Date.now();
  const byRecency = records
    .map((record, index) => ({ record, index }))
    .sort((a, b) =>
      b.record.lastOpenedAt - a.record.lastOpenedAt || a.index - b.index
    );
  // The record's own icons first: each is a small data URL already in
  // memory, so it costs no worker, no file read and none of the time budget.
  const decisions = new Map<number, ProjectRecordIconDecision>();
  if (projectRecords) {
    for (const { record, index } of byRecency) {
      const decision = projectRecords.iconDecision(record);
      decisions.set(index, decision);
      if (decision.use !== "record" || !decision.icon.dataUrl) continue;
      const iconBytes = Buffer.byteLength(decision.icon.dataUrl, "utf8");
      if (bytes + iconBytes > LIST_ICON_BYTE_BUDGET) continue;
      bytes += iconBytes;
      icons.set(index, decision.icon);
    }
  }
  for (const { record, index } of byRecency) {
    // A record icon past the byte budget stays empty: the local file is not the answer.
    if (icons.has(index) || decisions.get(index)?.use === "record") continue;
    const elapsedMs = Date.now() - startedAt;
    if (
      count >= LIST_ICON_COUNT_BUDGET
      || bytes >= LIST_ICON_BYTE_BUDGET
      || elapsedMs >= resolveBudgetMs
    ) break;
    const icon = await resolveIconBeforeDeadline(
      resolveIcon,
      record.rootPath,
      resolveBudgetMs - elapsedMs,
      projectIconRecordRequest(record, decisions.get(index) ?? null, projectRecords),
    );
    count += 1;
    const iconBytes = icon.dataUrl
      ? Buffer.byteLength(icon.dataUrl, "utf8")
      : 0;
    if (
      iconBytes > REMOTE_ICON_MAX_DATA_URL_BYTES
      || bytes + iconBytes > LIST_ICON_BYTE_BUDGET
    ) {
      icons.set(index, EMPTY_PROJECT_ICON);
      continue;
    }
    bytes += iconBytes;
    icons.set(index, icon);
  }
  return records.map((record, index) => ({
    ...record,
    icon: icons.get(index) ?? EMPTY_PROJECT_ICON,
  }));
}

/**
 * Where a new project goes by default: beside the most recently opened
 * project whose folder still exists, outside the temp folder (a registry
 * keeps deleted test projects there), else `~/Projects`.
 */
async function defaultParentDir(projectRegistry: ProjectRegistry): Promise<string> {
  const recent = [...projectRegistry.list()].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  // Only a project whose own folder is there (so its parent is too): a
  // deleted project's parent may be a folder nobody uses any more. Checked
  // off the event loop, under the same budget as the project list.
  const states = await readProjectFolderStates(recent);
  const beside = recent
    .filter((_record, index) => states[index] === "present")
    .map((record) => path.dirname(record.rootPath))
    .find((parent) => !isInsideTempFolder(parent));
  return beside ?? path.join(os.homedir(), "Projects");
}

async function inspectHandoffStorage(params: Record<string, unknown>) {
  const parentDir = readOptionalString(params.parentDir);
  const repoName = readOptionalString(params.repoName);
  if (!parentDir) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "projects.getHandoffStoragePreflight requires parentDir.");
  }
  if (
    !repoName
    || repoName === "."
    || repoName === ".."
    || repoName.includes("\0")
    || repoName.includes("/")
    || repoName.includes("\\")
  ) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "projects.getHandoffStoragePreflight requires a valid repoName.");
  }
  const normalizedParent = path.resolve(parentDir);
  const targetPath = path.join(normalizedParent, repoName);
  const blockingErrors: string[] = [];
  const warnings: string[] = [];
  if (!fs.existsSync(normalizedParent)) {
    blockingErrors.push(`Destination folder does not exist: ${normalizedParent}`);
  } else if (!fs.statSync(normalizedParent).isDirectory()) {
    blockingErrors.push(`Destination path is not a folder: ${normalizedParent}`);
  } else {
    try {
      fs.accessSync(normalizedParent, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
    } catch {
      blockingErrors.push(`DAEX cannot write to destination folder: ${normalizedParent}`);
    }
  }
  const targetExists = fs.existsSync(targetPath);
  if (targetExists) {
    blockingErrors.push(`A file or folder already exists at ${targetPath}. Add that repository to DAEX or choose another destination.`);
  }
  const requiredBytes = 1_073_741_824;
  let freeBytes = 0;
  if (fs.existsSync(normalizedParent)) {
    try {
      const stats = fs.statfsSync(normalizedParent, { bigint: true });
      freeBytes = Number(stats.bavail * stats.bsize);
    } catch (error) {
      warnings.push(`DAEX could not read free disk space: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const hasEnoughSpace = freeBytes >= requiredBytes;
  if (freeBytes > 0 && !hasEnoughSpace) {
    blockingErrors.push("The destination does not have enough free space for a safe clone and lane worktree.");
  } else if (freeBytes > 0 && freeBytes < requiredBytes * 2) {
    warnings.push("Disk space is above the minimum, but there is limited room for dependencies and build artifacts.");
  }
  const originUrl = readOptionalString(params.originUrl);
  const branchRef = readOptionalString(params.branchRef)?.replace(/^refs\/heads\//, "") ?? null;
  const sourceHeadSha = readOptionalString(params.sourceHeadSha);
  if (originUrl || branchRef || sourceHeadSha) {
    if (!originUrl || !branchRef || !sourceHeadSha) {
      blockingErrors.push("Destination Git authentication preflight is missing repository, branch, or commit details.");
    } else if (
      originUrl.includes("\0")
      || branchRef.includes("\0")
      || branchRef.startsWith("-")
      || branchRef.length > 255
      || !/^[0-9a-f]{40,64}$/i.test(sourceHeadSha)
    ) {
      blockingErrors.push("Destination Git authentication preflight received invalid repository details.");
    } else if (fs.existsSync(normalizedParent) && fs.statSync(normalizedParent).isDirectory()) {
      const githubService = createHeadlessGitHubService(
        normalizedParent,
        machineProjectLogger,
        machineAccountAppGithubOptions(getMachineAccountStores(machineProjectLogger).accountUserId),
      );
      let destinationToken = "";
      const destinationRepo = githubService.parseGitHubRepoFromRemoteUrl(originUrl);
      if (destinationRepo && /^https:\/\//i.test(originUrl)) {
        try {
          destinationToken = await githubService.getGitTransportTokenOrThrowAsync({ owner: destinationRepo.owner });
        } catch {
          // The destination may still have a system credential helper. Let
          // Git try it with terminal prompting disabled below.
        }
      }
      const remoteArgs = [
        "ls-remote",
        "--heads",
        originUrl,
        `refs/heads/${branchRef}`,
      ];
      const remote = await runGit(
        remoteArgs,
        {
          cwd: normalizedParent,
          timeoutMs: 30_000,
          // Destination-owned credentials stay out of command-line arguments.
          env: githubExtraHeaderGitEnv(destinationToken),
          maxOutputBytes: 64_000,
        },
      );
      if (remote.exitCode !== 0) {
        const detail = (remote.stderr.trim() || remote.stdout.trim() || "check the destination Git credential manager").slice(0, 1_000);
        blockingErrors.push(`The destination cannot read the published repository with its own Git credentials: ${detail}`);
      } else {
        const remoteHeadSha = remote.stdout.trim().split(/\s+/)[0] ?? "";
        // A move that carries its own commits (`hasGitBundle`) only needs the
        // repository to be readable; the branch may be behind or unpublished.
        if (params.hasGitBundle !== true && remoteHeadSha !== sourceHeadSha) {
          blockingErrors.push("The destination sees a different published branch commit than the source machine.");
        }
      }
    }
  }
  return {
    parentDir: normalizedParent,
    targetPath,
    freeBytes,
    requiredBytes,
    hasEnoughSpace,
    targetExists,
    blockingErrors,
    warnings,
  };
}

/**
 * A folder named from another computer (`--machine`) arrives as typed there:
 * a leading `~` means this computer's home. `~user` is left as typed.
 */
function expandRemoteHome(typed: string): string {
  return /^~(?=$|[\\/])/.test(typed) ? path.join(os.homedir(), typed.slice(1)) : typed;
}

/**
 * The registered project a `projectId` (or the id it moved to) or `rootPath`
 * names, or null. `rootPath` matches the registered root before any `realpath`.
 */
function findRegisteredProjectRef(
  projectRegistry: ProjectRegistry,
  params: Record<string, unknown>,
): ProjectRecord | null {
  const projectId = readProjectId(params);
  const typedRoot = readOptionalString(params.rootPath);
  const rootPath = typedRoot ? expandRemoteHome(typedRoot) : typedRoot;
  if (projectId) {
    return projectRegistry.getFollowingMoves(projectId);
  }
  return rootPath ? projectRegistry.findAtRootPath(rootPath) : null;
}

/** {@link findRegisteredProjectRef}, or an invalid-params error when it names nothing registered. */
function readRegisteredProjectRef(
  projectRegistry: ProjectRegistry,
  params: Record<string, unknown>,
  method: string,
): ProjectRecord {
  if (!readProjectId(params) && !readOptionalString(params.rootPath)) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `${method} requires projectId or rootPath.`);
  }
  const record = findRegisteredProjectRef(projectRegistry, params);
  if (!record) {
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      `No project ${readProjectId(params) ?? readOptionalString(params.rootPath)} is registered on this machine.`,
    );
  }
  return record;
}

function readProjectId(params: Record<string, unknown>): ProjectId | null {
  const value = params.projectId;
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

/** `params.displayName`, normalized, or null when not asked for. An empty or non-text name is refused. */
function readRequestedProjectDisplayName(params: Record<string, unknown>): ProjectRecordNamedValue | null {
  if (params.displayName === undefined || params.displayName === null) return null;
  const value = typeof params.displayName === "string" ? projectRecordNameValue(params.displayName) : null;
  if (!value) {
    throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "displayName must be a name with at least one visible character.");
  }
  return value;
}

function readProjectRegistrationIntent(
  params: Record<string, unknown>,
): ProjectRegistrationIntent {
  const catalogVisibility =
    params.catalogVisibility === "recent" || params.catalogVisibility === "system"
      ? params.catalogVisibility
      : SYSTEM_PROJECT_REGISTRATION.catalogVisibility;
  const registrationSource: ProjectRegistrationSource =
    params.registrationSource === "desktop" ||
    params.registrationSource === "mobile" ||
    params.registrationSource === "cli-explicit" ||
    params.registrationSource === "runtime-auto" ||
    params.registrationSource === "test"
      ? params.registrationSource
      : SYSTEM_PROJECT_REGISTRATION.registrationSource;
  return { catalogVisibility, registrationSource };
}

/**
 * A call that runs in the caller's work copy there: `ade shell start
 * --machine` (pty.create), or a lane-less `ade apple … --machine`,
 * `ade android … --machine`, `ade screen … --machine` (its desktop screen)
 * or `ade app-control … --machine`. Null for anything else.
 */
function remoteWorkCallKind(
  method: string,
  params: Record<string, unknown>,
): "shell" | "simulator" | "android" | "desktop" | "app_control" | null {
  if (method !== "ade/actions/call" || params.name !== "run_ade_action" || !isRecord(params.arguments)) return null;
  const call = params.arguments;
  if (!isRecord(call.args) || !isRecord(call.args.remoteWork)) return null;
  if (call.domain === "pty" && call.action === "create") return "shell";
  if (call.domain === "ios_simulator") return "simulator";
  if (call.domain === "android_emulator") return "android";
  if (call.domain === "mac_desktop") return "desktop";
  if (call.domain === "app_control") return "app_control";
  return null;
}

/** The tool mark each kind of work on another machine lights (`sessionToolUseRecord.ts`). */
const REMOTE_WORK_TOOL: Record<NonNullable<ReturnType<typeof remoteWorkCallKind>>, SessionToolUseTool> = {
  shell: "machine",
  simulator: "ios-simulator",
  android: "android-emulator",
  desktop: "desktop",
  app_control: "app-control",
};

/** The account directory's platform of a machine, as the kind of its desktop. */
function desktopKindOfPlatform(platform: string | null): SessionToolUseDesktopKind {
  const value = platform?.toLowerCase() ?? "";
  if (value.startsWith("win")) return "windows";
  if (value === "linux") return "linux";
  return "mac";
}

/** The terminal id in a forwarded pty.create answer. */
function remoteWorkCreatedTerminalId(answer: unknown): string | null {
  const created = remoteActionResult(answer);
  return created && typeof created.sessionId === "string" && typeof created.ptyId === "string" ? created.sessionId : null;
}

/** The work copy's lane id there, which that machine returns with the answer (newer ADE only). */
function remoteWorkCopyLaneId(answer: unknown): string | null {
  const result = remoteActionResult(answer);
  const workCopy = result && isRecord(result.workCopy) ? result.workCopy : null;
  return workCopy && typeof workCopy.laneId === "string" ? workCopy.laneId : null;
}

function omitProjectId(
  params: Record<string, unknown>,
): Record<string, unknown> {
  const { projectId: _projectId, ...rest } = params;
  return rest;
}


/**
 * Set a repository up on this machine for another machine's agent
 * (`ade chat create --machine <here> --clone`). The same rules as a
 * cross-machine handoff's destination: GitHub only (cloned from its canonical
 * URL, never the caller's, so no credential travels), the default projects
 * folder, the storage preflight, this machine's own Git credentials, and the
 * clone service's rollback on failure. An already registered checkout wins.
 */
/**
 * A registry record as an RPC answer (`services/projects/publicProjectRecord`).
 * The signed-in account is read only for a linked record, unless the caller
 * passes it (a list reads it once).
 */
function publicProjectRecord<T extends { accountProjectId?: string; accountProjectUserId?: string }>(
  record: T,
  accountUserId?: string | null,
): Omit<T, "accountProjectId" | "accountProjectUserId"> & { accountProjectId?: string } {
  return publicProjectRecordFor(
    record,
    accountUserId !== undefined ? accountUserId : () => getMachineAccountStores(machineProjectLogger).accountUserId(),
  );
}

/** A registered checkout whose origin the signed-in account's project list joins to `identity`. */
async function sameRepositoryCheckout(records: readonly ProjectRecord[], identity: string): Promise<ProjectRecord | undefined> {
  const accountUserId = getMachineAccountStores(machineProjectLogger).accountUserId();
  if (!accountUserId) return undefined;
  const checkouts = withMainFolders(records, accountUserId).filter((record) => {
    const theirs = gitRemoteIdentity(record.gitOriginUrl ?? null);
    return Boolean(theirs) && sameRepositoryOnThisComputer(theirs, identity, accountUserId);
  });
  if (checkouts.length === 0) return undefined;
  const presence = await readProjectFolderPresence(checkouts);
  const picked = pickLiveCheckout(checkouts.map((record, index) => ({ ...record, exists: presence[index] })));
  return records.find((record) => record.projectId === picked?.projectId);
}

async function cloneRepositoryForRemoteAgent(
  projectRegistry: ProjectRegistry,
  originUrl: string | undefined,
  cloneIntoFolder: (input: CloneProjectInput, beforeClone?: () => Promise<void>) => Promise<CloneProjectResult>,
): Promise<ProjectRecord> {
  // The origin comes from another machine: never start ssh for its host.
  const identity = peerGitRemoteIdentity(originUrl);
  const match = identity ? /^github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(identity) : null;
  if (!identity || !match) {
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      "Only GitHub repositories can be set up automatically on another machine. Clone it there by hand.",
    );
  }
  // A person's agent asked for this repository here, so it is listed with the
  // machine's projects (the web and phone catalogs show only those), as a clone
  // from the desktop is. An earlier agent clone was registered hidden.
  const asked: ProjectRegistrationIntent = { catalogVisibility: "recent", registrationSource: "cli-explicit" };
  // Its main folder first, under any address the account's project list joins
  // to it (a rename), so a renamed repository is never cloned a second time
  // beside the checkout already here. Signed out: the same address only.
  const records = projectRegistry.list();
  const existing = await sameRepositoryCheckout(records, identity)
    ?? records.find((record) => gitRemoteIdentity(record.gitOriginUrl ?? null) === identity);
  if (existing) {
    return existing.catalogVisibility === "recent"
      ? existing
      : projectRegistry.setCatalogVisibilityByRootPath(existing.rootPath, asked.catalogVisibility, asked.registrationSource) ?? existing;
  }
  const repoName = match[2]!;
  const parentDir = await defaultParentDir(projectRegistry);
  fs.mkdirSync(parentDir, { recursive: true });
  const result = await cloneIntoFolder(
    { url: `https://github.com/${match[1]}/${repoName}.git`, parentDir, name: repoName },
    // Only a real clone needs the preflight: it refuses any folder already there.
    async () => {
      const preflight = await inspectHandoffStorage({ parentDir, repoName });
      if (preflight.blockingErrors.length) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, `Can't set up ${identity} here: ${preflight.blockingErrors.join(" ")}`);
      }
    },
  );
  return projectRegistry.add(result.rootPath, asked);
}

type HoldCloudWork = <T>(reason: string, ttlMs: number, run: () => Promise<T>) => Promise<T>;

/**
 * A clone into this machine's projects folder with no project open. A second
 * request for the same folder joins the first (the scaffold service), and a
 * folder that already holds this repository is the answer. Nothing on a cloud
 * computer's busy list sees such a clone, so it is held while it runs; the
 * hold wraps only a real clone. `partialClone`: see `CloneRepositoryOptions`.
 */
function machineCloneIntoFolder(holdCloudWork: HoldCloudWork | null, partialClone = false) {
  const whileFirstCloneHeld = <T>(run: () => Promise<T>): Promise<T> =>
    holdCloudWork ? holdCloudWork("first_clone", 30 * 60_000, run) : run();
  return async (input: CloneProjectInput, beforeClone?: () => Promise<void>): Promise<CloneProjectResult> =>
    await (await createMachineProjectScaffoldService()).cloneRepository(input, {
      reuseExistingCheckout: true,
      beforeClone,
      wrapClone: whileFirstCloneHeld,
      partialClone,
    });
}

/**
 * `machines.cloneForAgent`'s work, for this machine's own brain: a new cloud
 * computer of a server launch sets its lane's repository up at boot, with the
 * same rules (GitHub only, its canonical URL, this machine's own Git
 * sign-in, an existing checkout wins). That launch asks for a partial clone
 * (`partialClone`), which only a DAEX Cloud computer makes.
 */
export async function setUpRepositoryOnThisMachine(
  projectRegistry: ProjectRegistry,
  originUrl: string,
  holdCloudWork: HoldCloudWork | null,
  options: { partialClone?: boolean } = {},
): Promise<ProjectRecord> {
  return await cloneRepositoryForRemoteAgent(projectRegistry, originUrl, machineCloneIntoFolder(holdCloudWork, options.partialClone === true));
}

function readEventCategory(value: unknown): RuntimeEventCategory | null {
  return isRemoteRuntimeEventCategory(value) ? value : null;
}

function readCursor(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : 0;
}

function readLimit(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(1, Math.min(1000, Math.floor(value)))
    : 100;
}

/**
 * Long actions callers follow by job id. One map for the whole brain: the
 * call sent again after a dropped link arrives on a new connection.
 */
const backgroundActionJobs = createBackgroundActionJobs();

export function createMultiProjectRpcRequestHandler(
  options: MultiProjectRpcHandlerOptions,
): JsonRpcHandler & {
  dispose: () => void;
  setNotifier: (notify: JsonRpcNotifier | null) => void;
} {
  const projectRegistry = options.projectRegistry ?? new ProjectRegistry();
  const projectRecords = options.projectRecords ?? null;
  const registerAccountConfigRoot = options.registerAccountConfigRoot
    ?? registerAccountConfigProjectRoot;
  const registerAccountProjects = (): void => {
    for (const project of projectRegistry.list()) {
      registerAccountConfigRoot(project.rootPath);
    }
  };
  registerAccountProjects();
  const cloneIntoFolder = machineCloneIntoFolder(options.holdCloudWork ?? null);
  const accountAuthService = options.accountAuthService ?? getSharedAccountAuthService({
    projectRoots: () => projectRegistry.list().map((project) => project.rootPath),
  });
  const reconcileAccountOwnership = options.reconcileAccountOwnership
    ?? reconcileAccountOwnedMachineTrust;
  const currentAccountOwnerUserId = (): string | null => {
    const status = accountAuthService.getStatus();
    return status.signedIn ? status.userId?.trim() || null : null;
  };
  /** The account's machine directory, as this brain reaches it. */
  const accountMachineDirectory = (): AccountMachineDirectoryService =>
    new AccountMachineDirectoryService(accountAuthService, {
      appVersion: options.serverVersion,
      directoryBaseUrl: () => getSharedAccountDirectoryBaseUrl({
        projectRoots: () => projectRegistry.list().map((record) => record.rootPath),
      }),
    });
  /** The account directory with this computer's account token, as the copy sync reaches it. */
  const accountProjectDirectoryAccess: LaneShareDirectoryAccess = {
    getAccessToken: async (tokenOptions) => {
      if (!accountAuthService.getStatus().signedIn) return null;
      return (await accountAuthService.getAccessToken(tokenOptions)).trim() || null;
    },
    getDirectoryBaseUrl: () => {
      const configured = getSharedAccountDirectoryBaseUrl({
        projectRoots: () => projectRegistry.list().map((record) => record.rootPath),
      });
      return shouldIgnoreDevelopmentAccountDirectoryUrl(configured, process.env) ? undefined : configured;
    },
  };
  /** Puts a registered project on the signed-in account (`projects.addToAccount`, `projects.clone`). */
  const addRegisteredProjectToAccount = (record: ProjectRecord): Promise<AccountProjectAddAnswer> =>
    addProjectToAccount({
      record,
      access: accountProjectDirectoryAccess,
      reread: (projectId) => projectRegistry.get(projectId),
      warn: (event, data) => machineProjectLogger.warn(event, data),
    });
  /** This computer's account machine key, or null when it has none or it cannot be read. */
  const localAccountMachineKey = (): string | null => {
    try {
      return createSyncCloudRelayStore({
        filePath: path.join(resolveMachineAdeLayout().secretsDir, "sync-cloud-relay.json"),
      }).getMachineIdentity().machineKey.trim() || null;
    } catch (error) {
      // Without the key a removal card cannot mark this computer, so say why.
      machineProjectLogger.warn("account.local_machine_key_unreadable", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };
  const accountOwnerUserIdFromStatus = (value: unknown): string | null => {
    if (!isRecord(value) || value.signedIn !== true) return null;
    return typeof value.userId === "string" ? value.userId.trim() || null : null;
  };
  // A GitHub token that a clone with no project open copied from the account
  // (createMachineProjectScaffoldService) goes with that account: on sign-out,
  // and when another account signs in. A token pasted on this machine stays.
  const purgeAccountGithubToken = (): void => {
    try {
      createHeadlessGitHubService(process.cwd(), machineProjectLogger).purgeAccountPat();
    } catch (error) {
      process.stderr.write(`Warning: could not remove the account's GitHub token from this machine: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  };
  const stopGithubTokenSignOut = accountAuthService.onSignedOut?.(() => {
    machineGithubTokenUserId = null;
    purgeAccountGithubToken();
    // Every saved machine goes with a real sign-out, from any surface (the
    // CLI's logout, or this computer being removed or wiped). A session that
    // is only unreadable for a moment also reads as signed out; it keeps them.
    if (accountAuthService.getStatus().sessionState !== "signed_out") return;
    // A desktop that is closed now drops its remote recents on launch.
    recordMachinesForgotten();
    try {
      reconcileAccountOwnership(null, { signedOut: true });
    } catch (error) {
      machineProjectLogger.warn("account.signed_out_machines_forget_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
  const stopGithubTokenSignIn = accountAuthService.onSignedIn(() => {
    const next = currentAccountOwnerUserId();
    if (machineGithubTokenUserId && next !== machineGithubTokenUserId) {
      machineGithubTokenUserId = null;
      purgeAccountGithubToken();
    }
  });
  const ownsPersonalChatScope = options.personalChatScope == null;
  const personalChatScope = options.personalChatScope ?? createPersonalChatScope();
  const providerStatus = options.providerStatus ?? createProviderStatusService();
  const sdkCapabilities = () => ({
    ...(options.bots ? { bots: { version: 1 } } : {}),
    personalChats: personalChatScope.capabilities(),
    providers: providerStatus.capabilities(),
    providerAccounts: { actions: [...PROVIDER_ACCOUNT_ACTIONS] },
    credentials: { actions: [...CREDENTIAL_ACTIONS] },
    presets: { actions: [...PRESET_ACTIONS] },
  });
  const handlers = new Map<ProjectId, Promise<HandlerEntry>>();
  /**
   * Project handlers for callers on another machine, keyed by project and the
   * caller's foreign session id. Each is initialized as that one caller, so
   * ownership checks (PTYs, devices, proof) see a distinct, non-local chat.
   */
  const foreignHandlers = new Map<string, Promise<HandlerEntry>>();
  /** The one handler for the bots scope's runtime, rebuilt when that runtime is replaced. */
  let botsScopeHandler: { runtime: AdeRuntime; entry: Promise<HandlerEntry> } | null = null;
  const foreignHandlerKey = (projectId: ProjectId, foreignSessionId: string): string =>
    `${projectId}\u0000${foreignSessionId}`;
  const eventSubscriptions = new Map<string, RuntimeEventSubscription>();
  /**
   * Set by `handler.dispose`. Both subscribe paths await before registering, so
   * without this a subscription created during teardown would be registered
   * into an already-drained map and never cleaned up.
   */
  let disposed = false;
  /** This connection is a desktop window (`brainIdleMemory.ts`). */
  let countedAsDesktop = false;
  /**
   * This connection comes from another machine (a phone, another computer, the
   * web app, another machine's agents): a paired channel names its device. It
   * keeps the brain's idle memory release away while it is open.
   */
  let countedAsRemote = Boolean(options.peerDeviceId?.trim());
  if (countedAsRemote) noteUserClientOpened("remote");
  const frameDemand = createConnectionFrameDemand();
  const disposeProjectRuntimeCaches = (projectId: ProjectId): void => {
    frameDemand.forgetProject(projectId);
    const cached = handlers.get(projectId);
    handlers.delete(projectId);
    if (cached) {
      void cached.then((entry) => entry.handler.dispose?.()).catch(() => {});
    }
    for (const [key, foreign] of [...foreignHandlers.entries()]) {
      if (!key.startsWith(`${projectId}\u0000`)) continue;
      foreignHandlers.delete(key);
      void foreign.then((entry) => entry.handler.dispose?.()).catch(() => {});
    }
    for (const subscription of [...eventSubscriptions.values()]) {
      if (subscription.projectId !== projectId) continue;
      subscription.unsubscribe();
      eventSubscriptions.delete(subscription.id);
    }
  };
  const scopeRegistry =
    options.scopeRegistry ??
    new ProjectScopeRegistry(projectRegistry);
  const removeScopeDisposeListener =
    typeof (scopeRegistry as Partial<ProjectScopeRegistry>).onDispose ===
    "function"
      ? scopeRegistry.onDispose(disposeProjectRuntimeCaches)
      : null;
  /** Stops a project that is being removed: its booted scope and this connection's handler. Never its entry or folder. */
  const stopProjectForRemoval = async (projectId: ProjectId): Promise<void> => {
    const rootPath = projectRegistry.get(projectId)?.rootPath ?? null;
    // Nothing will re-adopt a removed project's devices, so they stop.
    await scopeRegistry.dispose(projectId, "unregister");
    // The stop just saved its open CLIs to reopen; a removed project keeps none.
    if (rootPath) forgetCliSessionsToReopen(rootPath);
    handlers.delete(projectId);
  };
  /** Forgets a project: its booted scope, this connection's handler, then its registry entry. Never its folder. */
  const removeProject = async (projectId: ProjectId): Promise<boolean> => {
    await stopProjectForRemoval(projectId);
    return projectRegistry.remove(projectId);
  };
  const projectCopyRemoval = createProjectCopyRemoval({
    projectRegistry,
    scopeRegistry,
    stopProject: stopProjectForRemoval,
    adeHome: resolveMachineAdeLayout().adeDir,
  });
  let initializedParams: Record<string, unknown> | null = null;
  let notifier: JsonRpcNotifier | null = null;
  let nextSubscriptionId = 1;
  /**
   * The name this connection's client gave itself in `ade/initialize`:
   * `clientName`, else `clientInfo.name`, as the project RPC reads it. The
   * desktop and the `ade` CLI send only `clientInfo.name`.
   */
  const callerClientName = (): string | null => {
    if (!isRecord(initializedParams)) return null;
    if (typeof initializedParams.clientName === "string") return initializedParams.clientName;
    const clientInfo = initializedParams.clientInfo;
    return isRecord(clientInfo) && typeof clientInfo.name === "string" ? clientInfo.name : null;
  };
  /**
   * The account sign-in funnel for `ade login` and any other non-desktop
   * caller (`accountSignInAnalytics.ts`). One connection is one attempt: the
   * command runs its browser and device sign-ins side by side. A desktop
   * caller is left out, because the desktop records its own sign-ins.
   */
  let accountSignInAnalytics: AccountSignInAnalytics | null = null;
  const accountSignInAnalyticsForCaller = (): AccountSignInAnalytics | null => {
    const analytics = options.productAnalyticsService;
    if (!analytics?.capture || isDesktopClientName(callerClientName())) return null;
    accountSignInAnalytics ??= createSharedAttemptSignInAnalytics({
      capture: (input) => analytics.capture?.(input),
      surface: "cli",
      onCaptureError: (error) => machineProjectLogger.warn("account.sign_in_analytics_failed", {
        errorKind: error instanceof Error ? error.name : "unknown",
      }),
    });
    return accountSignInAnalytics;
  };
  /** The chat this connection's caller claims to be, as every local `ade` call does. */
  const callerChatSessionId = (): string | null => {
    const identity = callerIdentity();
    return identity && typeof identity.chatSessionId === "string" ? identity.chatSessionId.trim() || null : null;
  };
  const callerIdentity = (): Record<string, unknown> | null =>
    isRecord(initializedParams) && isRecord(initializedParams.identity)
      ? initializedParams.identity
      : null;
  /**
   * Whether this connection is the SDK host that spawned this embedded
   * runtime. Reaching the socket is not enough: the runtime's own agents get an
   * `ade` CLI pointed at it, and a prompt-injected agent must not be able to
   * sign the end user's accounts out or read their key list. The host proves
   * itself with the per-spawn secret it put in our environment (which the
   * runtime removed before starting anything that could inherit it).
   */
  const callerIsEmbeddedHost = (): boolean => {
    const expected = options.runtimeProfile === "embedded" ? options.embeddedHostToken ?? null : null;
    const offered = isRecord(initializedParams) && typeof initializedParams.embeddedHostToken === "string"
      ? initializedParams.embeddedHostToken
      : null;
    if (!expected || !offered) return false;
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(offered, "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
  };
  const callerRole = () => {
    const identityRecord = callerIdentity();
    return resolveSessionBoundRole({
      defaultRole: normalizeAdeRuntimeRole(process.env.ADE_DEFAULT_ROLE),
      requestedRole: normalizeAdeRuntimeRole(
        identityRecord ? identityRecord.role : null,
      ),
      chatSessionId: identityRecord && typeof identityRecord.chatSessionId === "string"
        ? identityRecord.chatSessionId.trim() || null
        : null,
    });
  };

  /**
   * One notification shape for both scopes. `scope` is the discriminator and
   * `projectId` is null for the personal scope — a client keyed only on
   * `projectId` would otherwise have to guess what a missing one meant.
   */
  const emitRuntimeEvent = (
    subscriptionId: string,
    projectId: ProjectId | null,
    event: BufferedEvent,
    eventEpoch: string,
  ): void => {
    const params = {
      subscriptionId,
      projectId,
      scope: projectId == null ? "personal" : "project",
      event,
      eventEpoch,
    };
    // A frame is skipped for a client that is behind; the newest skipped frame
    // of each lane follows once it catches up.
    if (isHighVolumeRuntimeEvent(event)) {
      notifier?.("runtime/event", params, {
        droppable: true,
        supersedeKey: `${subscriptionId}:${runtimeEventFrameLaneId(event) ?? ""}`,
      });
    } else {
      notifier?.("runtime/event", params);
    }
  };

  /**
   * This computer's own settings with no project (`MACHINE_SCOPE_PROJECT_ID`):
   * the machine-owned runtime personal chats run in.
   */
  const machineScopeRuntime = async (): Promise<AdeRuntime> => {
    if (typeof personalChatScope.runtimeForDelivery !== "function") {
      throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "This runtime has no machine scope.");
    }
    const runtime = await personalChatScope.runtimeForDelivery();
    const lentAlready = lentMachineScopeRuntimes.get(runtime);
    if (lentAlready) return lentAlready;
    const createAndroid = await options.machineScopeAndroid?.();
    return withLentMachineServices(runtime, (owner) => ({
      account: options.machineScopeAccountStores?.() ?? null,
      // The brain's own service, the one `keepAwake.call` answers from.
      keepAwake: (options.keepAwakeService as AdeRuntime["keepAwakeService"] | null | undefined) ?? null,
      android: createAndroid?.((event) => {
        owner.eventBuffer.push({
          timestamp: new Date().toISOString(),
          category: "runtime",
          payload: { type: "android_emulator_event", event },
        });
      }) ?? null,
    }));
  };

  /**
   * The runtime a project id names, and its App Control (whose frames a
   * connection asks for): a project's scope, or for `MACHINE_SCOPE_PROJECT_ID`
   * this computer's own settings, which show no App Control frames. The one
   * place the machine scope is told apart from a project.
   */
  const scopeFor = async (
    projectId: ProjectId,
    requestedBy?: string,
  ): Promise<{ runtime: AdeRuntime; appControl: NonNullable<AdeRuntime["appControlService"]> | null; machineScope: boolean }> => {
    if (projectId === MACHINE_SCOPE_PROJECT_ID) {
      return { runtime: await machineScopeRuntime(), appControl: null, machineScope: true };
    }
    const scope = await scopeRegistry.get(projectId, { requestedBy });
    return { runtime: scope.runtime, appControl: scope.runtime.appControlService ?? null, machineScope: false };
  };

  /**
   * The request handler for a project id (`scopeFor`), built and initialized
   * the same way for a project and for the machine scope, so their role
   * checks are the same. One cache and one dispose path for both.
   */
  const getProjectHandler = async (
    projectId: ProjectId,
    requestedBy?: string,
  ): Promise<HandlerEntry> => {
    const cached = handlers.get(projectId);
    if (cached) return await cached;

    const pending = (async () => {
      const scope = await scopeFor(projectId, requestedBy);
      const handler = createAdeRpcRequestHandler({
        runtime: scope.runtime,
        serverVersion: options.serverVersion,
      });
      if (initializedParams) {
        await handler({
          jsonrpc: "2.0",
          id: scope.machineScope ? "initialize-machine-scope" : "initialize-project-scope",
          method: "ade/initialize",
          params: initializedParams,
        });
      }
      return { handler };
    })();
    handlers.set(projectId, pending);

    try {
      return await pending;
    } catch (error) {
      if (handlers.get(projectId) === pending) handlers.delete(projectId);
      throw error;
    }
  };

  /**
   * The foreign session id for this request, when it comes from another
   * machine's agent bridge. Null for every other caller: a local process may
   * name itself `AGENT_REMOTE_CLIENT_NAME`, but without a paired peer there is
   * no machine to attribute it to, so it is refused rather than trusted.
   */
  const resolveForeignCaller = (params: Record<string, unknown>): string | null => {
    if (!isAgentRemoteClientName(callerClientName())) return null;
    const peerDeviceId = options.peerDeviceId?.trim() || "";
    if (!peerDeviceId) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidRequest,
        "Calls from another machine's agents must arrive over a paired connection.",
      );
    }
    const claim = isRecord(params[REMOTE_CALLER_PARAM]) ? params[REMOTE_CALLER_PARAM] : {};
    const chatSessionId = typeof claim.chatSessionId === "string" ? claim.chatSessionId : null;
    const foreignId = foreignCallerSessionId(peerDeviceId, chatSessionId);
    if (!foreignId) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "The remote caller's chat id is not valid.");
    }
    // Where to send a child's report and how far a child may go. Recorded for
    // every remote chat caller; the store skips unchanged entries.
    if (chatSessionId) {
      rememberExternalChat(foreignId, {
        scope: null,
        machineKey: typeof claim.machineKey === "string" ? claim.machineKey.trim().slice(0, 200) || null : null,
        machineName: typeof claim.machineName === "string" ? claim.machineName.trim().slice(0, 120) || null : null,
        permissionLevel: readPermissionLevel(claim.permissionLevel),
      });
      // The latest turn it called in, for `release_remote_work_devices`.
      if (typeof claim.turnId === "string") noteExternalChatTurn(foreignId, claim.turnId.trim().slice(0, 200));
    }
    return foreignId;
  };

  /**
   * `EXPECTED_REPOSITORY_PARAM`: the caller picked this checkout under another
   * address of its repository (a rename). Runs only when the checkout's own
   * address is that repository by THIS machine's proof (its own GitHub lookup
   * gives the account project's id, `repositoryKeys`); another repository that
   * took an old address, or an address this machine never proved, is refused
   * and nothing runs.
   */
  const assertProjectIsExpectedRepository = (projectId: ProjectId, params: Record<string, unknown>): void => {
    const raw = params[EXPECTED_REPOSITORY_PARAM];
    if (raw === undefined) return;
    const expected = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    const record = projectRegistry.getFollowingMoves(projectId);
    let origin: string | null = record?.gitOriginUrl ?? null;
    try {
      if (record) origin = readCheckoutOriginUrl(record.rootPath) ?? origin;
    } catch {
      // The registry's origin stands in.
    }
    const own = repoScopeKeyOf(origin);
    const accountUserId = options.getAccountUserId
      ? options.getAccountUserId()
      : getMachineAccountStores(machineProjectLogger).accountUserId();
    if (expected && own && (own === expected || repositoryKeysOnThisComputer(own, accountUserId).read.includes(expected))) return;
    throw new JsonRpcError(
      JsonRpcErrorCode.invalidParams,
      `This machine can't confirm that its checkout is the repository the call names (${expected.replace(/^repo:/, "") || "none"}), so nothing ran. Open that repository here, or pass --project.`,
    );
  };

  /** A field of this request's remote claim (calling chat, wake token). */
  const claimField = (params: Record<string, unknown>, field: "chatSessionId" | "wakeToken"): string | null => {
    const claim = isRecord(params[REMOTE_CALLER_PARAM]) ? params[REMOTE_CALLER_PARAM] : {};
    const value = claim[field];
    return typeof value === "string" ? value.trim().slice(0, 200) || null : null;
  };

  const getForeignCallerProjectHandler = async (
    projectId: ProjectId,
    foreignSessionId: string,
  ): Promise<HandlerEntry> => {
    const key = foreignHandlerKey(projectId, foreignSessionId);
    const cached = foreignHandlers.get(key);
    if (cached) {
      // Refresh recency: Map iteration order is insertion order.
      foreignHandlers.delete(key);
      foreignHandlers.set(key, cached);
      return await cached;
    }
    while (foreignHandlers.size >= MAX_FOREIGN_CALLER_HANDLERS) {
      const [oldestKey, oldest] = foreignHandlers.entries().next().value as [string, Promise<HandlerEntry>];
      foreignHandlers.delete(oldestKey);
      void oldest.then((entry) => entry.handler.dispose?.()).catch(() => {});
    }
    const pending = (async () => {
      const scope = await scopeRegistry.get(projectId);
      const handler = createAdeRpcRequestHandler({
        runtime: scope.runtime,
        serverVersion: options.serverVersion,
      });
      await handler({
        jsonrpc: "2.0",
        id: "initialize-foreign-caller-scope",
        method: "ade/initialize",
        params: {
          ...(initializedParams ?? {}),
          identity: {
            role: "agent",
            callerId: foreignSessionId,
            chatSessionId: foreignSessionId,
          },
        },
      });
      return { handler };
    })();
    foreignHandlers.set(key, pending);
    try {
      return await pending;
    } catch (error) {
      if (foreignHandlers.get(key) === pending) foreignHandlers.delete(key);
      throw error;
    }
  };

  const orderedProjectRecords = (preferredProjectId: ProjectId) => {
    const records = projectRegistry.list();
    return [
      ...records.filter((record) => record.projectId === preferredProjectId),
      ...records
        .filter((record) => record.projectId !== preferredProjectId)
        .sort((left, right) => right.lastOpenedAt - left.lastOpenedAt),
    ];
  };

  const isProjectBackedChatToolType = (value: unknown): boolean => {
    const toolType = typeof value === "string" ? value.trim().toLowerCase() : "";
    return toolType === "cursor" || toolType.endsWith("-chat");
  };

  /** Hand the event loop one turn, so a pass over every project cannot starve timers. */
  const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

  /**
   * Which registered project owns this chat. Only the caller's own project and
   * projects that are already loaded are asked through their runtime; every
   * other project is asked from its database on disk, so the lookup never
   * loads a project just to learn the chat is not there.
   */
  const resolveProjectBackedChatOwner = async (
    sessionId: string,
    preferredProjectId: ProjectId,
  ): Promise<ProjectId | null> => {
    for (const record of orderedProjectRecords(preferredProjectId)) {
      try {
        const booted = record.projectId === preferredProjectId
          ? scopeRegistry.get(record.projectId)
          : scopeRegistry.getIfBooted(record.projectId);
        if (booted) {
          const scope = await booted;
          if (isProjectBackedChatToolType(scope.runtime.sessionService.get(sessionId)?.toolType)) {
            return record.projectId;
          }
          continue;
        }
        // A refused project's database is not read here, on the brain's thread.
        if (scopeRegistry.isOpenBlocked(record.projectId)) continue;
        if (isProjectBackedChatToolType(readSessionToolTypeFromDisk(record.rootPath, sessionId))) {
          return record.projectId;
        }
        await yieldToEventLoop();
      } catch {
        // A stale/unavailable registered project cannot own a readable chat in
        // this process. Continue through the remaining project-backed scopes.
      }
    }
    return null;
  };

  type ProjectRecordForSearch = ReturnType<typeof orderedProjectRecords>[number];
  type UnloadedProjectSearch =
    | {
        status: "searched";
        items: SearchResultItem[];
        totalByKind: Partial<Record<SearchDocKind, number>>;
        truncated: boolean;
      }
    /** `entry` is the text listed under projectsUnavailable. */
    | { status: "unavailable"; entry: string };

  /**
   * Answers a chat search for one project whose runtime is not loaded, from its
   * index file. A project with no index yet has no indexed chats, so it is
   * searched with no hits. A project whose folder is gone, or whose index this
   * build cannot read, is unavailable; the index is rebuilt when the project is
   * opened in ADE, and nothing here creates, migrates or deletes it.
   */
  const searchUnloadedProjectIndex = (
    record: ProjectRecordForSearch,
    query: { query: string; laneId: string | null },
  ): UnloadedProjectSearch => {
    // A refused project's folder is not read here, on the brain's thread.
    if (scopeRegistry.isOpenBlocked(record.projectId)) {
      return {
        status: "unavailable",
        entry: `${record.displayName} (its folder is too slow for DAEX to open; \`daex projects retry\` opens it again)`,
      };
    }
    if (!fs.existsSync(record.rootPath)) {
      return { status: "unavailable", entry: record.displayName };
    }
    const indexed = querySearchIndexReadOnly({
      cacheDir: resolveAdeLayout(record.rootPath).cacheDir,
      query: query.query,
      kinds: ["chat"],
      laneId: query.laneId,
      limit: 200,
    });
    if (indexed.status === "unusable") {
      return {
        status: "unavailable",
        entry: `${record.displayName} (its search index is from another DAEX version or unreadable; open this project in DAEX once to rebuild it)`,
      };
    }
    if (indexed.status === "busy") {
      return {
        status: "unavailable",
        entry: `${record.displayName} (its search index is busy; run the search again)`,
      };
    }
    if (indexed.status === "missing") {
      return { status: "searched", items: [], totalByKind: {}, truncated: false };
    }
    return {
      status: "searched",
      items: indexed.results.map((item) => ({
        ...item,
        projectId: record.projectId,
        projectName: record.displayName,
        projectRoot: record.rootPath,
      })),
      totalByKind: indexed.totalByKind,
      truncated: indexed.truncated,
    };
  };

  const aggregateProjectSearch = async (args: {
    request: JsonRpcRequest;
    params: Record<string, unknown>;
    preferredProjectId: ProjectId;
    actionEnvelope: Record<string, unknown>;
    queryArgs: Record<string, unknown>;
  }): Promise<unknown> => {
    const explicitKinds = Array.isArray(args.queryArgs.kinds)
      ? args.queryArgs.kinds.filter((kind): kind is SearchDocKind => typeof kind === "string")
      : null;
    if (explicitKinds && !explicitKinds.includes("chat")) {
      const entry = await getProjectHandler(args.preferredProjectId);
      return entry.handler({
        ...args.request,
        params: omitProjectId(args.params),
      });
    }

    const requestedLimit = typeof args.queryArgs.limit === "number" && Number.isFinite(args.queryArgs.limit)
      ? Math.max(1, Math.min(200, Math.floor(args.queryArgs.limit)))
      : 50;
    const offset = (() => {
      if (typeof args.queryArgs.cursor !== "string" || !args.queryArgs.cursor.trim()) return 0;
      try {
        const decoded = JSON.parse(Buffer.from(args.queryArgs.cursor, "base64").toString("utf8"));
        return isRecord(decoded) && typeof decoded.offset === "number" && Number.isInteger(decoded.offset)
          ? Math.max(0, decoded.offset)
          : 0;
      } catch {
        return 0;
      }
    })();
    const records = orderedProjectRecords(args.preferredProjectId);
    const buckets: SearchResultItem[][] = [];
    const totals: Partial<Record<SearchDocKind, number>> = {};
    const unavailableProjects: string[] = [];
    let baseResponse: Record<string, unknown> | null = null;
    let firstError: unknown = null;
    let resultsTruncated = false;

    for (const record of records) {
      const isPreferred = record.projectId === args.preferredProjectId;
      try {
        // The caller's project and projects whose runtime is already loaded
        // answer through their own search service. Every other project is
        // answered from its index file, so a search never loads a runtime per
        // registered project and the brain's event loop stays responsive.
        if (!isPreferred && !scopeRegistry.getIfBooted(record.projectId)) {
          await yieldToEventLoop();
          const unloaded = searchUnloadedProjectIndex(record, {
            query: typeof args.queryArgs.query === "string" ? args.queryArgs.query : "",
            laneId: typeof args.queryArgs.laneId === "string" ? args.queryArgs.laneId : null,
          });
          if (unloaded.status === "unavailable") {
            unavailableProjects.push(unloaded.entry);
            continue;
          }
          resultsTruncated ||= unloaded.truncated;
          buckets.push(unloaded.items);
          for (const [kind, count] of Object.entries(unloaded.totalByKind)) {
            totals[kind as SearchDocKind] = (totals[kind as SearchDocKind] ?? 0) + count;
          }
          continue;
        }
        const entry = await getProjectHandler(record.projectId);
        const projectQueryArgs: Record<string, unknown> = {
          ...args.queryArgs,
          ...(isPreferred
            ? {}
            : { kinds: ["chat"] }),
          limit: 200,
        };
        delete projectQueryArgs.cursor;
        delete projectQueryArgs.callerScope;
        const response = await entry.handler({
          ...args.request,
          params: {
            ...omitProjectId(args.params),
            arguments: {
              ...args.actionEnvelope,
              args: projectQueryArgs,
            },
          },
        });
        if (!isRecord(response) || !isRecord(response.result)) continue;
        if (isPreferred) baseResponse = response;
        const result = decodeSearchQueryResult(response.result);
        resultsTruncated ||= result.nextCursor != null;
        const projectResults = result.results.map((item) => ({
          ...item,
          projectId: record.projectId,
          projectName: record.displayName,
          projectRoot: record.rootPath,
        }));
        buckets.push(projectResults);
        for (const [kind, count] of Object.entries(result.totalByKind)) {
          totals[kind as SearchDocKind] = (totals[kind as SearchDocKind] ?? 0) + count;
        }
      } catch (error) {
        firstError ??= error;
        unavailableProjects.push(record.displayName);
      }
    }
    if (!buckets.length && firstError) throw firstError;

    // Preserve each project's relevance order while preventing one project
    // from burying every other project's top chat hit.
    const interleaved: SearchResultItem[] = [];
    const maxBucketLength = Math.max(0, ...buckets.map((bucket) => bucket.length));
    for (let index = 0; index < maxBucketLength; index += 1) {
      for (const bucket of buckets) {
        const item = bucket[index];
        if (item) interleaved.push(item);
      }
    }
    const page = interleaved.slice(offset, offset + requestedLimit);
    const nextCursor = offset + requestedLimit < interleaved.length
      ? Buffer.from(JSON.stringify({ offset: offset + requestedLimit, scope: "machine-project-chats" }), "utf8").toString("base64")
      : null;
    const merged: SearchQueryResult = {
      results: page,
      totalByKind: totals,
      nextCursor,
      projectsSearched: buckets.length,
      ...(unavailableProjects.length ? { projectsUnavailable: unavailableProjects } : {}),
      ...(resultsTruncated ? { resultsTruncated: true } : {}),
    };
    return {
      ...(baseResponse ?? {
        domain: "search",
        action: "query",
        statusHints: {
          operationId: null,
          testRunId: null,
          chatSessionId: null,
          runId: null,
        },
      }),
      result: merged,
    };
  };

  /**
   * A scout's screen events (`mac_desktop_event`) for the person's client
   * watching it through the bots scope's pin, live only: nothing else the
   * scope does (its chats) rides this feed, and no replay. Never boots the
   * scope.
   */
  const subscribeBotsScopeScreenEvents = async () => {
    const { runtime, person } = await botsScopeCaller();
    if (!person) {
      throw new JsonRpcError(
        JsonRpcErrorCode.policyDenied,
        `Only your own ${BRAND.NAME} can watch a ${BRAND.BOT_NOUN}'s screen.`,
        { kind: "session_scope_denied", method: "runtimeEvents.subscribe", callerSessionId: callerChatSessionId() },
      );
    }
    const subscriptionId = `runtime-events-${nextSubscriptionId++}`;
    const eventEpoch = runtime.eventBuffer.epoch();
    const unsubscribe = runtime.eventBuffer.subscribe((event) => {
      const payload = event.payload && typeof event.payload === "object" ? event.payload as Record<string, unknown> : null;
      if (payload?.type === "mac_desktop_event") emitRuntimeEvent(subscriptionId, BOTS_SCOPE_PROJECT_ID, event, eventEpoch);
    });
    if (disposed) {
      unsubscribe();
      throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, "The connection closed before the runtime event subscription was ready.");
    }
    eventSubscriptions.set(subscriptionId, {
      id: subscriptionId,
      projectId: BOTS_SCOPE_PROJECT_ID,
      unsubscribe,
    });
    return {
      subscriptionId,
      nextCursor: runtime.eventBuffer.latestCursor(),
      hasMore: false,
      eventEpoch,
      gap: false,
      oldestCursor: null,
    };
  };

  const subscribeRuntimeEvents = async (params: Record<string, unknown>) => {
    const projectId = readProjectId(params);
    if (!projectId) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "runtimeEvents.subscribe requires projectId.",
      );
    }
    if (projectId === BOTS_SCOPE_PROJECT_ID) return await subscribeBotsScopeScreenEvents();
    const category =
      params.category == null ? null : readEventCategory(params.category);
    if (params.category != null && !category) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "runtimeEvents.subscribe category is invalid.",
      );
    }
    const cursor = readCursor(params.cursor);
    const limit = readLimit(params.limit);
    const replay = params.replay !== false;
    // Opt-in, and deliberately default-off: a screencast frame is megabytes a
    // second of base64 JPEG that only a subscriber able to paint it has any use
    // for. Sent unasked over a paired sync transport it buffered `rpc_data`
    // past the required-send ceiling and the host closed the whole connection
    // (4001 "Required sync response backpressured"). See `runtimeEventVolume`.
    const includeHighVolumeEvents = params.includeHighVolumeEvents === true;
    // Terminal output only for the terminals the client shows (null: all).
    const ptyDataFilter = { ids: readPtyDataIds(params.ptyDataIds) };
    // The machine scope (a computer's own settings) streams its runtime's
    // events the same way (`scopeFor`); it has no App Control frames.
    const scope = await scopeFor(projectId);
    const subscriptionId = `runtime-events-${nextSubscriptionId++}`;
    const eventEpoch = scope.runtime.eventBuffer.epoch();
    const shouldForward = (event: BufferedEvent): boolean => {
      if (category && event.category !== category) return false;
      // Skipped, never queued: the frame after this one is already a better
      // picture of the same screen, so a dropped frame costs nothing and a
      // buffered one costs the transport.
      if (!includeHighVolumeEvents && isHighVolumeRuntimeEvent(event)) return false;
      return passesPtyDataFilter(event, ptyDataFilter.ids);
    };
    const unsubscribe = scope.runtime.eventBuffer.subscribe((event) => {
      if (shouldForward(event))
        emitRuntimeEvent(subscriptionId, projectId, event, eventEpoch);
    });
    // Same race as the personal path below: `scopeRegistry.get` is awaited
    // above, and a connection that closed during it has already drained the
    // subscription map. Pre-existing, but identical in shape and in touched
    // code, so it is fixed rather than left as the one that still leaks.
    if (disposed) {
      unsubscribe();
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidRequest,
        "The connection closed before the runtime event subscription was ready.",
      );
    }
    const frameService = scope.appControl;
    // A scope that restarted under this connection has a fresh service with no
    // demand; this puts back what the connection last declared for it.
    frameDemand.apply(projectId, frameService);
    const releaseLegacyFrameDemand = includeHighVolumeEvents && frameService
      ? frameDemand.holdForLegacySubscription(subscriptionId, frameService)
      : null;
    eventSubscriptions.set(subscriptionId, {
      id: subscriptionId,
      projectId,
      unsubscribe: () => {
        unsubscribe();
        releaseLegacyFrameDemand?.();
      },
      ptyDataFilter,
    });

    const replayResult = replay
      ? scope.runtime.eventBuffer.drain(cursor, limit)
      : {
          events: [],
          nextCursor: scope.runtime.eventBuffer.latestCursor(),
          hasMore: false,
          eventEpoch,
          gap: false,
          oldestCursor: null,
        };
    for (const event of replayResult.events) {
      if (shouldForward(event))
        emitRuntimeEvent(subscriptionId, projectId, event, replayResult.eventEpoch);
    }
    return {
      subscriptionId,
      nextCursor: replayResult.nextCursor,
      hasMore: replayResult.hasMore,
      eventEpoch: replayResult.eventEpoch,
      gap: replayResult.gap === true,
      oldestCursor: replayResult.oldestCursor ?? null,
    };
  };

  /**
   * Machine-scoped push stream for personal chats.
   *
   * `runtimeEvents.subscribe` requires a projectId, and personal chats have no
   * project by design — the scope stays out of ProjectRegistry so it can never
   * leak into project pickers. This is the same contract on the machine scope:
   * identical `runtime/event` notifications, identical epoch/gap semantics, and
   * `personalChats.streamEvents` stays untouched for clients that poll.
   */
  const subscribePersonalChatEvents = async (
    params: Record<string, unknown>,
  ): Promise<PersonalChatSubscribeEventsResult> => {
    const category = readEventCategory(params.category);
    if (params.category != null && !category) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "personalChats.subscribeEvents category is invalid.",
      );
    }
    // The wire params narrowed to the scope's actual contract, so an unknown
    // key on the request can never reach the subscription.
    const args: PersonalChatSubscribeEventsArgs = {
      ...(category ? { category } : {}),
      ...(typeof params.cursor === "number" ? { cursor: params.cursor } : {}),
      ...(typeof params.limit === "number" ? { limit: params.limit } : {}),
      ...(params.replay === false ? { replay: false } : {}),
    };
    if (typeof personalChatScope.subscribeEvents !== "function") {
      throw new JsonRpcError(
        JsonRpcErrorCode.methodNotFound,
        "This runtime does not support personal chat event push. Poll personalChats.streamEvents instead.",
      );
    }
    const subscriptionId = `personal-chat-events-${nextSubscriptionId++}`;
    // The listener carries its own epoch: an event can be published while
    // subscribeEvents is still awaiting, before the result is assigned here.
    const subscribed = await personalChatScope.subscribeEvents(
      args,
      (event, eventEpoch) => {
        emitRuntimeEvent(subscriptionId, null, event, eventEpoch);
      },
    );
    // The connection can close during that await. `handler.dispose` has then
    // already drained the subscription map, so registering now would leak a
    // listener that nothing will ever unsubscribe — it would keep emitting into
    // a dead notifier for the life of the process.
    if (disposed) {
      subscribed.unsubscribe();
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidRequest,
        "The connection closed before the personal chat subscription was ready.",
      );
    }
    eventSubscriptions.set(subscriptionId, {
      id: subscriptionId,
      projectId: null,
      unsubscribe: subscribed.unsubscribe,
    });
    for (const event of subscribed.replay.events) {
      emitRuntimeEvent(subscriptionId, null, event, subscribed.replay.eventEpoch);
    }
    return {
      subscriptionId,
      nextCursor: subscribed.replay.nextCursor,
      hasMore: subscribed.replay.hasMore,
      eventEpoch: subscribed.replay.eventEpoch,
      gap: subscribed.replay.gap === true,
      oldestCursor: subscribed.replay.oldestCursor ?? null,
    };
  };

  /** Which lanes' App Control frames this connection shows, for one project. */
  const setAppControlFrameDemand = async (params: Record<string, unknown>) => {
    const projectId = readProjectId(params);
    if (!projectId) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "appControl.setFrameDemand requires projectId.",
      );
    }
    // Recorded before the scope lookup, so a slower lookup for an older call
    // applies this newer demand rather than its own. A computer's own
    // settings show no App Control frames (`scopeFor`): nothing to record,
    // and nothing to look up.
    // Nor does the bots scope (a scout's screen is a seat stream, not App Control).
    if (projectId === MACHINE_SCOPE_PROJECT_ID || projectId === BOTS_SCOPE_PROJECT_ID) return { applied: false };
    frameDemand.declare(projectId, readAppControlFrameDemand(params));
    const scope = await scopeFor(projectId);
    if (disposed || !scope.appControl) return { applied: false };
    frameDemand.apply(projectId, scope.appControl);
    return { applied: true };
  };

  const unsubscribeRuntimeEvents = (params: Record<string, unknown>) => {
    const subscriptionId =
      typeof params.subscriptionId === "string"
        ? params.subscriptionId.trim()
        : "";
    if (!subscriptionId) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "runtimeEvents.unsubscribe requires subscriptionId.",
      );
    }
    const subscription = eventSubscriptions.get(subscriptionId);
    if (!subscription) return { removed: false };
    subscription.unsubscribe();
    eventSubscriptions.delete(subscriptionId);
    return { removed: true };
  };

  /**
   * Changes which terminals' output a subscription sends. The answer comes
   * after the change, so a client that reads a terminal's screen after it
   * misses none of the output that follows the screen.
   */
  const setRuntimeEventPtyDataFilter = (params: Record<string, unknown>) => {
    const subscriptionId =
      typeof params.subscriptionId === "string"
        ? params.subscriptionId.trim()
        : "";
    if (!subscriptionId) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "runtimeEvents.setPtyDataFilter requires subscriptionId.",
      );
    }
    const filter = eventSubscriptions.get(subscriptionId)?.ptyDataFilter;
    if (!filter) return { applied: false };
    filter.ids = readPtyDataIds(params.ptyDataIds);
    return { applied: true };
  };

  const resolveSyncService = async () => {
    const scope = await scopeRegistry.resolveActiveSyncHost();
    return scope?.runtime.syncService ?? null;
  };

  // The project a sync call names: its projectId, or the registered project at
  // its projectRoot.
  const requestedSyncProjectId = (params: Record<string, unknown>): ProjectId | null =>
    readProjectId(params)
    ?? (typeof params.projectRoot === "string"
      ? projectRegistry.findByRootPath(path.resolve(params.projectRoot.trim()))?.projectId ?? null
      : null);

  /**
   * A project scope that has finished opening and can answer a sync read, or
   * null. Never boots a project, never runs host activation and never waits
   * on a scope that is still opening: a read that activated a host turned a
   * status check into "Another ADE brain is already hosting mobile sync"
   * whenever a second brain held the port. With no ready scope, the caller
   * answers with the machine's state.
   */
  const resolveReadySyncServiceForRead = () =>
    scopeRegistry.resolveReadySyncScope?.()?.runtime.syncService ?? null;

  // Status is a recovery control: if a project scope is already alive, use it
  // without re-entering host activation (which may be timed out or backed off).
  // With nothing booted the caller answers with the machine-level status.
  /**
   * A viewer scope does not speak for the machine while the brain hosts
   * machine-level sync beside it (a project that follows another machine):
   * its status hides this machine's pairing code and its PIN is the other
   * machine's. Null then, so the caller answers with the machine controls.
   */
  const machineWideSyncService = <T extends { getHostService?: () => unknown } | null>(service: T): T | null =>
    service && options.holdsProjectlessSyncHostLease?.() && !service.getHostService?.() ? null : service;

  const resolveRecoverySyncService = async (params: Record<string, unknown>) => {
    const requestedProjectId = requestedSyncProjectId(params);
    const targetProjectId = requestedProjectId
      ?? scopeRegistry.getActiveSyncHostProjectId?.()
      ?? scopeRegistry.getMostRecentFailingSyncHostProjectId?.();
    // A known target answers only from its own ready scope. A missing target
    // scope must never redirect a destructive action.
    const targetService = targetProjectId
      ? scopeRegistry.getIfReady?.(targetProjectId)?.runtime.syncService ?? null
      : resolveReadySyncServiceForRead();
    // Status describes the machine, so it follows the same rule as the PIN and
    // devices below, whether or not the caller named a project (the desktop
    // always does): otherwise one panel mixes a viewer's role with this
    // machine's pairing code.
    const syncService = machineWideSyncService(targetService);
    if (syncService) await applyPendingLanePresence();
    return syncService;
  };

  // Disconnect rewrites the saved connection and clears the device records, so
  // it acts only on the project a caller names, and only on a scope that is
  // already ready. It never falls back to the active or most recently failing
  // project (that is how a project nobody named got disconnected), and it never
  // boots a project to find one.
  const resolveDisconnectSyncService = (params: Record<string, unknown>) => {
    const projectId = requestedSyncProjectId(params);
    if (!projectId) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        "sync.disconnectFromBrain needs a projectId, or the projectRoot of a registered project. Only the project it names is disconnected.",
      );
    }
    const syncService = scopeRegistry.getIfReady?.(projectId)?.runtime.syncService ?? null;
    if (!syncService) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidRequest,
        "This project isn't loaded yet. Open it and try again.",
      );
    }
    return syncService;
  };

  const syncServiceUnavailable = (): JsonRpcError =>
    new JsonRpcError(
      JsonRpcErrorCode.invalidRequest,
      "Sync service is not available. Register a project first.",
    );

  /**
   * The Lanes page's open lanes: the newest list, kept for the sync host. It
   * is a hint for paired phones, so it never starts a sync host by itself
   * (that start timed out at 10 s and failed the write, ADE-DESKTOP-7). Only
   * the known host's own ready scope gets it: another scope has no host
   * service, and a list stored there never reaches the real host. While no
   * host is known, or its scope is not ready, the list waits. It goes out on
   * each scope-ready or host-switch notice and on any sync call that finds a
   * running sync service, whenever that host has not taken this list yet.
   */
  let lanePresence: { laneIds: string[]; generation: number } | null = null;
  let lanePresenceGeneration = 0;
  /** The newest list the host's sync service took, and which service took it. */
  let lanePresenceSent: { syncService: object; generation: number } | null = null;

  /** The known sync host's ready scope's sync service, or null to keep the list waiting. */
  const resolveLanePresenceSyncService = () => {
    const activeHostProjectId = scopeRegistry.getActiveSyncHostProjectId?.() ?? null;
    if (!activeHostProjectId) return null;
    return scopeRegistry.getIfReady?.(activeHostProjectId)?.runtime.syncService ?? null;
  };

  /**
   * Sends the newest open lanes to the sync host when it has not taken them.
   * A newer list always wins: a failed or late send of an older list never
   * replaces it, because each send reads the newest list. Never throws
   * unless `throwOnError` (the write that set the list); the list stays for
   * the next chance either way.
   */
  const applyPendingLanePresence = async (options: { throwOnError?: boolean } = {}): Promise<void> => {
    const list = lanePresence;
    if (!list) return;
    const syncService = resolveLanePresenceSyncService();
    if (!syncService) return;
    const sent = lanePresenceSent;
    if (sent?.syncService === syncService && sent.generation >= list.generation) return;
    try {
      await syncService.setActiveLanePresence(list.laneIds);
      const latest = lanePresenceSent;
      if (latest?.syncService !== syncService || latest.generation < list.generation) {
        lanePresenceSent = { syncService, generation: list.generation };
      }
    } catch (error) {
      if (options.throwOnError) throw error;
      console.warn(
        "[sync] could not send the open lanes to the sync host",
        error instanceof Error ? error.message : String(error),
      );
    }
  };
  const removeSyncScopeReadyListener =
    typeof (scopeRegistry as Partial<ProjectScopeRegistry>).onSyncScopeReady === "function"
      ? scopeRegistry.onSyncScopeReady(() => {
          void applyPendingLanePresence().catch(() => {});
        })
      : null;

  const getSyncService = async () => {
    const syncService = await resolveSyncService();
    if (!syncService) throw syncServiceUnavailable();
    await applyPendingLanePresence();
    return syncService;
  };

  type ActiveSyncService = NonNullable<Awaited<ReturnType<typeof resolveSyncService>>>;

  /**
   * Run a `sync.*` method against the project-scoped sync service, falling back
   * to the machine-level pairing controls when no project scope owns sync.
   *
   * A machine that has never opened a project still hosts sync, so the methods
   * it can genuinely answer go through `machineFallback`. A handler built
   * without controls (tests, embedded runtimes) keeps failing loudly with the
   * old "register a project" error rather than silently pretending to host.
   */
  const withSyncService = async <TService, TFallback>(
    run: (syncService: ActiveSyncService) => TService | Promise<TService>,
    machineFallback: (controls: ProjectlessSyncControls) => TFallback | Promise<TFallback>,
  ): Promise<TFallback | TService> => {
    const syncService = machineWideSyncService(await resolveSyncService());
    if (syncService) {
      await applyPendingLanePresence();
      return await run(syncService);
    }
    const controls = options.projectlessSyncControls;
    if (controls) return await machineFallback(controls);
    throw syncServiceUnavailable();
  };

  /**
   * `withSyncService` for a read, which never activates a sync host. The scope
   * that hosts sync, or most recently tried to (a held failure, else the last
   * requested switch, which outlives the backoff), answers as it is when it is
   * ready; then any project scope already booted; then the machine-level
   * controls. Re-entering host activation for a read answered the Phone tab
   * with "Another ADE brain is already hosting mobile sync" whenever
   * activation was blocked, backed off, or a second brain held the port.
   */
  const readSyncService = async <TService, TFallback>(
    run: (syncService: ActiveSyncService) => TService | Promise<TService>,
    machineFallback: (controls: ProjectlessSyncControls) => TFallback | Promise<TFallback>,
    /** A per-project setting (the runtime name): read from the scope even when it is a viewer. */
    projectScoped = false,
  ): Promise<TFallback | TService> => {
    const hostProjectId = scopeRegistry.getActiveSyncHostProjectId?.()
      ?? scopeRegistry.getMostRecentFailingSyncHostProjectId?.()
      ?? scopeRegistry.getRequestedSyncHostProjectId?.();
    const readySyncService = hostProjectId
      ? scopeRegistry.getIfReady?.(hostProjectId)?.runtime.syncService ?? null
      : null;
    const scopeSyncService = readySyncService ?? resolveReadySyncServiceForRead();
    const runningSyncService = projectScoped ? scopeSyncService : machineWideSyncService(scopeSyncService);
    if (runningSyncService) {
      await applyPendingLanePresence();
      return await run(runningSyncService);
    }
    const controls = options.projectlessSyncControls;
    if (controls) return await machineFallback(controls);
    throw syncServiceUnavailable();
  };

  const getAccountDirectoryHealth = (): SyncAccountDirectoryHealth => {
    try {
      return options.getAccountDirectoryHealth?.() ?? createSyncAccountDirectoryHealth(
        "sync_not_started",
        "Account-directory publishing is not enabled in this brain.",
      );
    } catch {
      return createSyncAccountDirectoryHealth(
        "transport_error",
        "Account-directory publisher health is unavailable.",
      );
    }
  };

  // A brain with no project scope can still be hosting phone sync — it holds
  // the machine-wide lease and the shared listener is bound on a real port. The
  // brain that owns those facts injects `getProjectlessSyncSnapshot`; a handler
  // built without it (tests, embedded runtimes) has no listener to describe and
  // falls back to the honest all-down shape.
  const getMachineOnlySyncStatus = (): SyncRoleSnapshot =>
    options.getProjectlessSyncSnapshot?.()
    ?? buildDegradedProjectlessSyncSnapshot({
      secretsDir: resolveMachineAdeLayout().secretsDir,
      accountDirectory: getAccountDirectoryHealth(),
    });

  /**
   * The machine snapshot right after a PIN was written, with that PIN in it.
   *
   * The snapshot builder reads the PIN back through its own store handle, which
   * can be a different instance than the one the call just wrote — and a store
   * only shows a plaintext code it set itself. The caller would then set a PIN
   * and be handed a snapshot saying there isn't one. The PIN is only reported
   * while the machine is hosting, the same gate the builder applies to every
   * other pairing field.
   */
  const machineSyncStatusWithPin = (pin: string): SyncRoleSnapshot => {
    const snapshot = getMachineOnlySyncStatus();
    if (!snapshot.pairingConnectInfo) return snapshot;
    return { ...snapshot, pairingPin: pin, pairingPinConfigured: true };
  };

  const trimmedEnvOrNull = (key: string): string | null => {
    const value = process.env[key];
    return typeof value === "string" && value.trim() ? value.trim() : null;
  };

  // The entrypoint cannot change during the process lifetime, so hash it once
  // and reuse the result. Kept per-handler (not module-scoped) so tests that
  // mutate `process.argv[1]` between handlers each recompute a fresh hash.
  // `undefined` means "not computed yet"; `null` is a cached failure
  // (missing/unreadable entrypoint) that must not retry on every call.
  let cachedRuntimeBuildHash: string | null | undefined;

  const computeRuntimeBuildHash = (): string | null => {
    if (cachedRuntimeBuildHash !== undefined) return cachedRuntimeBuildHash;
    const entrypoint = process.argv[1];
    if (typeof entrypoint !== "string" || !entrypoint.trim()) {
      cachedRuntimeBuildHash = null;
      return null;
    }
    try {
      const resolved = path.resolve(entrypoint);
      const stat = fs.statSync(resolved);
      if (!stat.isFile()) {
        cachedRuntimeBuildHash = null;
        return null;
      }
      cachedRuntimeBuildHash = hashRuntimeBuild(resolved);
      return cachedRuntimeBuildHash;
    } catch {
      cachedRuntimeBuildHash = null;
      return null;
    }
  };

  const resolveRuntimeEnvInfo = () => {
    const projectRoot = trimmedEnvOrNull("ADE_PROJECT_ROOT");
    const packageChannel = trimmedEnvOrNull("ADE_PACKAGE_CHANNEL");
    const desktopAppVersion = readInstalledDesktopAppVersion();
    return {
      buildHash: trimmedEnvOrNull("ADE_RUNTIME_BUILD_HASH") ?? computeRuntimeBuildHash(),
      defaultRole: normalizeAdeRuntimeRole(process.env.ADE_DEFAULT_ROLE),
      packageChannel,
      projectRoot: projectRoot ? path.resolve(projectRoot) : null,
      // What this brain runs (its SEA `ade`, or the cli.cjs it was started
      // with), so an `ade` from another install can tell this brain is not its
      // own and leave it alone (lib/brainVersionSkew.ts).
      cliEntryPath: resolveCurrentCliEntry(),
      // The installed desktop app's version, beside this brain's own: after
      // `ade brain update` they differ, and another device must not read the
      // brain's version as the app's. Null on a machine with no app.
      desktopAppVersion,
      // What kept the last update from installing, for the Machines card on
      // other computers; null when nothing did, or that version is in since.
      lastUpdateBlock: readMachineUpdateBlock(() => desktopAppVersion),
      ...readDesktopUpdateInstallMode(),
    };
  };

  const resolveRuntimeStatus = () => {
    try {
      const status = options.getRuntimeStatus?.();
      return {
        syncPort: status?.syncPort ?? null,
        publishHealth: status?.publishHealth
          ? {
              ...status.publishHealth,
              lastLegDurations: { ...status.publishHealth.lastLegDurations },
            }
          : null,
        lastWedge: status?.lastWedge ? { ...status.lastWedge } : null,
        lastUnplannedRestart: status?.lastUnplannedRestart
          ? {
              ts: status.lastUnplannedRestart.ts,
              chats: status.lastUnplannedRestart.chats,
              cliSessions: status.lastUnplannedRestart.cliSessions,
            }
          : null,
      };
    } catch {
      return {
        syncPort: null,
        publishHealth: null,
        lastWedge: null,
        lastUnplannedRestart: null,
      };
    }
  };

  /**
   * A call for `MACHINE_SCOPE_PROJECT_ID`: a computer's own settings, never a
   * project. Only the actions `machineScopeActionAllowed` lists (and
   * `stream_events`) answer here.
   */
  const routeMachineScopeCall = async (request: JsonRpcRequest, params: Record<string, unknown>): Promise<unknown> => {
    const method = typeof request.method === "string" ? request.method : "";
    // Another machine's agents act through a project they were given, not
    // this computer's settings.
    if (isAgentRemoteClientName(callerClientName())) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, "This computer's settings are not open to another machine's agents.");
    }
    if (method !== "ade/actions/call" || (params.name !== "run_ade_action" && params.name !== "stream_events")) {
      throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `${method} needs a project; this computer's settings do not answer it.`);
    }
    const envelope = params.name === "run_ade_action" ? safeParams(params.arguments) : null;
    if (envelope) {
      const domain = typeof envelope.domain === "string" ? envelope.domain : "";
      const action = typeof envelope.action === "string" ? envelope.action : "";
      if (!machineScopeActionAllowed(domain, action)) {
        throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, machineScopeRefusalMessage(domain, action));
      }
    }
    const entry = await getProjectHandler(MACHINE_SCOPE_PROJECT_ID);
    const result = await entry.handler({ ...request, params: omitProjectId(omitRemoteCaller(params)) });
    if (envelope && params[CONDITIONAL_ACTION_PARAM] === true) {
      return conditionalActionResult(result, params[CONDITIONAL_ACTION_IF_NONE_MATCH_PARAM]);
    }
    return result;
  };

  /**
   * A call a scout's own chat makes (`params.projectId` is
   * `BOTS_SCOPE_PROJECT_ID`): it runs in the bots scope's runtime under the
   * same request handler and policy as any project call. Only a chat that
   * lives in that runtime (a scout's chat, its child chats, the shells they
   * start) reaches it; anyone else, another machine's agents included, is
   * refused. It never boots the scope: a computer that hosts no scout says so.
   * Lane, Git, PR and test commands are refused with the scout's way instead.
   */
  /** Who is calling `bots.call` (and its push), for the shared policy (`botsCallRefusal`). */
  const botsCallCaller = () => {
    const clientName = callerClientName();
    const remoteBrain = isAgentRemoteClientName(clientName) || isRemoteBrainCallerClientName(clientName);
    return {
      role: callerRole(),
      userClient: !callerIdentityIsAgent(callerIdentity()) && isDesktopClientName(clientName) && !remoteBrain,
      remoteBrain,
    };
  };

  /**
   * The person at this computer, for what a terminal may do as the person (an
   * adopt, a scout's screen stop): the desktop, or a terminal with no chat,
   * run or connected app behind it, at the trusted role. `botsCallCaller`
   * keeps `userClient` for the desktop, so a terminal still never deletes.
   */
  const botsPersonCaller = (): BotsCallCaller => {
    const caller = botsCallCaller();
    if (caller.userClient || caller.remoteBrain) return caller;
    const identity = callerIdentity();
    const connectedApp = typeof identity?.remoteMcpConnectionId === "string" && identity.remoteMcpConnectionId.trim().length > 0;
    const terminal = !options.peerDeviceId && !connectedApp && !callerIdentityIsAgent(identity);
    return { ...caller, userClient: terminal };
  };

  /** A `BotCallError` as the JSON-RPC error its kind means; anything else as it is. */
  const botCallRpcError = (error: unknown): unknown => {
    if (!(error instanceof BotCallError)) return error;
    const code = error.kind === "params"
      ? JsonRpcErrorCode.invalidParams
      : error.kind === "policy" || error.kind === "role"
        ? JsonRpcErrorCode.policyDenied
        : JsonRpcErrorCode.toolFailed;
    return new JsonRpcError(code, error.message, { code: error.code });
  };

  /**
   * Who is asking the bots scope: refuses another machine's agents and
   * brains, and a computer that hosts no scout (never boots it). `person` is
   * the person's own client: no chat and the trusted role, on this computer
   * or over one of their computers' paired links (the desktop watching a
   * scout's screen from anywhere); it may only watch and stop a screen.
   */
  const botsScopeCaller = async (): Promise<{ runtime: AdeRuntime; callerChat: string | null; scoutChat: boolean; person: boolean }> => {
    const clientName = callerClientName();
    if (isAgentRemoteClientName(clientName) || isRemoteBrainCallerClientName(clientName)) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, `${BRAND.BOTS_NAME} on this computer are not open to another machine's agents.`);
    }
    const runtime = options.botsScopeRuntime ? await options.botsScopeRuntime.bootedRuntime().catch(() => null) : null;
    if (!runtime) {
      throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, `No ${BRAND.BOT_NOUN} lives on this computer.`);
    }
    const callerChat = callerChatSessionId();
    const scoutChat = Boolean(callerChat && runtime.sessionService.get(callerChat));
    const person = !callerChat && !callerIdentityIsAgent(callerIdentity()) && callerHasRoleAtLeast(callerRole(), "cto");
    return { runtime, callerChat, scoutChat, person };
  };

  const routeBotsScopeCall = async (request: JsonRpcRequest, params: Record<string, unknown>): Promise<unknown> => {
    const method = typeof request.method === "string" ? request.method : "";
    const { runtime, callerChat, scoutChat, person } = await botsScopeCaller();
    if (!scoutChat && !person) {
      throw new JsonRpcError(
        JsonRpcErrorCode.policyDenied,
        `Only a ${BRAND.BOT_NOUN}'s own chat can run commands in the ${BRAND.BOTS_NAME} scope. Reach a ${BRAND.BOT_NOUN} with \`daex scouts\` instead.`,
        { kind: "session_scope_denied", method, callerSessionId: callerChat ?? null },
      );
    }
    if (!scoutChat) {
      // The person's client: a scout's screen to watch or stop, and nothing else here.
      const envelope = method === "ade/actions/call" && params.name === "run_ade_action" ? safeParams(params.arguments) : null;
      const refusal = botsScopePersonScreenRefusal(envelope, (botId) => options.botsScopeRuntime?.hostsScout(botId) === true);
      if (refusal) {
        throw new JsonRpcError(JsonRpcErrorCode.policyDenied, refusal, { kind: "session_scope_denied", method, callerSessionId: null });
      }
    }
    const refusal = botsScopeProjectCommandRefusal(method, params);
    if (refusal) {
      throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, refusal, { kind: "bots_scope_no_project", method });
    }
    if (botsScopeHandler?.runtime !== runtime) {
      const previous = botsScopeHandler;
      const entry = (async (): Promise<HandlerEntry> => {
        const scoped = createAdeRpcRequestHandler({ runtime, serverVersion: options.serverVersion });
        if (initializedParams) {
          await scoped({ jsonrpc: "2.0", id: "initialize-bots-scope", method: "ade/initialize", params: initializedParams });
        }
        return { handler: scoped };
      })();
      botsScopeHandler = { runtime, entry };
      entry.catch(() => {
        if (botsScopeHandler?.entry === entry) botsScopeHandler = null;
      });
      void previous?.entry.then((old) => old.handler.dispose?.()).catch(() => {});
    }
    const { handler: scoped } = await botsScopeHandler.entry;
    return await scoped({ ...request, params: omitProjectId(omitRemoteCaller(params)) });
  };

  const handler = (async (request: JsonRpcRequest): Promise<unknown | null> => {
    const method = typeof request.method === "string" ? request.method : "";
    const params = safeParams(request.params);

    if (method === "ade/initialize") {
      initializedParams = params;
      if (!countedAsDesktop && !disposed && isDesktopClientName(callerClientName())) {
        countedAsDesktop = true;
        noteUserClientOpened("desktop");
      }
      return {
        protocolVersion:
          typeof params.protocolVersion === "string"
            ? params.protocolVersion
            : "2025-06-18",
        runtimeInfo: {
          name: "ade-rpc",
          version: options.serverVersion,
          ...resolveRuntimeEnvInfo(),
          ...resolveRuntimeStatus(),
          minCompatibleProtocol: RUNTIME_COMPAT_LEVEL,
          protocolVersion: RUNTIME_COMPAT_LEVEL,
          multiProject: true,
          pid: process.pid,
          uptimeMs: Math.max(0, Math.round(process.uptime() * 1_000)),
          // Wall-clock age; `uptimeMs` stops while the computer sleeps (`hostUpdateFacts.ts`).
          startedAgoMs: brainStartedAgoMs(),
        },
        capabilities: {
          actions: {
            listChanged: true,
          },
          projects: true,
          // Calls from another machine's agents are attributed per request
          // (`REMOTE_CALLER_PARAM`). A caller must not send them to a runtime
          // that would silently ignore the claim.
          agentRemoteCallers: true,
          // `machines.deliverWake` reads `wake.notice` ("the child waits on
          // the user") as a notice, not as a finished turn. A sender skips
          // notices to a runtime without this.
          externalWakeNotices: true,
          // A call naming `EXPECTED_REPOSITORY_PARAM` runs only in a checkout
          // this machine proves is that repository (a rename).
          expectedRepositoryCheck: true,
          // `chat.sendMessage` drops a repeat of a `clientSendId` it has seen.
          // A client retries a send of unknown outcome only against this.
          clientSendDedupe: true,
          // `chat.createThreadComment` drops a repeat of a `clientId` it has seen.
          threadCommentClientDedupe: true,
          // `chat.typeIntoCli` takes `when: "now"` (older desktops' terminal
          // local line) and answers a repeat of a `clientMessageId` once, in both modes.
          agentCliTypeNow: true,
          // `runtimeEvents.subscribe` and `stream_events` take `ptyDataIds`
          // (send only these terminals' output), and
          // `runtimeEvents.setPtyDataFilter` changes the list of a subscription.
          ptyDataFilter: true,
          // `ade/actions/call` takes `backgroundJob: { id, waitMs }`: a long
          // action runs once per id, and a call sent again joins it.
          backgroundActionJobs: true,
          // `chat.saveTempAttachmentPart` takes a paste in parts, each safe to
          // send again. A client without it sends one `saveTempAttachment`.
          chatAttachmentParts: true,
          // `chat.createSessionAndSend` makes a new chat and sends its first
          // message in one call. A client without it makes two calls.
          chatCreateAndSend: true,
          // The chat launch kinds this brain runs. An ADE Cloud hand-off of a
          // CLI or lane launch is refused by a brain that doesn't list it.
          chatLaunchKinds: [...CHAT_LAUNCH_KINDS],
          machineProjects: {
            browseDirectories: true,
            getDetail: true,
            getWorkSummary: true,
            inspectPath: true,
            getDefaultParentDir: true,
            handoffStoragePreflight: true,
            create: true,
            clone: true,
            listMyGitHubRepos: true,
            setIcon: true,
            // `projects.inspectRemoval` + `projects.removeCopy`.
            removeCopy: true,
            // `projects.copySize`: Settings › Projects sizes, with the project closed.
            copySize: true,
            // `projects.accountList`, and `accountProjectId` / `githubRepoId` on `projects.list` rows.
            accountList: true,
            // `projects.setMainCheckout` ("Use for new lanes").
            setMainCheckout: true,
          },
          ...sdkCapabilities(),
          account: true,
          // `MACHINE_SCOPE_PROJECT_ID` names this computer's own settings
          // (Providers) with no project: `ade/actions/call` for the actions
          // `machineScopeActionAllowed` lists, and `runtimeEvents.subscribe`.
          machineScope: true,
          // The domains it answers there: a desktop shows the ones an older
          // brain lacks (Keep awake, Android, Passwords) as "update ADE".
          machineScopeDomains: [...MACHINE_SCOPE_DOMAINS],
        },
      };
    }

    if (method === "ade/initialized") {
      return null;
    }

    if (!initializedParams) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidRequest,
        "Server must be initialized first.",
      );
    }

    if (method === "ping") {
      // A freeze here is not the network: the reply says so (`hostFrozenMs`).
      return brainPingReply(new Date().toISOString());
    }

    // Another machine's agents reach projects, `projects.list` and personal
    // chats here, and nothing machine-wide: no sync, account, update or
    // registry writes, whatever the calling brain sends.
    if (
      isAgentRemoteClientName(callerClientName())
      && RUNTIME_METHODS.has(method)
      && !AGENT_REMOTE_MACHINE_METHODS.has(method)
    ) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidRequest,
        `${method} isn't available to agents on another machine.`,
      );
    }

    if (method === "runtime/info" || method === "machineInfo.get") {
      const layout = resolveMachineAdeLayout();
      const envInfo = resolveRuntimeEnvInfo();
      return {
        version: options.serverVersion,
        runtimeKind: "headless",
        ...envInfo,
        pid: process.pid,
        runtimeInfo: {
          name: "ade-rpc",
          version: options.serverVersion,
          ...envInfo,
          ...resolveRuntimeStatus(),
          minCompatibleProtocol: RUNTIME_COMPAT_LEVEL,
          protocolVersion: RUNTIME_COMPAT_LEVEL,
          multiProject: true,
          pid: process.pid,
          uptimeMs: Math.max(0, Math.round(process.uptime() * 1_000)),
          // Wall-clock age; `uptimeMs` stops while the computer sleeps (`hostUpdateFacts.ts`).
          startedAgoMs: brainStartedAgoMs(),
        },
        adeDir: layout.adeDir,
        socketPath: layout.socketPath,
        projectCount: projectRegistry.list().length,
        capabilities: sdkCapabilities(),
      };
    }

    if (method === "account.call") {
      const action = typeof params.action === "string" ? params.action.trim() : "";
      if (!action) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "account.call requires action.",
        );
      }
      // Gate credential-bearing account actions (tokens plus interactive login
      // start/poll/cancel/sign-out and machine directory access) to cto-role callers,
      // mirroring the run_ade_action gate in
      // adeRpcServer. The caller's requested role (from ade/initialize identity)
      // is clamped to the brain's ADE_DEFAULT_ROLE ceiling, so a subagent that
      // honestly asserts a non-cto role cannot reach these actions. `status`
      // stays open to any role, with identity fields removed below for non-CTO
      // callers.
      const role = callerRole();
      // An agent in a chat may not remove a computer, but it may ask: the
      // person answers a user-only card in that chat, and the brain removes
      // the computer while it accepts their answer, with the same directory
      // call as below. The agent's role is never raised; a person's terminal
      // carries no chat and takes the path below.
      const removalChatSessionId = action === "deleteMachine" ? callerChatSessionId() : null;
      if (removalChatSessionId) {
        const removalArgs = isRecord(params.args) ? params.args : {};
        const located = await options.crossScopeChats?.locateChat(removalChatSessionId, { boot: false }).catch(() => null) ?? null;
        const chatService = located?.runtime.agentChatService ?? null;
        if (!chatService) {
          throw new JsonRpcError(
            JsonRpcErrorCode.policyDenied,
            "account.deleteMachine is not available to agents, and this DAEX does not hold your chat to ask the person in. Ask the person to remove the computer on the Account page.",
          );
        }
        reconcileAccountOwnership(currentAccountOwnerUserId());
        const removalDirectory = accountMachineDirectory();
        // How the card ended, like the brain's other agent cards. A second chat
        // that was told another card is open asked nothing, so it is not counted.
        const captureRemovalCard = (outcome: "completed" | "cancelled" | "failed") =>
          captureAgentCardAnalytics({ analytics: located?.runtime.productAnalyticsService, surface: "api", card: "machine_removal", outcome });
        try {
          const result = await requestMachineRemovalFromUser({
            requestChatInput: (input) => chatService.requestChatInput(input),
            listMachines: () => removalDirectory.listMachines(),
            deleteMachine: (machineKey) => removalDirectory.deleteMachine(machineKey),
            localMachineKey: localAccountMachineKey,
          }, {
            chatSessionId: removalChatSessionId,
            machine: typeof removalArgs.machine === "string" ? removalArgs.machine : "",
            ...(typeof removalArgs.timeoutMs === "number" ? { timeoutMs: removalArgs.timeoutMs } : {}),
          });
          if (result.status !== "pending_approval") {
            captureRemovalCard(result.status === "removed" ? "completed" : result.status === "kept" ? "cancelled" : "failed");
          }
          return { domain: "account", action, result, statusHints: {} };
        } catch (error) {
          captureRemovalCard("failed");
          throw new JsonRpcError(
            JsonRpcErrorCode.invalidRequest,
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      const ctoOnlyAccountAction = isCtoOnlyAdeAction("account", action)
        || action === "renameMachine"
        // Re-pairing this machine into the account is a machine-operator act,
        // not something a subagent may perform on the owner's behalf.
        || action === "repairMachinePairing"
        || action === "startSyncHost"
        // Routes name this computer's tailnet address; the relay switch
        // changes who can reach it. Both are the owner's, not a subagent's.
        || action === "getConnectionRoutes"
        || action === "setRelayEnabled";
      if (ctoOnlyAccountAction && !callerHasRoleAtLeast(role, "cto")) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          `account.${action} requires the cto role.`,
        );
      }
      // Account auth commands connect with autoRegisterProject:false, so the
      // invoking project may not be in projects.json. Register its root only as
      // an account-config source (WITHOUT projects.add) so login and durable-token
      // creation can resolve that project's CLERK_* secrets after a brain restart.
      if (action === "startLogin" || action === "startDeviceLogin" || action === "createToken") {
        const accountArgs = isRecord(params.args) ? params.args : {};
        const accountProjectRoot =
          typeof accountArgs.projectRoot === "string" ? accountArgs.projectRoot.trim() : "";
        if (accountProjectRoot) {
          // Prioritize the invoking project's root so its CLERK_* secrets win
          // over any project registered earlier in a multi-project brain.
          registerAccountConfigRoot(accountProjectRoot, undefined, {
            prioritize: true,
          });
        }
      }
      registerAccountProjects();
      if (action === "showMachine") {
        // Read-only and open to every role on purpose: `ade machines show` is
        // how a chat agent reads a machine the user @-mentioned. It returns
        // presence plus the machine's recent Activity, never credentials or
        // routes, and it changes nothing (no trust reconciliation either —
        // that is `listMachines`' housekeeping, and stays CTO-only).
        const actionArgs = isRecord(params.args) ? params.args : {};
        const selector = typeof actionArgs.machine === "string" ? actionArgs.machine.trim() : "";
        if (!selector) {
          throw new JsonRpcError(
            JsonRpcErrorCode.invalidParams,
            "account.showMachine requires a machine name, machine key, or device id.",
          );
        }
        const machineDirectory = accountMachineDirectory();
        const listed = await machineDirectory.listMachines();
        if (listed.state !== "ok") {
          return {
            domain: "account",
            action,
            result: { state: listed.state, message: listed.message, machine: null },
            statusHints: {},
          };
        }
        let machine: AdeAccountMachine;
        try {
          machine = findMachineByMentionId(listed.machines, selector)
            ?? selectAccountMachine(listed.machines, selector);
        } catch (error) {
          throw new JsonRpcError(
            JsonRpcErrorCode.invalidParams,
            error instanceof Error ? error.message : String(error),
          );
        }
        // Activity is the only cross-machine record of projects, lanes and
        // chats. Unreadable Activity degrades to "unknown", never to "idle".
        let activityItems: AttentionItem[] | null = null;
        try {
          const publisher = (await scopeRegistry.resolveActiveSyncHost())?.runtime.pushPublisherService;
          if (publisher) activityItems = (await publisher.getAttentionSnapshot(0)).items ?? [];
        } catch {
          activityItems = null;
        }
        const snapshot = buildAccountMachineSnapshot({ machine, activityItems, localMachineKey: localAccountMachineKey() });
        return {
          domain: "account",
          action,
          result: { state: "ok", message: null, machine: snapshot },
          statusHints: {},
        };
      }
      if (action === "getConnectionRoutes" || action === "setRelayEnabled") {
        const actionArgs = isRecord(params.args) ? params.args : {};
        let result: MachineConnectionRoutes;
        if (action === "getConnectionRoutes") {
          result = await readMachineConnectionRoutes({ refresh: actionArgs.refresh === true });
        } else {
          let enabled: boolean;
          try {
            enabled = readRelayEnabledArg(actionArgs.enabled);
          } catch (error) {
            throw new JsonRpcError(JsonRpcErrorCode.invalidParams, (error as Error).message);
          }
          result = await setMachineRelayEnabled(enabled);
        }
        return { domain: "account", action, result, statusHints: {} };
      }
      if (action === "startSyncHost") {
        if (!options.startSyncHost) {
          throw new JsonRpcError(
            JsonRpcErrorCode.invalidRequest,
            "This DAEX brain cannot host sync.",
          );
        }
        const result = await options.startSyncHost();
        return { domain: "account", action, result, statusHints: {} };
      }
      if (action === "repairMachinePairing") {
        if (!options.repairMachinePairing) {
          throw new JsonRpcError(
            JsonRpcErrorCode.invalidRequest,
            "Sync hasn't started on this computer, so it can't reconnect to your account yet. Start sync first.",
          );
        }
        const result = await options.repairMachinePairing();
        return { domain: "account", action, result, statusHints: {} };
      }
      if (
        action === "listMachines"
        || action === "pairMachine"
        || action === "renameMachine"
        || action === "deleteMachine"
        || action === "forgetMachine"
        || action === "unforgetMachine"
      ) {
        reconcileAccountOwnership(currentAccountOwnerUserId());
        const machineDirectory = accountMachineDirectory();
        const actionArgs = isRecord(params.args) ? params.args : {};
        if (action === "listMachines") {
          const result = await machineDirectory.listMachines();
          if (result.state === "auth_expired") reconcileAccountOwnership(null);
          return { domain: "account", action, result, statusHints: {} };
        }
        if (action === "renameMachine") {
          if (
            actionArgs.customName !== null
            && typeof actionArgs.customName !== "string"
          ) {
            throw new JsonRpcError(
              JsonRpcErrorCode.invalidParams,
              "account.renameMachine requires customName to be a string or null.",
            );
          }
          const result = await machineDirectory.renameMachine(
            typeof actionArgs.machine === "string" ? actionArgs.machine : "",
            actionArgs.customName,
          );
          return { domain: "account", action, result, statusHints: {} };
        }
        if (action === "forgetMachine" || action === "unforgetMachine") {
          // "Forget" hides a computer from the account's list on every device
          // (it stays signed in); "Show again" lists it again. People only for
          // Forget, like Remove: an agent asks the person instead.
          if (action === "forgetMachine" && callerIdentityIsAgent(callerIdentity())) {
            throw new JsonRpcError(
              JsonRpcErrorCode.policyDenied,
              "account.forgetMachine is not available to agents. Ask the user to forget the machine in Settings or with `daex machines forget` in their own terminal.",
            );
          }
          const machineKey = typeof actionArgs.machine === "string" ? actionArgs.machine : "";
          const result = action === "forgetMachine"
            ? await machineDirectory.forgetMachine(machineKey)
            : await machineDirectory.unforgetMachine(machineKey);
          return { domain: "account", action, result, statusHints: {} };
        }
        if (action === "deleteMachine") {
          // Removal is terminal: the directory revokes the machine and purges
          // the Activity it published, and only a fresh interactive sign-in on
          // that machine (`ade machines reconnect`) can undo it. The service
          // throws rather than reporting a clean removal when the roster row
          // went but its Activity did not, and that error is the user-facing
          // sentence — let it propagate unwrapped.
          //
          // People only. An agent could supply the confirmation token itself,
          // so the token alone never puts a person in the loop; the Account
          // page and `ade machines remove` in a terminal do.
          // The identity is the caller's own claim, so an agent that strips its
          // environment still passes; this stops the ordinary agent path, and
          // a human-approval step would be the next layer.
          if (callerIdentityIsAgent(callerIdentity())) {
            throw new JsonRpcError(
              JsonRpcErrorCode.policyDenied,
              "account.deleteMachine is not available to agents. Ask the user to remove the machine on the Account page or with `daex machines remove` in their own terminal.",
            );
          }
          // The explicit token is the same one `ade machines remove --confirm
          // REMOVE` requires.
          if (actionArgs.confirmation !== ADE_ACCOUNT_DELETE_MACHINE_CONFIRMATION) {
            throw new JsonRpcError(
              JsonRpcErrorCode.invalidParams,
              `account.deleteMachine requires confirmation: "${ADE_ACCOUNT_DELETE_MACHINE_CONFIRMATION}". The removed machine can only rejoin when someone confirms it on that computer.`,
            );
          }
          const selector = typeof actionArgs.machine === "string" ? actionArgs.machine : "";
          const trimmedSelector = selector.trim();
          const localCandidates = findHandAddedLocalTargets(selector);
          if (localCandidates.length > 0) {
            const exactLocalIdMatch = localCandidates.length === 1 && localCandidates[0]!.id === trimmedSelector;
            let matchedAccountMachines: Array<{ machineKey: string; name: string }> = [];
            if (!exactLocalIdMatch && accountAuthService.getStatus().signedIn) {
              const listed = await machineDirectory.listMachines().catch(() => null);
              if (!listed || listed.state !== "ok") {
                throw new JsonRpcError(
                  JsonRpcErrorCode.internalError,
                  `Couldn't check your DAEX account computers before removing "${trimmedSelector}". Try again when online, or pass the saved server id (${localCandidates.map((entry) => entry.id).join(", ")}).`,
                );
              }
              const lower = trimmedSelector.toLowerCase();
              matchedAccountMachines = listed.machines
                .filter((entry) =>
                  entry.machineKey.trim().toLowerCase() === lower
                  || entry.deviceId?.trim() === trimmedSelector
                  || entry.name?.trim().toLowerCase() === lower
                  || entry.customName?.trim().toLowerCase() === lower,
                )
                .map((entry) => ({
                  machineKey: entry.machineKey,
                  name: entry.customName?.trim() || entry.name?.trim() || entry.machineKey,
                }));
            }
            if (matchedAccountMachines.length > 0) {
              const accountChoices = matchedAccountMachines.map((entry) => `${entry.name} (${entry.machineKey})`);
              const localChoices = localCandidates.map((entry) => `${entry.name} (${entry.id})`);
              throw new JsonRpcError(
                JsonRpcErrorCode.invalidParams,
                `"${selector.trim()}" matches both an account computer (${accountChoices.join(", ")}) and a saved server (${localChoices.join(", ")}). Pass the machine key or server id to remove the right one.`,
              );
            }
            if (localCandidates.length > 1) {
              throw new JsonRpcError(
                JsonRpcErrorCode.invalidParams,
                `Multiple saved servers match "${selector.trim()}": ${localCandidates.map((entry) => `${entry.name} (${entry.id})`).join(", ")}. Pass the server id to remove one.`,
              );
            }
            const removedLocal = removeHandAddedLocalTarget(localCandidates[0]!.id);
            if (removedLocal) {
              return {
                domain: "account",
                action,
                result: {
                  ok: true,
                  machineKey: removedLocal.id,
                  name: removedLocal.name,
                  localTargetRemoved: true,
                },
                statusHints: {},
              };
            }
          }
          const result = await machineDirectory.deleteMachine(selector);
          return { domain: "account", action, result, statusHints: {} };
        }
        const result = await machineDirectory.pairMachine(
          typeof actionArgs.machine === "string" ? actionArgs.machine : "",
        );
        return { domain: "account", action, result, statusHints: {} };
      }
      const accountActionArgs = isRecord(params.args) ? params.args : {};
      // People only, as `account.deleteMachine` is: the removal revokes this
      // machine and purges its Activity, which an agent may not do. An agent's
      // sign-out still signs out, as it always did, and leaves the row (signing
      // in again re-pairs it).
      const signOutRemovesMachine = action === "signOut" && !callerIdentityIsAgent(callerIdentity());
      // An `ADE_ACCOUNT_TOKEN` survives sign-out (sign-out clears only the
      // stored session), whether it is the session in use or one a device
      // sign-in was shadowing: either way the machine is still on the account
      // afterwards and must keep its row. A token set but unusable errs on the
      // side of keeping the row, as before this branch.
      const accountTokenSet = Boolean(process.env.ADE_ACCOUNT_TOKEN?.trim());
      const statusBeforeSignOut = signOutRemovesMachine && !accountTokenSet ? accountAuthService.getStatus() : null;
      if (statusBeforeSignOut?.signedIn && statusBeforeSignOut.source !== "env-token") {
        // Signing this computer out unlinks it from the account, so it leaves
        // the account's machine list too. Clearing the session alone left the
        // row in the directory, listed on every other device as an offline
        // machine with Connect and "Why offline?" for good, because nothing
        // signed out can ever publish again to update or remove it. It has to
        // happen first: after the sign-out there is no token to remove it with.
        // The same removal `ade machines remove` does; signing in again here
        // re-pairs it (`repairMachinePairing` below). Best effort: an
        // unreachable directory must not keep a person from signing out.
        try {
          const ownMachineKey = createSyncCloudRelayStore({
            filePath: path.join(resolveMachineAdeLayout().secretsDir, "sync-cloud-relay.json"),
          }).getMachineIdentity().machineKey.trim();
          if (ownMachineKey) {
            await accountMachineDirectory().deleteMachine(ownMachineKey, { timeoutMs: 5_000 });
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          machineProjectLogger.warn("account.sign_out_unlist_failed", { error: reason });
          // `machineProjectLogger` writes nowhere; the brain's log must say it.
          console.warn("[account] signing out could not remove this machine from the account's list", reason);
        }
      }
      const signIn = accountSignInAnalyticsForCaller();
      const signInSource = SIGN_IN_SOURCE_BY_ACTION[action] ?? null;
      let response: Awaited<ReturnType<typeof callAccountAction>>;
      try {
        response = await callAccountAction({
          service: accountAuthService,
          analytics: options.productAnalyticsService,
          action,
          actionArgs: accountActionArgs,
        });
      } catch (error) {
        if (signInSource && (action === "startLogin" || action === "startDeviceLogin")) {
          signIn?.startFailed(signInSource, error);
        }
        throw error;
      }
      if (signIn) {
        const result = isRecord(response.result) ? response.result : {};
        const sessionId = typeof accountActionArgs.sessionId === "string" ? accountActionArgs.sessionId : null;
        if (signInSource && (action === "startLogin" || action === "startDeviceLogin")) {
          signIn.started(signInSource, typeof result.sessionId === "string" ? result.sessionId : null);
        } else if (action === "pollLogin" || action === "pollDeviceLogin") {
          signIn.polled(sessionId, result.status, typeof result.message === "string" ? result.message : null);
        } else if (action === "cancelLogin") {
          signIn.cancelled(sessionId);
        }
      }
      const completedLogin = (
        action === "pollLogin" || action === "pollDeviceLogin"
      ) && isRecord(response.result) && response.result.status === "signed_in";
      if (action === "signOut" || completedLogin) {
        const status = completedLogin && isRecord(response.result)
          ? response.result.authStatus
          : response.result;
        reconcileAccountOwnership(accountOwnerUserIdFromStatus(status));
      }
      if (completedLogin && options.repairMachinePairing) {
        // Signing in interactively is the deliberate, user-initiated link the
        // directory's `pairing` flag exists for — and it is the recovery a user
        // whose machine was removed will actually try. Heartbeats still never
        // carry `pairing: true`, so removal stays durable against everything
        // that is not this. Best-effort: a failed re-pair must not fail a
        // successful login, and the repair is a no-op when nothing is gated.
        await options.repairMachinePairing({ onlyIfRevoked: true })
          .catch(() => undefined);
      }
      return action === "status"
        ? { ...response, result: scopeAccountStatusForRole(response.result, role) }
        : response;
    }

    // A machine that is stuck or running old code has to be fixable from
    // wherever the user is. Always user-initiated -- nothing here runs on a
    // timer, and nothing here runs without this call.
    //
    // The channel is the authorization: this method only exists on the runtime
    // RPC endpoint, which is a paired/authenticated transport, and the cto role
    // gate below matches every other machine-lifecycle action.
    //
    // "Stable / Beta" (`machine.switchUpdateTrack`) is the same kind of act:
    // the guarded switch Settings › About runs here, then that track's build.
    // It takes the same gate and the same one-run-at-a-time slot, so it never
    // runs beside an update; it refuses rather than join one, whose result
    // would read as the switch's.
    if (method === "machine.updateAndRestart" || method === "machine.switchUpdateTrack") {
      if (!callerHasRoleAtLeast(callerRole(), "cto")) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          `${method} requires the cto role.`,
        );
      }
      const controls = options.machineUpdateControls;
      if (!controls) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          method === "machine.updateAndRestart"
            ? "This DAEX runtime cannot update itself."
            : "This DAEX runtime cannot change its update track.",
        );
      }
      // Who asked, for the logs and the next start's continue message. It
      // never changes the routing.
      const requestedBy = updateRequester(params.requestedBy, {
        authenticatedName: options.peerDeviceId ? options.peerDeviceName ?? null : null,
        clientName: callerClientName(),
      });
      // Checked and joined synchronously: the updater loads inside the run, so
      // no await lets a second caller miss a run that is just starting.
      if (method === "machine.switchUpdateTrack") {
        const track = normalizeUpdateTrack(params.track);
        if (!track) {
          throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "machine.switchUpdateTrack requires track 'stable' or 'beta'.");
        }
        return await joinOrStartMachineUpdate(async () => {
          const { runMachineTrackSwitch } = await import("./services/runtime/machineUpdateAndRestart");
          return await runMachineTrackSwitch(controls, track, requestedBy);
        }, { trackSwitch: true });
      }
      const targetVersion = typeof params.targetVersion === "string"
        && params.targetVersion.trim()
        ? params.targetVersion.trim()
        : null;
      // One run per process: a phone's sync command joins this run too
      // (`machineUpdateInFlight.ts`).
      return await joinOrStartMachineUpdate(async () => {
        const { runMachineUpdateAndRestart } = await import("./services/runtime/machineUpdateAndRestart");
        return await runMachineUpdateAndRestart(controls, targetVersion, requestedBy);
      });
    }

    // The desktop's pre-suspend beat, forwarded to the brain that publishes
    // this machine to the account directory.
    //
    // The window before the OS takes the machine down is short, so this must
    // stay bounded and must never be something the desktop waits on: the
    // publish it triggers carries its own budget, and a brain with nothing
    // wired answers immediately rather than hanging the caller.
    if (method === "machine.reportPowerTransition") {
      if (!callerHasRoleAtLeast(callerRole(), "cto")) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          "machine.reportPowerTransition requires the cto role.",
        );
      }
      const kind = typeof params.kind === "string" ? params.kind.trim() : "";
      if (kind !== "suspend" && kind !== "resume") {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "machine.reportPowerTransition requires kind 'suspend' or 'resume'.",
        );
      }
      const report = options.reportMachinePowerTransition;
      if (!report) return { accepted: false, reason: "unsupported" };
      const budgetMs = typeof params.budgetMs === "number" && Number.isFinite(params.budgetMs)
        ? Math.max(250, Math.floor(params.budgetMs))
        : undefined;
      const outcome = await report({ kind, ...(budgetMs === undefined ? {} : { budgetMs }) });
      // A reporter that recorded the announcement but had nowhere to publish it
      // says so, and that refusal is carried through verbatim: answering
      // "accepted" for an unpersisted beat is what made the desktop's retry
      // logic stand down on the one transition that needed it.
      if (outcome && outcome.accepted === false) {
        return { accepted: false, reason: outcome.reason ?? "unsupported" };
      }
      return { accepted: true };
    }

    // Called right before an install stops this brain, and again when that
    // install was called off. Same bounds as the power beat: the caller never
    // waits past its budget, and an unwired brain answers at once.
    if (method === "machine.reportUpdateTransition") {
      if (!callerHasRoleAtLeast(callerRole(), "cto")) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          "machine.reportUpdateTransition requires the cto role.",
        );
      }
      const kind = typeof params.kind === "string" ? params.kind.trim() : "";
      if (kind !== "installing" && kind !== "cleared") {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "machine.reportUpdateTransition requires kind 'installing' or 'cleared'.",
        );
      }
      const report = options.reportMachineUpdateTransition;
      if (!report) return { accepted: false, reason: "unsupported" };
      const targetVersion = kind === "installing" && typeof params.targetVersion === "string"
        ? params.targetVersion.trim().slice(0, 64) || null
        : null;
      const budgetMs = typeof params.budgetMs === "number" && Number.isFinite(params.budgetMs)
        ? Math.min(10_000, Math.max(250, Math.floor(params.budgetMs)))
        : undefined;
      const outcome = await report({ kind, targetVersion, ...(budgetMs === undefined ? {} : { budgetMs }) });
      if (outcome && outcome.accepted === false) {
        return { accepted: false, reason: outcome.reason ?? "unsupported" };
      }
      return { accepted: true };
    }

    if (method === "remoteMcp.call") {
      // `ade mcp` in the person's own terminal. Granting an outside AI app this
      // computer is the person's call: an agent (a chat-bound caller) never
      // reaches it, and neither does anything below the cto role.
      if (!callerHasRoleAtLeast(callerRole(), "cto") || callerIdentityIsAgent(callerIdentity())) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          "DAEX MCP is managed by the person: run `daex mcp` in your own terminal, or use Settings → DAEX MCP.",
        );
      }
      const action = typeof params.action === "string" ? params.action.trim() : "";
      if (!isRemoteMcpAction(action)) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `Unknown DAEX MCP action "${action}".`);
      }
      const [{ getSharedRemoteMcpService }, { remoteMcpActionHandlers }] = await Promise.all([
        import("./services/remoteMcp/remoteMcpShared"),
        import("./services/remoteMcp/remoteMcpService"),
      ]);
      // Settings on this computer's desktop arrives here too (it needs no project).
      const surface = isDesktopClientName(callerClientName()) ? "desktop" : "api";
      return remoteMcpActionHandlers(getSharedRemoteMcpService(), surface)[action](isRecord(params.args) ? params.args : {});
    }

    // The provider account and the account vault with no project open, for
    // this computer's own connections (machineAccountActions.ts).
    if (isMachineAccountMethod(method)) {
      return await runMachineAccountAction(method, params, {
        role: callerRole(),
        identity: callerIdentity(),
        clientName: callerClientName(),
        peerDeviceId: options.peerDeviceId ?? null,
      }, options.machineAccountDomains);
    }

    // The server runs this over exec before stopping a computer at 0 hours. Not
    // a `cloud.call`: this machine may not have the account access `cloud` needs.
    if (
      method === "cloud.prepareStop" || method === "cloud.unfreeze" || method === "cloud.pushWork" || method === "cloud.workState"
      || method === "cloud.saveForRest" || method === "cloud.drainMessages"
    ) {
      if (callerIdentityIsAgent(callerIdentity())) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, "An agent can't run this on the computer.");
      }
    }
    if (method === "cloud.prepareStop") {
      const prepare = options.prepareCloudStop;
      if (!prepare) throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "This runtime can't prepare a computer to stop.");
      return await prepare({
        timeoutMs: typeof params.timeoutMs === "number" ? params.timeoutMs : 40_000,
        diskGrowToGb: typeof params.diskGrowToGb === "number" && Number.isFinite(params.diskGrowToGb) && params.diskGrowToGb > 0 ? params.diskGrowToGb : null,
        growId: typeof params.growId === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(params.growId) ? params.growId : null,
        forDelete: params.forDelete === true,
        forSleep: params.forSleep === true,
        chatsOnly: params.chatsOnly === true,
      });
    }
    if (method === "cloud.unfreeze") {
      if (!options.unfreezeCloudComputer) throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "This runtime can't end a delete freeze.");
      return await options.unfreezeCloudComputer();
    }

    // A provider sign-in a person finishes on another screen (`ade providers
    // sign-in --remote`, which ADE's server runs over exec for the phone and
    // the web). The person starts it; an agent never does.
    if (method === "providers.remoteSignInStart" || method === "providers.remoteSignInStatus" || method === "providers.remoteSignInCode") {
      if (callerIdentityIsAgent(callerIdentity())) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, "Only the person starts a provider sign-in.");
      }
      const signIn = options.remoteProviderSignIn;
      if (!signIn) throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "This runtime can't run a provider sign-in for another screen.");
      if (method === "providers.remoteSignInStart") return await signIn.start(readOptionalString(params.provider) ?? "");
      const jobId = readOptionalString(params.jobId) ?? "";
      if (method === "providers.remoteSignInStatus") return await signIn.status(jobId);
      return await signIn.submitCode(jobId, typeof params.code === "string" ? params.code : "");
    }

    // "Push all work to GitHub", run over exec on a computer that may be out of hours.
    if (method === "cloud.pushWork") {
      if (!options.pushCloudWork) throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "This runtime can't push this computer's work.");
      return await options.pushCloudWork({ check: params.check === true, message: readOptionalString(params.message) ?? null });
    }
    // Only reads. A method of its own: a brain that predates it refuses it
    // instead of reading the check as a push.
    if (method === "cloud.workState") {
      if (!options.pushCloudWork) throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "This runtime can't read this computer's work.");
      return await options.pushCloudWork({ check: true });
    }
    // The idle cleanup's save between push-work and the check (CONTRACTS 4).
    if (method === "cloud.saveForRest") {
      if (!options.saveCloudForRest) throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "This runtime can't save this computer for rest.");
      return await options.saveCloudForRest({ capsules: params.capsules === true });
    }
    // The server runs this after it woke the computer for a queued message.
    if (method === "cloud.drainMessages") {
      if (!options.drainCloudMessages) throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "This runtime can't send queued chat messages.");
      return await options.drainCloudMessages();
    }

    if (method === "keepAwake.call") {
      // The same rule as the project `keep_awake` actions: every one is
      // CTO-only, so the desktop and the person's own clients can change the
      // machine's power policy and a session-bound agent cannot.
      if (!callerHasRoleAtLeast(callerRole(), "cto")) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, "Keep-awake settings require the cto role.");
      }
      const keepAwake = options.keepAwakeService;
      if (!keepAwake) {
        // Coded as not callable: the desktop then uses its own keep-awake service.
        throw new JsonRpcError(
          JsonRpcErrorCode.methodNotFound,
          encodeCodedErrorMessage(ACTION_NOT_CALLABLE_CODE, "This runtime does not manage keep-awake."),
        );
      }
      const action = typeof params.action === "string" ? params.action.trim() : "";
      const args = isRecord(params.args) ? params.args : {};
      switch (action) {
        case "getSnapshot":
          return await keepAwake.getSnapshot();
        case "setLevel":
          return await keepAwake.setLevel(args.level);
        case "migrateLegacyPreference":
          return await keepAwake.migrateLegacyPreference(args.level);
        case "fixSystemSleep":
          return await keepAwake.fixSystemSleep();
        default:
          throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `Unknown keep-awake action "${action}".`);
      }
    }

    // `ade notify`: machine-wide, so it neither needs nor registers the
    // caller's folder as a project. Open to agents, like the
    // `attention.sendNotification` action it shares its rules with.
    if (method === "notify.send") {
      if (!callerHasRoleAtLeast(callerRole(), "agent")) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          "notify.send requires the agent role.",
        );
      }
      // A scout's own chat notifies as the scout (its name, opening the scout,
      // its mute), from its home; no project needs to be open for that.
      const scoutNotifyArgs = isRecord(params.args) ? params.args : {};
      const scoutChat = callerChatSessionId();
      if (scoutChat && options.bots?.notifyFromChat) {
        try {
          const scoutNotice = await options.bots.notifyFromChat(scoutChat, scoutNotifyArgs);
          if (scoutNotice) return scoutNotice;
        } catch (error) {
          throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, error instanceof Error ? error.message : String(error));
        }
      }
      // A chat or PR link is stamped with the caller's project only when that
      // folder is an ADE project; any other folder stamps none.
      const callerRoot = typeof params.projectRoot === "string" ? params.projectRoot.trim() : "";
      const callerProject = callerRoot ? projectRegistry.findByRootPath(callerRoot) : null;
      const registeredRoot = callerProject?.rootPath ?? null;
      // The push publisher is one per brain, shared by every project, so any
      // project's runtime can send: the caller's, else the sync host's (null
      // while sync is off), else the first registered one.
      const fallbackProjectId = projectRegistry.list()[0]?.projectId ?? null;
      const scope = callerProject
        ? await scopeRegistry.get(callerProject.projectId)
        : await scopeRegistry.resolveActiveSyncHost()
          ?? (fallbackProjectId ? await scopeRegistry.get(fallbackProjectId) : null);
      const runtime = scope?.runtime;
      const publisher = runtime?.pushPublisherService;
      if (!runtime || !publisher) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          "Notifications are unavailable until the DAEX brain has a project open.",
        );
      }
      // Run inside a chat (`ADE_CHAT_SESSION_ID`, or `--session`), the push is
      // that chat's message: an Activity Inbox row on every device, a line in
      // the chat, the chat's mute and "at the computer" respected. Only a chat
      // this brain does not hold falls through to the plain push below.
      // An agent's own chat always wins over `--session`, so no chat can post
      // under another chat's name; `--session` is for a person's terminal.
      const notifyArgs = isRecord(params.args) ? params.args : {};
      const chatSessionId = callerChatSessionId()
        ?? (typeof notifyArgs.sessionId === "string" ? notifyArgs.sessionId.trim() : "");
      const send = buildSendNotificationAction(
        runtime,
        (notification) => publisher.sendCustomNotification(notification),
        { projectRoot: registeredRoot },
      );
      try {
        if (chatSessionId) {
          const chatMessage = await sendNotifyAsChatMessage({
            publisher,
            sessionId: chatSessionId,
            args: notifyArgs,
            callerScopeKey: runtime.projectId ?? null,
            analytics: runtime.productAnalyticsService,
          });
          if (chatMessage) return chatMessage;
        }
        return await send(notifyArgs);
      } catch (error) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          error instanceof Error ? error.message : String(error),
        );
      }
    }

    if (method === "attention.call") {
      if (!callerHasRoleAtLeast(callerRole(), "cto")) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          "attention.call requires the cto role.",
        );
      }
      const action = typeof params.action === "string" ? params.action.trim() : "";
      const args = isRecord(params.args) ? params.args : {};
      const activeScope = await scopeRegistry.resolveActiveSyncHost();
      const publisher = activeScope?.runtime.pushPublisherService;
      if (!publisher) {
        // A brain with no project it can open (signed out, a fresh install, or
        // only projects whose folders are gone) has no push publisher, and no
        // work to show. A read answers with an empty snapshot, not an
        // "unavailable" error.
        const hasOpenableProject = projectRegistry.list()
          .some((record) => !projectRegistry.isProjectDataMissing(record));
        if (!activeScope && !hasOpenableProject && (action === "getSnapshot" || action === "getMachineSnapshot")) {
          return {
            contractVersion: ATTENTION_CONTRACT_VERSION,
            scope: "machine",
            // The same owner the publisher stamps: the signed-in user, else none.
            accountOwnerId: currentAccountOwnerUserId(),
            streamId: null,
            revision: 0,
            generatedAt: new Date().toISOString(),
            machines: [],
            items: [],
            tombstones: [],
          } satisfies AttentionSnapshot;
        }
        // Projects are there but the one that hosts sync is still opening: a
        // state the caller retries, not a defect.
        throw markExpected(new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          "Account Activity is unavailable until the DAEX brain is ready.",
        ), "environment");
      }
      if (action === "getSnapshot") {
        const since = Number.isFinite(Number(args.since))
          ? Math.max(0, Math.trunc(Number(args.since)))
          : 0;
        const streamId =
          typeof args.streamId === "string" && args.streamId.trim()
            ? args.streamId.trim()
            : null;
        return await publisher.getAttentionSnapshot(since, streamId);
      }
      if (action === "getMachineSnapshot") {
        return await publisher.getMachineAttentionSnapshot({
          includeMessages: args.include === ATTENTION_SNAPSHOT_INCLUDE_MESSAGES,
        });
      }
      if (action === "acknowledge") {
        const itemIds = Array.isArray(args.itemIds)
          ? args.itemIds
            .filter((value): value is string =>
              typeof value === "string" && value.trim().length > 0)
            .map((value) => value.trim())
            .slice(0, 64)
          : [];
        if (itemIds.length === 0) {
          throw new JsonRpcError(
            JsonRpcErrorCode.invalidParams,
            "attention.acknowledge requires at least one item id.",
          );
        }
        // Machine-scope callers (the desktop main coordinator and the web
        // adapter) also send `alertFingerprints`, and it is deliberately NOT
        // read here — same as the sibling `attention.acknowledgeMachine`
        // handler in syncRemoteCommandService. That fence exists to stop a
        // RELAY-side ack from clearing an alert whose identity changed between
        // the client's read and its ack; the relay is what validates it, and
        // its contract reads an absent map as "unfenced". Machine-scope items
        // never take that trip — they are produced and acknowledged inside this
        // brain, where `sourceRevisions` plus `expectedAccountOwnerId` are the
        // fences that apply. So this is an expectation gap, not a bug: do not
        // read the fingerprint fence as five-surface coverage, and do not wire
        // it up here without a case the local fences do not already cover.
        const acknowledgment = {
          itemIds,
          ...(typeof args.seenAt === "string" ? { seenAt: args.seenAt } : {}),
          ...(args.dismissedAt === null || typeof args.dismissedAt === "string"
            ? { dismissedAt: args.dismissedAt }
            : {}),
        };
        if (args.scope === "machine") {
          const sourceRevisions = args.sourceRevisions
            && typeof args.sourceRevisions === "object"
            && !Array.isArray(args.sourceRevisions)
            ? Object.fromEntries(
                Object.entries(args.sourceRevisions as Record<string, unknown>)
                  .filter((entry): entry is [string, number] =>
                    Number.isFinite(entry[1])),
              )
            : {};
          if (itemIds.some((itemId) => !Number.isFinite(sourceRevisions[itemId]))) {
            throw new JsonRpcError(
              JsonRpcErrorCode.invalidParams,
              "attention.acknowledge requires the source revision for every machine item.",
            );
          }
          if (
            args.expectedAccountOwnerId !== null
            && typeof args.expectedAccountOwnerId !== "string"
          ) {
            throw new JsonRpcError(
              JsonRpcErrorCode.invalidParams,
              "attention.acknowledge requires the machine snapshot account owner.",
            );
          }
          await publisher.acknowledgeMachineAttention({
            ...acknowledgment,
            sourceRevisions,
            expectedAccountOwnerId: args.expectedAccountOwnerId?.trim() || null,
          });
        } else {
          await publisher.acknowledgeAttention(acknowledgment);
        }
        return null;
      }
      if (action === "reportPresence") {
        if (typeof args.deviceId !== "string" || !args.deviceId.trim()) {
          throw new JsonRpcError(
            JsonRpcErrorCode.invalidParams,
            "attention.reportPresence requires a device id.",
          );
        }
        await publisher.reportAttentionPresence(args as AttentionPresence);
        return null;
      }
      if (action === "getPreferences") {
        const accountOwnerId =
          typeof args.accountOwnerId === "string" ? args.accountOwnerId.trim() : "";
        if (!accountOwnerId || currentAccountOwnerUserId() !== accountOwnerId) {
          throw new JsonRpcError(
            JsonRpcErrorCode.invalidRequest,
            "The DAEX account changed before Activity preferences could be read.",
          );
        }
        return await publisher.getAttentionPreferences(accountOwnerId);
      }
      if (action === "putPreferences") {
        const accountOwnerId =
          typeof args.accountOwnerId === "string" ? args.accountOwnerId.trim() : "";
        if (
          !accountOwnerId
          || currentAccountOwnerUserId() !== accountOwnerId
          || !isRecord(args.preferences)
        ) {
          throw new JsonRpcError(
            JsonRpcErrorCode.invalidRequest,
            "The DAEX account changed before Activity preferences could be saved.",
          );
        }
        await publisher.putAttentionPreferences(
          accountOwnerId,
          args.preferences as AttentionPreferences,
        );
        return null;
      }
      throw new JsonRpcError(
        JsonRpcErrorCode.methodNotFound,
        `Unknown Activity action: ${action || "(empty)"}`,
      );
    }

    // No role gate, matching `personalChats.call`: this reports what is
    // installed on the machine, which any caller that can open a chat can
    // already infer from whether that chat starts.
    if (method === "providers.status") {
      return await providerStatus.status({ refresh: params.refresh === true });
    }

    // This machine's usage rollup, for another machine's account-wide totals.
    // Machine-level because the tracker is one per machine: a peer calls it
    // with no project, and before this existed every such call fell through to
    // "requires params.projectId" and was reported as an unreachable computer.
    // No role gate, matching the `viewerAllowed` sync command it mirrors: it is
    // day x provider x model aggregates, with no path or transcript record.
    // Null until a project has booted the tracker and its first ledger scan
    // finished, which the caller treats as "still reading", not as zero.
    if (method === "usage.getUsageRollup") {
      return peekSharedUsageTrackingService(resolveMachineAdeLayout().adeDir)?.getUsageRollup() ?? null;
    }

    // This machine's provider inventory (accounts, sign-ins, presets) for the
    // Account page on another of the owner's computers. Machine-level for the
    // same reason as the rollup above: a peer calls it with no project, and
    // before this every such call answered "requires params.projectId". Same
    // gate as the `viewerAllowed` sync command it mirrors: names and counts,
    // never a credential. The sign-in and model counts come from the sync
    // host's project when one is booted; without one they stay unknown.
    if (method === "account.getMachineInventory") {
      const machineKey = typeof params.machineKey === "string" ? params.machineKey.trim() : "";
      if (!machineKey) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "account.getMachineInventory requires machineKey.");
      }
      const hostProjectId = scopeRegistry.getActiveSyncHostProjectId?.() ?? null;
      const hostScope = hostProjectId ? await scopeRegistry.getIfBooted(hostProjectId)?.catch(() => null) ?? null : null;
      const [{ readMachineInventoryDetail }, { getMachineProviderInstanceStore }] = await Promise.all([
        import("./services/account/accountMachinePublisherService"),
        import("./services/providerInstances/providerInstanceStore"),
      ]);
      return await readMachineInventoryDetail({
        machineKey,
        providerInstanceStore: getMachineProviderInstanceStore(),
        accountSettingsStore: hostScope?.runtime.accountSettingsStore ?? null,
        aiIntegrationService: hostScope?.runtime.aiIntegrationService ?? null,
      });
    }

    // This machine's own live quota (windows and accounts, no history), for
    // another machine's cross-machine limits view. Same gate as the rollup:
    // percentages and reset times, no token or credential.
    if (method === "usage.getLiveQuota") {
      return peekSharedUsageTrackingService(resolveMachineAdeLayout().adeDir)?.getOwnLiveQuota() ?? null;
    }

    // Another machine spends a reset banked here: it shows this machine's
    // credits for a login it cannot read itself. It spends one of this
    // machine's own credits only, so a claim never travels on to a third
    // machine. Agents may spend, matching the `usage.consumeResetCredit` action.
    if (method === "usage.consumeResetCredit") {
      if (!callerHasRoleAtLeast(callerRole(), "agent")) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, "usage.consumeResetCredit requires the agent role.");
      }
      const accountId = typeof params.accountId === "string" ? params.accountId.trim() : "";
      const service = peekSharedUsageTrackingService(resolveMachineAdeLayout().adeDir);
      if (!service) {
        return { ok: false, status: "failure", message: "Usage tracking has not started on this computer yet." };
      }
      const email = typeof params.email === "string" ? params.email.trim() : "";
      // The kind the person confirmed; the service checks it and refuses unknown values.
      return await service.consumeOwnResetCredit({
        accountId,
        ...(email ? { email } : {}),
        ...(params.kind !== undefined && params.kind !== null ? { kind: params.kind as UsageResetCreditKind } : {}),
      });
    }

    if (method === "providerAccounts.call" || method === "credentials.call" || method === "presets.call") {
      const action = typeof params.action === "string" ? params.action.trim() : "";
      if (!action) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, `${method} requires action.`);
      }
      const allowed = options.runtimeProfile === "embedded"
        ? callerIsEmbeddedHost()
        : callerHasRoleAtLeast(callerRole(), "cto");
      if (!allowed) {
        throw new JsonRpcError(
          JsonRpcErrorCode.methodNotFound,
          options.runtimeProfile === "embedded"
            ? `${method} is only for the app that started this runtime.`
            : `${method} '${action}' requires elevated role.`,
        );
      }
      if (method === "providerAccounts.call") {
        if (typeof personalChatScope.providerAccountsCall !== "function") {
          throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "Provider account management is unavailable.");
        }
        return await personalChatScope.providerAccountsCall(action, params.args);
      }
      if (method === "credentials.call") {
        if (typeof personalChatScope.credentialsCall !== "function") {
          throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "Credential management is unavailable.");
        }
        return await personalChatScope.credentialsCall(action, params.args);
      }
      if (typeof personalChatScope.presetsCall !== "function") {
        throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "Harness preset management is unavailable.");
      }
      return await personalChatScope.presetsCall(action, params.args);
    }

    if (method === "personalChats.call") {
      return await personalChatScope.call(params.action, params.args);
    }

    // DAEX Scouts. `bots.call` runs on a scout hosted HERE only (the caller
    // routes by the scout's home); the shared policy decides who may send what.
    if (method === "bots.call") {
      const bots = options.bots;
      if (!bots) throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `${BRAND.BOTS_NAME} aren't available on this runtime.`);
      try {
        return await bots.call(params, botsCallCaller());
      } catch (error) {
        throw botCallRpcError(error);
      }
    }

    // One scout's chat events, pushed to a page watching it (in place of its
    // backed-off `chat.streamEvents` read): on the scout's HOME only, behind
    // the same gate as a `bots.call` read. No replay.
    if (method === BOTS_SUBSCRIBE_CHAT_EVENTS_METHOD) {
      const bots = options.bots;
      if (!bots) throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `${BRAND.BOTS_NAME} aren't available on this runtime.`);
      try {
        return await subscribeBotChatEvents(params, {
          subscribeChat: bots.subscribeChat ?? null,
          caller: botsCallCaller(),
          nextSubscriptionId: () => `bot-chat-events-${nextSubscriptionId++}`,
          notify: (payload) => notifier?.("runtime/event", payload),
          register: (subscriptionId, unsubscribe) => {
            eventSubscriptions.set(subscriptionId, { id: subscriptionId, projectId: null, unsubscribe });
          },
          isDisposed: () => disposed,
          eventEpoch: `bots-${process.pid}`,
        });
      } catch (error) {
        throw botCallRpcError(error);
      }
    }

    if (method === BOTS_UNSUBSCRIBE_CHAT_EVENTS_METHOD) {
      return unsubscribeRuntimeEvents(params);
    }

    // A plain chat on this computer made a scout (`botAdoptChat.ts`): the
    // person's own client only (`botsAdoptChatRefusal`).
    if (method === "bots.adoptChat") {
      const bots = options.bots;
      if (!bots?.adoptChat) throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `${BRAND.BOTS_NAME} aren't available on this runtime.`);
      try {
        return await bots.adoptChat(params, botsPersonCaller());
      } catch (error) {
        throw botCallRpcError(error);
      }
    }

    // A scout's own screen on this computer stopped from the person's
    // terminal: the same command the app and the phone send over sync. It
    // never boots the scope; a scout with no screen open or living elsewhere
    // is refused in plain words.
    if (method === "bots.screenStop") {
      const host = options.botsSync;
      if (!host) throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `${BRAND.BOTS_NAME} aren't available on this runtime.`);
      const refusal = botsScreenStopRefusal(botsPersonCaller());
      if (refusal) throw new JsonRpcError(JsonRpcErrorCode.policyDenied, refusal.message, { code: "policy_refused" });
      try {
        return await runBotsRemoteCommand(host, "bots.screenStop", { botId: params.botId }, { controller: true });
      } catch (error) {
        throw new JsonRpcError(JsonRpcErrorCode.toolFailed, error instanceof Error ? error.message : String(error));
      }
    }

    if (method === "bots.list") {
      const bots = options.bots;
      if (!bots) throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `${BRAND.BOTS_NAME} aren't available on this runtime.`);
      // No account store here: say so, never an empty list that reads as "no scouts yet".
      if (bots.available && !bots.available()) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          `This computer isn't signed in to a ${BRAND.NAME} account, so it can't read your ${BRAND.BOTS_NOUN}. Sign in with \`daex login\`, then try again.`,
        );
      }
      return bots.list();
    }

    // Machine-level: no project binding (the Scouts tab has none). No replay:
    // a subscriber reads `bots.list` once, then hears what changes.
    if (method === "bots.subscribeEvents") {
      const bots = options.bots;
      if (!bots) throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `${BRAND.BOTS_NAME} aren't available on this runtime.`);
      const subscriptionId = `bots-events-${nextSubscriptionId++}`;
      const eventEpoch = `bots-${process.pid}`;
      let seq = 0;
      const unsubscribe = bots.subscribe((payload) => {
        notifier?.("runtime/event", {
          subscriptionId,
          projectId: null,
          scope: "bots",
          event: { id: ++seq, timestamp: new Date().toISOString(), category: "runtime", payload },
          eventEpoch,
        });
      });
      eventSubscriptions.set(subscriptionId, { id: subscriptionId, projectId: null, unsubscribe });
      return { subscriptionId, eventEpoch };
    }

    if (method === "bots.unsubscribeEvents") {
      return unsubscribeRuntimeEvents(params);
    }

    // DAEX Scouts for this computer's terminals and DAEX MCP (`daex scouts`,
    // `bots_ask`). `bots.route`: one call on the scout's HOME, wherever that
    // is (the caller's own policy first; another computer then applies its
    // own, which lets an agent from here only read and ask; a read never
    // wakes a DAEX Cloud computer). `bots.ask`: an ask built from this
    // connection's own chat claim (never a request field), sent through the
    // router, so a cloud home at rest gets it through the account's queue.
    if (method === "bots.route" || method === "bots.ask") {
      const bots = options.bots;
      if (!bots?.resolve || !bots.port) throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, `${BRAND.BOTS_NAME} aren't available on this runtime.`);
      const clientName = callerClientName();
      // One hop: a call from another machine is never relayed on.
      if (isAgentRemoteClientName(clientName) || isRemoteBrainCallerClientName(clientName) || options.peerDeviceId) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, "A request from another machine can't be relayed to a third one.");
      }
      const identity = callerIdentity();
      const caller = { role: callerRole(), userClient: !callerIdentityIsAgent(identity) && isDesktopClientName(clientName), remoteBrain: false };
      try {
        if (method === "bots.route") {
          const req = readBotsCallParams(params);
          const resolution = bots.resolve(req.botId);
          const where = resolution.kind;
          // Hosted here, or a new DAEX Cloud scout's first message (which `bots.call` queues and starts the computer for).
          if (where === "local" || (where === "cloud" && req.method === "chat.startScout")) return await bots.call(req, caller);
          const refusal = botsCallRefusal(req.method, caller);
          if (refusal) throw new BotCallError(refusal.message, refusal.kind === "role" ? "role_required" : "policy_refused", refusal.kind);
          // Another computer's home hears this machine's brain, never the
          // person: nothing here can prove a terminal is the person's and not
          // an agent's (the chat env is the caller's word), so it lets this
          // machine only read and ask. Said here, before anything is sent.
          if ((resolution.kind === "machine" || resolution.kind === "cloud") && botsCallRefusal(req.method, { ...caller, remoteBrain: true })) {
            const home = resolution.kind === "machine" ? resolution.home.name : resolution.home.name?.trim() || BRAND.CLOUD_NAME;
            throw new BotCallError(
              `${resolution.bot.name} lives on ${home}. From a terminal on another computer you can only ask it or read it (bots.${req.method}). `
                + `Send from the ${BRAND.NAME} app, run this on ${home}, or ask it instead (${BRAND.CLI} scouts ask).`,
              "policy_refused",
              "policy",
            );
          }
          return await bots.port.call(req);
        }
        const botId = typeof params.botId === "string" ? params.botId.trim() : "";
        const text = typeof params.text === "string" ? params.text.trim().slice(0, BOT_ASK_MAX_TEXT_CHARS) : "";
        if (!isBotId(botId)) throw new BotCallError(`That isn't a ${BRAND.BOT_NOUN}'s id.`, "invalid_params", "params");
        if (!text) throw new BotCallError("An ask needs a question (--text).", "invalid_params", "params");
        const rawRequestId = typeof params.requestId === "string" ? params.requestId.trim() : "";
        const requestId = /^[A-Za-z0-9:_-]{1,100}$/.test(rawRequestId) ? rawRequestId : randomUUID();
        const callerChat = callerChatSessionId();
        const located = callerChat ? await options.crossScopeChats?.locateChat(callerChat, { boot: false }).catch(() => null) ?? null : null;
        const chatService = located?.runtime.agentChatService ?? null;
        // A scout's or a CTO's own chat asks as itself (its hops, its name), the way its askBot tool does.
        const scoutTools = callerChat ? chatService?.ctoScoutToolDeps?.(callerChat)?.bots ?? null : null;
        if (scoutTools && params.replyToCaller === true) return await scoutTools.ask({ botId, text });
        const machineKey = localAccountMachineKey() ?? "";
        const title = callerChat ? located?.runtime.sessionService.get(callerChat)?.title?.trim() || undefined : "A terminal";
        const ask: BotAskArgs = {
          botId,
          text,
          requestId,
          // A scout's chat waiting on the answer itself (`--wait`) is one hop on.
          hops: scoutTools ? 1 : 0,
          from: {
            kind: callerChat ? "chat" : "cli",
            sessionId: callerChat,
            machineKey,
            ...(title ? { title } : {}),
          },
          replyTo: params.replyToCaller === true && callerChat && machineKey
            ? { machineKey, sessionId: callerChat, wakeToken: randomBytes(24).toString("base64url") }
            : null,
        };
        return await bots.port.ask(ask);
      } catch (error) {
        throw botCallRpcError(error);
      }
    }

    if (method === "personalChats.streamEvents") {
      return await personalChatScope.streamEvents(params);
    }

    if (method === "personalChats.subscribeEvents") {
      return await subscribePersonalChatEvents(params);
    }

    // Shares the subscription map with runtimeEvents, so it accepts either id
    // and there is exactly one teardown path for both scopes.
    if (method === "personalChats.unsubscribeEvents") {
      return unsubscribeRuntimeEvents(params);
    }

    if (method === "machines.cloneForAgent") {
      // `ade chat create --machine <here> --clone`: another machine's agent
      // needs this repository here and asked for it explicitly.
      if (!isAgentRemoteClientName(callerClientName()) || !options.peerDeviceId) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, "machines.cloneForAgent is for another machine's agents.");
      }
      return publicProjectRecord(await decorateProjectWithIcon(
        await cloneRepositoryForRemoteAgent(projectRegistry, readOptionalString(params.originUrl), cloneIntoFolder),
        projectRecords,
      ));
    }

    if (method === "machines.deliverWake") {
      if (!isAgentRemoteClientName(callerClientName()) || !options.peerDeviceId) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          "Only another machine's DAEX delivers a child's report here.",
        );
      }
      const service = options.crossScopeChats;
      if (!service) {
        throw new JsonRpcError(JsonRpcErrorCode.methodNotFound, "This DAEX runtime can't take reports from other machines.");
      }
      // Validated there: an unknown child, a wrong token or a malformed wake
      // is answered "refused", which the sender stops retrying.
      return await service.acceptRemoteWake(params.payload);
    }

    if (method === "machines.call" || method === "machines.list") {
      /** The open project runtime with this session's row (a chat or a tracked CLI session). Never boots one. */
      const locateSessionRuntime = async (sessionId: string): Promise<AdeRuntime | null> => {
        for (const record of projectRegistry.list()) {
          const booted = scopeRegistry.getIfBooted(record.projectId);
          const scope = booted ? await booted.catch(() => null) : null;
          if (scope?.runtime.sessionService.get(sessionId)) return scope.runtime;
        }
        return null;
      };
      const bridge = options.agentMachineBridge ?? null;
      if (!bridge) {
        throw new JsonRpcError(
          JsonRpcErrorCode.methodNotFound,
          "This DAEX runtime can't reach other machines.",
        );
      }
      const clientName = callerClientName();
      // One hop only. A call that already came from another machine must not
      // be relayed on to a third: its caller is attributed to the machine it
      // came from, and a relay would launder that attribution.
      if (isRemoteBrainCallerClientName(clientName) || options.peerDeviceId) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          "A request from another machine can't be relayed to a third one.",
        );
      }
      if (method === "machines.list") {
        return await bridge.listMachines({
          includeProjects: params.includeProjects === true,
          ...(typeof params.projectsBudgetMs === "number" ? { projectsBudgetMs: params.projectsBudgetMs } : {}),
        });
      }
      const machine = typeof params.machine === "string" ? params.machine.trim() : "";
      const requestParams = isRecord(params.request) ? params.request : {};
      const forwardMethod = typeof requestParams.method === "string" ? requestParams.method.trim() : "";
      if (!machine || !forwardMethod) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "machines.call requires machine and request.method.",
        );
      }
      const scope = readMachineCallScope(params.scope);
      if (!scope) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "machines.call scope must be repo (originUrl), project (selector), anyProject, personal, or machine.",
        );
      }
      // The caller's chat is this connection's own claim, exactly the trust
      // every local `ade` call already carries; never a request field.
      const callerChat = callerChatSessionId();
      const located = callerChat
        ? await options.crossScopeChats?.locateChat(callerChat, { boot: false }).catch(() => null) ?? null
        : null;
      const forwardParams = isRecord(requestParams.params) ? omitProjectId(requestParams.params) : {};
      const parentSlot = childParentSlot(forwardMethod, forwardParams);
      // A child this chat starts there gets a token that machine must hand
      // back with every report; only that report is accepted here.
      const startsOwnChild = Boolean(callerChat && parentSlot?.read() === callerChat);
      const wakeToken = startsOwnChild ? randomBytes(24).toString("base64url") : null;
      // A shell, device, screen or App Control session this chat drives there.
      const remoteWorkKind = callerChat ? remoteWorkCallKind(forwardMethod, forwardParams) : null;
      // The caller's "tool in use" mark (`sessionToolUseRecord.ts`): a chat, or
      // a tracked CLI session (its terminal id), whose row is in a project this
      // brain has open; a project that is not running is never started for it.
      // Shown as the request goes there, counted for the turn the call began
      // in (a slow answer never marks a later turn), and taken back when the
      // call fails or turns out not to be work there.
      const calledAt = Date.now();
      let remoteUse: Promise<((ok: boolean) => void) | null> | null = null;
      const startRemoteUse = (target: { machineKey: string; name: string; platform?: string | null }): void => {
        // Once: a replay goes to the same machine.
        if (!callerChat || !remoteWorkKind || remoteUse) return;
        const note = {
          sessionId: callerChat,
          tool: REMOTE_WORK_TOOL[remoteWorkKind],
          machine: { key: target.machineKey, name: target.name, platform: target.platform ?? null },
          ...(remoteWorkKind === "desktop" ? { desktopKind: desktopKindOfPlatform(target.platform ?? null) } : {}),
          usedAt: calledAt,
        };
        remoteUse = (located?.runtime ? Promise.resolve(located.runtime) : locateSessionRuntime(callerChat))
          .then((owner) => owner?.sessionToolUse?.startUse(note) ?? null)
          .catch((error: unknown) => {
            captureError(error, { level: "warning", tags: { area: "session_tool_use", step: "note_remote_use" }, fingerprint: ["session_tool_use", "note_remote_use"] });
            return null;
          });
      };
      let remoteUseSettled = false;
      const settleRemoteUse = (ok: boolean): void => {
        if (!remoteUse || remoteUseSettled) return;
        remoteUseSettled = true;
        void remoteUse.then((settle) => settle?.(ok));
      };
      try {
        const answer = await bridge.call({
          machine,
          scope,
          method: forwardMethod,
          params: forwardParams,
          caller: {
            chatSessionId: callerChat,
            permissionLevel: located?.runtime.agentChatService?.permissionLevelOf(callerChat ?? "") ?? null,
            turnId: callerChat ? located?.runtime.agentChatService?.remoteTurnIdOf(callerChat) ?? null : null,
            ...(wakeToken ? { wakeToken } : {}),
          },
          timeoutMs: typeof params.timeoutMs === "number" ? params.timeoutMs : undefined,
          clone: params.clone === true,
          // `--no-wake`: a sleeping cloud computer stays asleep. True: a lookup of a command that does
          // work there (`commandStartsComputer`) may start it too. Unset: only work starts one.
          ...(typeof params.wake === "boolean" ? { wake: params.wake } : {}),
          // A start this call made: the caller hears how long it waits (`daex … --machine` prints it).
          onWakeProgress: (progress) => notifier?.("machines/wakeProgress", progress),
          onSend: startRemoteUse,
        });
        // Bookkeeping for the chat's views: the call already ran there, so a
        // failure here is logged and never turns it into a failed call.
        const workCopyLaneId = remoteWorkKind ? remoteWorkCopyLaneId(answer.result) : null;
        // An Android, Desktop or App Control status read with no copy there
        // yet names no device, screen or session, so it is not work there.
        const workedThere = Boolean(callerChat && remoteWorkKind && (remoteWorkKind === "shell" || remoteWorkKind === "simulator" || workCopyLaneId));
        settleRemoteUse(workedThere);
        if (callerChat && remoteWorkKind && workedThere) {
          try {
            located?.runtime.agentChatService?.noteRemoteWork({
              terminalId: remoteWorkKind === "shell" ? remoteWorkCreatedTerminalId(answer.result) : null,
              workCopyLaneId,
              usesSimulator: remoteWorkKind === "simulator",
              usesAndroidEmulator: remoteWorkKind === "android",
              usesDesktop: remoteWorkKind === "desktop",
              usesAppControl: remoteWorkKind === "app_control",
              sessionId: callerChat,
              machineKey: answer.machine.machineKey,
              machineName: answer.machine.name,
              machinePlatform: answer.machine.platform ?? null,
              projectId: answer.project?.projectId ?? null,
              projectRootPath: answer.project?.rootPath ?? null,
            });
          } catch (error) {
            console.warn("[remote-work] could not record the chat's work on another machine", error);
          }
        }
        // `ade shell clean --machine`: the copy (and its lane, shells and
        // devices) is gone there, so the chat's record drops them; the
        // machine entry stays.
        if (callerChat && forwardMethod === "ade/actions/call" && forwardParams.name === "release_remote_work_copy"
          && remoteActionResult(answer.result)?.released === true) {
          try {
            located?.runtime.agentChatService?.noteRemoteWorkCleaned({ sessionId: callerChat, machineKey: answer.machine.machineKey });
          } catch (error) {
            console.warn("[remote-work] could not forget the chat's work on another machine", error);
          }
        }
        // A child this chat started there: remember it, so that machine's
        // report of its finished turns is accepted here and nowhere else.
        const childSessionId = startsOwnChild ? createdChatSessionId(answer.result) : null;
        if (callerChat && wakeToken && childSessionId) {
          options.crossScopeChats?.recordRemoteChild({
            parentChatSessionId: callerChat,
            parentScope: located?.scope ?? null,
            childSessionId,
            machineKey: answer.machine.machineKey,
            machineName: answer.machine.name,
            wakeToken,
          });
        }
        return answer;
      } catch (error) {
        settleRemoteUse(false);
        const code = isRecord(error) && typeof error.code === "string" ? error.code : null;
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          error instanceof Error ? error.message : String(error),
          code ? { code } : undefined,
        );
      }
    }

    if (method === "runtime.activitySummary") {
      return await readMachineRuntimeActivitySummary({
        projectRegistry,
        scopeRegistry,
        personalChatScope,
      });
    }

    // Names every chat mid-turn on this machine, so it is the user's to ask,
    // not an agent's: the same gate as the update it informs.
    if (method === "runtime.updateImpact") {
      if (!callerHasRoleAtLeast(callerRole(), "cto")) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          "runtime.updateImpact requires the cto role.",
        );
      }
      return await readMachineUpdateImpact({
        projectRegistry,
        scopeRegistry,
        personalChatScope,
        ...(options.readContinueAfterRestart ? { readContinueAfterRestart: options.readContinueAfterRestart } : {}),
      });
    }

    // "Do you have this chat?" from this machine's CLI or another machine's,
    // for a chat id given without a machine. Read-only, and it names only the
    // project (which `projects.list` already shows that caller).
    /**
     * A chat id in this machine's Recently deleted. A running project answers
     * itself (it can also tell whether the conversation can still be
     * reopened); any other is read from its database on disk, never booted.
     * A miss is remembered a minute: a chat that is not here yet (a lane still
     * being set up) is asked about on every poll.
     */
    const findDeletedChatOnThisMachine = async (sessionId: string): Promise<Record<string, unknown> | null> => {
      const missedAt = deletedChatMisses.get(sessionId);
      if (missedAt !== undefined && Date.now() - missedAt < DELETED_CHAT_MISS_TTL_MS) return null;
      for (const record of projectRegistry.list()) {
        // One project at a time, yielding between them, so a long registry never holds the brain's loop.
        await new Promise<void>((resolve) => setImmediate(resolve));
        const running = await scopeRegistry.getIfBooted(record.projectId)?.catch(() => null);
        // A refused project's database is not read here, on the brain's thread.
        if (!running && scopeRegistry.isOpenBlocked(record.projectId)) continue;
        const deleted = running
          ? await running.runtime?.agentChatService?.findDeletedChat?.(sessionId).catch(() => null)
          : readDeletedChatOnDisk(record.rootPath, sessionId, (error) => {
            machineProjectLogger.warn("chats.locate_deleted_read_failed", { projectId: record.projectId, error: error instanceof Error ? error.message : String(error) });
          });
        if (deleted) return { ...deleted, projectId: record.projectId, projectName: record.displayName };
      }
      deletedChatMisses.set(sessionId, Date.now());
      if (deletedChatMisses.size > 500) deletedChatMisses.delete(deletedChatMisses.keys().next().value!);
      return null;
    };
    if (method === "chats.locate") {
      const sessionId = typeof params.sessionId === "string" ? params.sessionId.trim() : "";
      if (!sessionId) throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "chats.locate requires sessionId.");
      const scope = await options.crossScopeChats?.findChat?.(sessionId).catch(() => null) ?? null;
      if (!scope) {
        const deleted = await findDeletedChatOnThisMachine(sessionId);
        return deleted ? { found: false, deleted } : { found: false };
      }
      if (scope.kind === "personal") return { found: true, scope: { kind: "personal" } };
      // A scout's chat: reached through its scout (`bots.route`), not by a project.
      // The scout is named from its status row, which its home brain writes.
      if (scope.kind === "bots") {
        let botId: string | null = null;
        try {
          botId = options.bots?.list().bots.find((bot) => bot.status?.sessionId === sessionId)?.id ?? null;
        } catch {
          // An unreadable registry only leaves the scout unnamed.
        }
        return { found: true, scope: { kind: "bots", botId } };
      }
      const record = projectRegistry.list().find((entry) => entry.projectId === scope.projectId);
      // Archived only when the project is already running here: never a boot.
      // A failed read leaves `archived` out, so the other machine keeps its copy.
      const archivedReadFailed = (error: unknown) => {
        machineProjectLogger.warn("chats.locate_archived_read_failed", { sessionId, error: error instanceof Error ? error.message : String(error) });
        return null;
      };
      const booted = await scopeRegistry.getIfBooted(scope.projectId)?.catch(archivedReadFailed);
      const summary = await booted?.runtime?.agentChatService?.getSessionSummary?.(sessionId).catch(archivedReadFailed);
      return {
        found: true,
        ...(summary?.archivedAt ? { archived: true } : {}),
        scope: { kind: "project", projectId: scope.projectId, name: record?.displayName ?? null, rootPath: record?.rootPath ?? null },
      };
    }

    /**
     * `displayName` on `projects.add` / `projects.clone`: the name ADE shows,
     * set without moving the folder (its project id and lanes stay). With an
     * origin it is also the account's shared name for the repository
     * (`project.name` in the account settings store), so every machine of the
     * account shows it; with none, it is this machine's only.
     */
    const withRequestedDisplayName = (record: ProjectRecord, name: ProjectRecordNamedValue | null): ProjectRecord => {
      if (!name) return record;
      const renamed = projectRegistry.setDisplayName(record.projectId, name.name);
      projectRecords?.writeName(renamed ?? record, name);
      // No registry row left to rename: the answer still names what was asked.
      return renamed ? { ...record, ...renamed } : { ...record, displayName: name.name };
    };

    if (method === "projects.list") {
      const records = projectRegistry.list();
      const [decorated, presence] = await Promise.all([
        decorateProjectListWithIcons(records, undefined, undefined, projectRecords),
        readProjectFolderPresence(records),
      ]);
      // Read once for the whole list (`publicProjectRecord`).
      const accountUserId = records.some((record) => record.accountProjectId)
        ? getMachineAccountStores(machineProjectLogger).accountUserId()
        : null;
      // Additive: older callers ignore `exists`, `isMain`, `holdsCto`,
      // `accountProjectId` and `githubRepoId`, and an unknown answer is left out.
      return withMainFolders(decorated, accountUserId).map((record, index) => {
        const linked = publicProjectRecord(record, accountUserId);
        const sharedName = projectRecords?.name(record) ?? null;
        const named = sharedName ? { ...linked, displayName: sharedName } : linked;
        return presence[index] === undefined ? named : { ...named, exists: presence[index] };
      });
    }

    if (method === "projects.accountList") {
      // The account's projects as this machine last read them (after a
      // heartbeat that saw a change). Only the signed-in account's list; an
      // account switch answers `not_loaded` until the new list is read.
      const accountUserId = getMachineAccountStores(machineProjectLogger).accountUserId();
      return readAccountProjectListForRpc(path.dirname(projectRegistry.path), accountUserId);
    }

    if (method === "projects.add") {
      const rootPath =
        typeof params.rootPath === "string" ? params.rootPath.trim() : "";
      if (!rootPath) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "projects.add requires rootPath.",
        );
      }
      // A scout's own folder is no project: its id routes to the bots scope
      // (`routeBotsScopeCall`), and nothing is registered, listed or synced.
      const botsStateRoot = options.botsScopeRuntime?.stateRoot ?? null;
      if (botsStateRoot && isBotsScopeRoot(rootPath, botsStateRoot)) {
        return { projectId: BOTS_SCOPE_PROJECT_ID, rootPath: botsStateRoot, displayName: BRAND.BOTS_NAME };
      }
      const requestedName = readRequestedProjectDisplayName(params);
      const added = withRequestedDisplayName(projectRegistry.add(rootPath, readProjectRegistrationIntent(params)), requestedName);
      // A caller that only needs the project id (the desktop opening a project)
      // asks for no icon: resolving one starts a worker process, and a cold one
      // held every project open for up to its 750 ms budget. Every other
      // caller, and every older client, still gets the icon.
      if (params.withoutIcon === true) return publicProjectRecord({ ...added, icon: EMPTY_PROJECT_ICON });
      return publicProjectRecord(await decorateProjectWithIcon(added, projectRecords));
    }

    // Puts this computer's project on the signed-in account, by folder or by
    // project id (`daex projects add <path|id> --account`). An agent may do
    // it: the account server decides and the add is idempotent. Registers the
    // folder first, as `projects.add` does, so a path not yet a project works.
    if (method === "projects.addToAccount") {
      const projectId = readProjectId(params) ?? readOptionalString(params.target);
      const rootPath = readOptionalString(params.rootPath);
      const known = projectId ? projectRegistry.get(projectId) : null;
      const folder = known?.rootPath ?? rootPath;
      if (!folder) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          projectId ? `No project ${projectId} on this computer.` : "projects.addToAccount requires rootPath or projectId.",
        );
      }
      // A project already registered keeps its record as it is (its place in
      // the project list included); only a new folder is registered here.
      const record = known
        ?? projectRegistry.findByRootPath(folder)
        ?? projectRegistry.add(folder, { catalogVisibility: "recent", registrationSource: "cli-explicit" });
      const answer = await addRegisteredProjectToAccount(record);
      if (!answer.ok) throw new JsonRpcError(JsonRpcErrorCode.invalidRequest, answer.message, { code: answer.code });
      return answer;
    }

    if (method === "projects.setCatalogVisibility") {
      const rootPath =
        typeof params.rootPath === "string" ? params.rootPath.trim() : "";
      if (!rootPath) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "projects.setCatalogVisibility requires rootPath.",
        );
      }
      const registration = readProjectRegistrationIntent(params);
      const project = projectRegistry.setCatalogVisibilityByRootPath(
        rootPath,
        registration.catalogVisibility,
        registration.registrationSource,
      );
      return project ? publicProjectRecord(await decorateProjectWithIcon(project, projectRecords)) : null;
    }

    if (method === "projects.remove") {
      const projectId = readProjectId(params);
      if (!projectId) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "projects.remove requires projectId.",
        );
      }
      return { removed: await removeProject(projectId) };
    }

    // The state of this machine's copy of a project, for the remove dialog:
    // changes, unpushed commits, stashes and what runs in it. Read-only, the
    // same reach as `projects.getWorkSummary`.
    if (method === "projects.inspectRemoval") {
      const projectId = readProjectId(params);
      if (!projectId || !projectRegistry.get(projectId)) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "projects.inspectRemoval requires a registered projectId.");
      }
      return await projectCopyRemoval.inspect(projectId);
    }

    // One copy's size on this machine (Settings › Projects). Read-only, and
    // measured with the project closed: opening it would start its services
    // (PR polling, auto-pull) and mark it used.
    if (method === "projects.copySize") {
      const projectId = readProjectId(params);
      const rootPath = projectId ? projectRegistry.get(projectId)?.rootPath : null;
      if (!rootPath) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "projects.copySize requires a registered projectId.");
      }
      return await measureProjectCopySize(rootPath);
    }

    // Removes this machine's entry for a project and, when asked, its folder.
    // Deleting files is the person's act: an agent (a chat-bound caller) never
    // reaches it, nor anything below the cto role. Another machine reaches it
    // only over the runtime channel, which the sync host opens only to a
    // computer of the same account with host rights (runtimeHostGranted).
    if (method === "projects.removeCopy") {
      if (!callerHasRoleAtLeast(callerRole(), "cto") || callerIdentityIsAgent(callerIdentity())) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          "Removing a project is up to the person: use Remove project in DAEX.",
        );
      }
      const projectId = readProjectId(params);
      if (!projectId) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "projects.removeCopy requires projectId.");
      }
      const deleteFolder = params.deleteFolder === true;
      const stateToken = readOptionalString(params.stateToken) ?? null;
      if (deleteFolder && !stateToken) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "projects.removeCopy with deleteFolder requires stateToken.");
      }
      return await projectCopyRemoval.remove(
        projectId,
        { deleteFolder, stateToken, acceptWork: params.acceptWork === true },
        params.folderMode === "caller" ? "caller" : "delete",
      );
    }

    // "Use for new lanes": which folder of a project new lanes on this
    // computer use. A person's choice, like Remove project: no agent, nothing
    // below the cto role. Another computer reaches it over the runtime
    // channel (same account, host rights), the phone as a sync command.
    if (method === "projects.setMainCheckout") {
      if (!callerHasRoleAtLeast(callerRole(), "cto") || callerIdentityIsAgent(callerIdentity())) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidRequest,
          "Choosing the folder for new lanes is up to the person: use Location in DAEX.",
        );
      }
      const checkoutId = readProjectId(params) ?? readOptionalString(params.checkoutId);
      if (!checkoutId) {
        throw new JsonRpcError(JsonRpcErrorCode.invalidParams, "projects.setMainCheckout requires checkoutId.");
      }
      return await setAccountProjectMainCheckout(checkoutId);
    }

    if (method === "projects.pruneMissing") {
      // Removes registry entries whose folder is confirmed gone. Never a
      // folder: a folder that could not be checked (no permission, a slow
      // drive, a drive that is not plugged in) is kept.
      // Never from the cached answer: a folder that came back since the last
      // list must not lose its project (and its identity) to a stale "gone".
      const dryRun = params.dryRun === true;
      const records = projectRegistry.list();
      const presence = await readProjectFolderPresence(records, { fresh: true });
      const missing = records.filter((_record, index) => presence[index] === false);
      const removed: typeof missing = [];
      for (const record of missing) {
        if (!dryRun) {
          // Checked again right before it goes: the sweep above may be seconds old.
          const [stillGone] = await readProjectFolderPresence([record], { fresh: true });
          if (stillGone !== false) continue;
          await removeProject(record.projectId);
        }
        removed.push(record);
      }
      return {
        dryRun,
        removed: removed.map((record) => ({ projectId: record.projectId, displayName: record.displayName, rootPath: record.rootPath })),
        kept: records.length - removed.length,
      };
    }

    if (method === "projects.touch") {
      const projectId = readProjectId(params);
      if (!projectId) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "projects.touch requires projectId.",
        );
      }
      return publicProjectRecord(projectRegistry.touch(projectId));
    }

    if (method === "projects.checkOpen") {
      // Whether a project may be opened, asked by a client before it reads
      // the project's folder itself (the desktop opens the database in its own
      // process too). Throws the `project_folder_too_slow` refusal; answers
      // `{ ok: true }` otherwise, including for a folder not registered yet.
      const record = findRegisteredProjectRef(projectRegistry, params);
      const refusal = record ? scopeRegistry.openRefusal(record.projectId) : null;
      if (refusal) throw refusal;
      return { ok: true };
    }

    if (method === "projects.retryOpen") {
      // A person asking to open a project again that was refused for freezing
      // this machine's ADE while it opened (`project_folder_too_slow`). Only
      // forgets the refusal; opening it is the caller's next call.
      const record = readRegisteredProjectRef(projectRegistry, params, "projects.retryOpen");
      const outcome = scopeRegistry.retryOpen(record.projectId);
      return {
        projectId: record.projectId,
        displayName: record.displayName,
        rootPath: record.rootPath,
        ...outcome,
      };
    }

    if (method === "projects.setIcon") {
      const project = requireRegisteredProjectForIcon(projectRegistry, params, "projects.setIcon");
      // A refused project's folder is not touched for its icon.
      const iconRefusal = scopeRegistry.openRefusal(project.projectId);
      if (iconRefusal) throw iconRefusal;
      assertProjectFolderPresent(project.rootPath);
      const upload = readProjectIconUpload(params);
      try {
        importProjectIconBytes(project.rootPath, upload.fileName, upload.data);
        forgetProjectIconAnswer(project.rootPath);
      } catch (error) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          `Could not set the project icon: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (projectRecords?.isShared(project)) {
        // The worker shrinks the new icon for the shared record (off this
        // event loop); every machine of the account shows it next.
        let shared = false;
        const icon = await resolveIconBeforeDeadline(
          resolveRemoteProjectIconInWorker,
          project.rootPath,
          ICON_WRITE_RESOLVE_BUDGET_MS,
          { mode: "migrate", onRecordValue: (value) => { shared = projectRecords.writeIcon(project, value ?? null); } },
        );
        const decision = projectRecords.iconDecision(project);
        return shared && decision.use === "record" ? decision.icon : icon;
      }
      // Resolve through the same worker path `projects.list` uses, so the
      // caller gets exactly the icon every other device will see.
      return await resolveIconBeforeDeadline(
        resolveRemoteProjectIconInWorker,
        project.rootPath,
        ICON_WRITE_RESOLVE_BUDGET_MS,
      );
    }

    if (method === "projects.removeIcon") {
      const project = requireRegisteredProjectForIcon(projectRegistry, params, "projects.removeIcon");
      // A refused project's folder is not touched for its icon.
      const iconRefusal = scopeRegistry.openRefusal(project.projectId);
      if (iconRefusal) throw iconRefusal;
      assertProjectFolderPresent(project.rootPath);
      if (projectRecords?.isShared(project)) {
        // Every machine goes back to the icon it detects and drops its own
        // override; the "no icon" value stops one bringing its old one back.
        projectRecords.writeNoIcon(project);
        clearProjectIconOverride(project.rootPath);
        forgetProjectIconAnswer(project.rootPath);
        return await resolveIconBeforeDeadline(
          resolveRemoteProjectIconInWorker,
          project.rootPath,
          ICON_WRITE_RESOLVE_BUDGET_MS,
          { mode: "detected" },
        );
      }
      removeProjectIconOverride(project.rootPath);
      forgetProjectIconAnswer(project.rootPath);
      return await resolveIconBeforeDeadline(
        resolveRemoteProjectIconInWorker,
        project.rootPath,
        ICON_WRITE_RESOLVE_BUDGET_MS,
      );
    }

    if (method === "projects.browseDirectories") {
      return await browseProjectDirectories(readProjectBrowseInput(params));
    }

    if (method === "projects.getDetail") {
      const rootPath = readOptionalString(params.rootPath);
      if (!rootPath) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "projects.getDetail requires rootPath.",
        );
      }
      return await getProjectDetail(rootPath);
    }

    if (method === "projects.getWorkSummary") {
      const rootPath = readOptionalString(params.rootPath);
      if (!rootPath) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "projects.getWorkSummary requires rootPath.",
        );
      }
      return await getProjectWorkSummary(rootPath);
    }

    if (method === "projects.inspectPath") {
      const targetPath = readOptionalString(params.path);
      if (!targetPath) {
        throw new JsonRpcError(
          JsonRpcErrorCode.invalidParams,
          "projects.inspectPath requires path.",
        );
      }
      // Deliberately uncached: desktop main's inspectProjectPathCached is
      // invalidated by lane lifecycle IPC, which never fires in this
      // long-lived daemon. A worktree becomes a lane the moment `lanes.list`
      // next reconciles, so a cache here would keep reporting a path as
      // laneless well after it stopped being so.
      return await inspectProjectPath(targetPath);
    }

    if (method === "projects.getDefaultParentDir") {
      return await defaultParentDir(projectRegistry);
    }

    if (method === "projects.getHandoffStoragePreflight") {
      return await inspectHandoffStorage(params);
    }

    if (method === "projects.create") {
      const result =
        await (await createMachineProjectScaffoldService()).createLocalProject(
          readCreateProjectInput(params),
        );
      return publicProjectRecord(await decorateProjectWithIcon(
        projectRegistry.add(
          result.rootPath,
          readProjectRegistrationIntent(params),
        ),
        projectRecords,
      ));
    }

    if (method === "projects.clone") {
      const input = await readCloneProjectInput(params, () => defaultParentDir(projectRegistry));
      // Checked before the clone: a bad name must not leave a clone behind.
      const requestedName = readRequestedProjectDisplayName(params);
      const result = await cloneIntoFolder(input);
      const record = publicProjectRecord(await decorateProjectWithIcon(
        withRequestedDisplayName(projectRegistry.add(
          result.rootPath,
          readProjectRegistrationIntent(params),
        ), requestedName),
        projectRecords,
      ));
      // `daex projects clone` (and DAEX MCP's projects_clone) adds the project
      // to the account, as the desktop's Add project does. Never fails the
      // clone: signed out, or a refusal, is a note on the result.
      const account = params.addToAccount === true
        ? await addRegisteredProjectToAccount(projectRegistry.get(record.projectId) ?? projectRegistry.add(result.rootPath, readProjectRegistrationIntent(params)))
          .catch((error: unknown): AccountProjectAddAnswer => ({ ok: false, code: "unavailable", message: error instanceof Error ? error.message : String(error) }))
        : null;
      const withAccount = account ? { ...record, account: accountAddSummary(account) } : record;
      // Cloned with the asking computer's one-shot header and no GitHub sign-in here: the asker tells the person.
      return result.githubSignInMissing ? { ...withAccount, githubSignInMissing: true } : withAccount;
    }

    if (method === "projects.listMyGitHubRepos") {
      return await (await createMachineProjectScaffoldService()).listMyGitHubRepos(
        readListMyReposInput(params),
      );
    }

    if (method === "runtimeEvents.subscribe") {
      return await subscribeRuntimeEvents(params);
    }

    if (method === "runtimeEvents.unsubscribe") {
      return unsubscribeRuntimeEvents(params);
    }

    if (method === "runtimeEvents.setPtyDataFilter") {
      return setRuntimeEventPtyDataFilter(params);
    }

    if (method === "appControl.setFrameDemand") {
      return await setAppControlFrameDemand(params);
    }

    if (method === "sync.getStatus") {
      const syncService = await resolveRecoverySyncService(params);
      if (!syncService) return getMachineOnlySyncStatus();
      return await syncService.getStatus({
        includeTransferReadiness: params.includeTransferReadiness === true,
        forceTransferReadiness: params.forceTransferReadiness === true,
        awaitTransferReadiness: params.awaitTransferReadiness === true,
      });
    }

    if (method === "sync.runSelfProbe") {
      const scope = await scopeRegistry.resolveActiveSyncHost();
      const syncService = scope?.runtime.syncService ?? null;
      if (!syncService) {
        return {
          ok: false,
          detail: "Relay self-probe skipped because no active sync host is available.",
        };
      }
      return await syncService.runSelfProbe();
    }

    if (method === "sync.checkReachability") {
      // Status and self-probe from one host: the project that holds the
      // machine's listener and relay, so their facts describe the same thing.
      const hostScope = await scopeRegistry.resolveActiveSyncHost();
      // A viewer beside the projectless lease does not speak for the machine.
      const hostSyncService = machineWideSyncService(hostScope?.runtime.syncService ?? null);
      const syncService = hostSyncService ?? await resolveRecoverySyncService(params);
      return await checkHostReachability({
        getStatus: async () => syncService
          ? await syncService.getStatus({ includeTransferReadiness: false })
          : getMachineOnlySyncStatus(),
        runSelfProbe: hostSyncService ? () => hostSyncService.runSelfProbe() : null,
        accountSignedIn: accountAuthService.getStatus().signedIn === true,
        // Only the machine's own host publishes Tailscale; a recovery service does not.
        ...(hostSyncService?.retryTailscaleServe
          ? { retryTailscaleServe: () => hostSyncService.retryTailscaleServe() }
          : {}),
      });
    }

    if (method === "sync.refreshDiscovery") {
      return await withSyncService(
        (syncService) => syncService.refreshDiscovery(),
        // Discovery is published by a project's sync host. With no project
        // there is nothing to re-publish, so report the machine as it is
        // rather than failing a refresh the user asked for.
        () => getMachineOnlySyncStatus(),
      );
    }

    if (method === "sync.listDevices") {
      return await readSyncService(
        (syncService) => syncService.listDevices(),
        // The machine pairing file is keyed by device id with no listing API,
        // and the runtime state that fills this list comes from a project's
        // device registry. An empty list is the honest answer here.
        () => [],
      );
    }

    if (method === "sync.updateLocalDevice") {
      const name = typeof params.name === "string" ? params.name : undefined;
      const deviceType =
        typeof params.deviceType === "string"
          ? (params.deviceType as SyncPeerDeviceType)
          : undefined;
      return await (
        await getSyncService()
      ).updateLocalDevice({
        ...(name !== undefined ? { name } : {}),
        ...(deviceType !== undefined ? { deviceType } : {}),
      });
    }

    if (method === "sync.connectToBrain") {
      const syncService = await getSyncService();
      return await syncService.connectToBrain(
        omitProjectId(params) as Parameters<
          typeof syncService.connectToBrain
        >[0],
      );
    }

    if (method === "sync.disconnectFromBrain") {
      return await resolveDisconnectSyncService(params).disconnectFromBrain();
    }

    if (method === "sync.forgetDevice") {
      const deviceId =
        typeof params.deviceId === "string" ? params.deviceId : "";
      return await withSyncService(
        (syncService) => syncService.forgetDevice(deviceId),
        (controls) => {
          controls.forgetDevice(deviceId);
          return getMachineOnlySyncStatus();
        },
      );
    }

    if (method === "sync.getTransferReadiness") {
      return await (await getSyncService()).getTransferReadiness();
    }

    if (method === "sync.transferBrainToLocal") {
      return await (await getSyncService()).transferBrainToLocal();
    }

    if (method === "sync.getPin") {
      return await readSyncService(
        (syncService) => ({ pin: syncService.getPin() }),
        (controls) => ({ pin: controls.getPin() }),
      );
    }

    if (method === "sync.setPin") {
      const pin = typeof params.pin === "string" ? params.pin : "";
      return await withSyncService(
        (syncService) => syncService.setPin(pin),
        (controls) => {
          const trimmed = pin.trim();
          if (!MACHINE_PAIRING_PIN_PATTERN.test(trimmed)) {
            throw new JsonRpcError(
              JsonRpcErrorCode.invalidParams,
              "The pairing code must be 6 digits.",
            );
          }
          controls.setPin(trimmed);
          return machineSyncStatusWithPin(trimmed);
        },
      );
    }

    if (method === "sync.generatePin") {
      return await withSyncService(
        (syncService) => syncService.generatePin(),
        (controls) => machineSyncStatusWithPin(controls.generatePin()),
      );
    }

    if (method === "sync.clearPin") {
      return await withSyncService(
        (syncService) => syncService.clearPin(),
        (controls) => {
          controls.clearPin();
          return getMachineOnlySyncStatus();
        },
      );
    }

    if (method === "sync.getRuntimeName") {
      return await readSyncService(
        (syncService) => ({ runtimeName: syncService.getRuntimeName() }),
        // The runtime name is a per-project setting. A machine with no project
        // has none, which is what the projectless snapshot already reports.
        () => ({ runtimeName: null }),
        true,
      );
    }

    if (method === "sync.setRuntimeName") {
      const name = typeof params.name === "string" ? params.name : "";
      return await (await getSyncService()).setRuntimeName(name);
    }

    if (method === "sync.clearRuntimeName") {
      return await (await getSyncService()).clearRuntimeName();
    }

    if (method === "sync.authorizeSshPairing") {
      return await (await getSyncService()).authorizeSshPairing(params);
    }

    if (method === "sync.getDesktopPairingInfo") {
      const syncService = await getSyncService();
      // This daemon socket is the trusted desktop-local surface. The paired
      // command path still consults the descriptor's viewerAllowed=false
      // policy before it can reach the same handler.
      return await syncService.executeRemoteCommand({
        commandId: `local-runtime-${randomUUID()}`,
        action: "sync.getDesktopPairingInfo",
        args: {},
      });
    }

    if (method === "sync.getCloudRelayStatus") {
      return await readSyncService(
        (syncService) => syncService.getCloudRelayStatus(),
        (controls) => controls.getCloudRelayStatus(),
      );
    }

    if (method === "sync.getRequireDpop") {
      return await readSyncService(
        (syncService) => syncService.getRequireDpop(),
        (controls) => controls.getRequireDpop(),
      );
    }

    if (method === "sync.setRequireDpop") {
      const requireDpop = params.requireDpop === true;
      return await withSyncService(
        (syncService) => syncService.setRequireDpop(requireDpop),
        (controls) => controls.setRequireDpop(requireDpop),
      );
    }

    if (method === "sync.setActiveLanePresence") {
      const laneIds = Array.isArray(params.laneIds)
        ? params.laneIds.filter(
            (laneId): laneId is string => typeof laneId === "string",
          )
        : [];
      lanePresence = { laneIds, generation: ++lanePresenceGeneration };
      await applyPendingLanePresence({ throwOnError: true });
      return null;
    }

    if (method === "shutdown") {
      process.nextTick(() => options.onShutdown?.());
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

    if (RUNTIME_METHODS.has(method)) {
      throw new JsonRpcError(
        JsonRpcErrorCode.methodNotFound,
        `Method not found: ${method}`,
      );
    }

    const projectId = readProjectId(params);
    if (!projectId) {
      throw new JsonRpcError(
        JsonRpcErrorCode.invalidParams,
        `Method ${method} requires params.projectId.`,
      );
    }
    if (projectId === MACHINE_SCOPE_PROJECT_ID) return await routeMachineScopeCall(request, params);
    if (projectId === BOTS_SCOPE_PROJECT_ID) return await routeBotsScopeCall(request, params);
    // A call that names the repository it means runs only in a checkout this
    // machine proves is that repository, before anything else reads it.
    assertProjectIsExpectedRepository(projectId, params);
    const foreignCaller = resolveForeignCaller(params);
    const handlerFor = (target: ProjectId): Promise<HandlerEntry> => (
      foreignCaller ? getForeignCallerProjectHandler(target, foreignCaller) : getProjectHandler(target, method)
    );
    let forwardedParams = omitProjectId(omitRemoteCaller(params));
    const parentSlot = childParentSlot(method, forwardedParams);
    // The token a remote caller's child will carry back with its reports.
    let childWakeTokenFromCaller: string | null = null;
    if (parentSlot) {
      const parent = parentSlot.read();
      if (foreignCaller && parent) {
        // A remote caller names its parent by its own machine's id, and may
        // parent a child only to itself: it cannot make a chat here, or
        // another machine's, the one its child reports to and wakes.
        if (parent !== claimField(params, "chatSessionId")) {
          throw new JsonRpcError(
            JsonRpcErrorCode.invalidParams,
            "A chat on another machine can start a child only for itself. Leave the parent unset, or name your own chat.",
          );
        }
        forwardedParams = parentSlot.write(foreignCaller);
        childWakeTokenFromCaller = claimField(params, "wakeToken");
      }
    }
    const actionEnvelope = method === "ade/actions/call" && params.name === "run_ade_action"
      ? safeParams(params.arguments)
      : null;
    const actionDomain = actionEnvelope && typeof actionEnvelope.domain === "string"
      ? actionEnvelope.domain
      : null;
    const actionName = actionEnvelope && typeof actionEnvelope.action === "string"
      ? actionEnvelope.action
      : null;
    const actionArgs = actionEnvelope ? safeParams(actionEnvelope.args) : {};

    // The target project caps a chat this call starts or reconfigures at the
    // calling chat's own level, parent or not (`--no-parent`, `chat update`).
    // A caller in another project is unknown there and would read as `ask`,
    // so record its real level first.
    const reconfiguresChat = actionDomain === "chat" && actionName === "updateSession";
    if (!foreignCaller && (parentSlot || reconfiguresChat)) {
      const callerChat = callerChatSessionId();
      if (callerChat) {
        // A miss only lowers the new chat's ceiling to `ask`; the call goes on.
        await options.crossScopeChats?.rememberLocalCaller(callerChat, { kind: "project", projectId })
          .catch((error) => machineProjectLogger.warn("cross_scope.remember_caller_failed", {
            callerChatSessionId: callerChat,
            projectId,
            error: error instanceof Error ? error.message : String(error),
          }));
      }
    }
    if (
      actionDomain === "chat"
      && (actionName === "readTranscript" || actionName === "readTranscriptPage" || actionName === "readToolOutput")
      && typeof actionArgs.sessionId === "string"
      && actionArgs.sessionId.trim()
    ) {
      const ownerProjectId = await resolveProjectBackedChatOwner(
        actionArgs.sessionId.trim(),
        projectId,
      );
      if (ownerProjectId) {
        const entry = await handlerFor(ownerProjectId);
        return entry.handler({
          ...request,
          params: forwardedParams,
        });
      }
    }
    if (actionDomain === "search" && actionName === "query" && actionEnvelope && !foreignCaller) {
      return aggregateProjectSearch({
        request,
        params,
        preferredProjectId: projectId,
        actionEnvelope,
        queryArgs: actionArgs,
      });
    }

    const jobParam = actionEnvelope && actionDomain && actionName ? params[BACKGROUND_JOB_PARAM] : null;
    if (jobParam != null && actionDomain && actionName && !childWakeTokenFromCaller) {
      const jobId = typeof (jobParam as { id?: unknown }).id === "string"
        ? (jobParam as { id: string }).id.trim()
        : "";
      // Followed by job id: started once for this id, joined by a call sent
      // again. A request that asked to be followed never runs un-followed: a
      // call sent again would then run the action twice.
      if (!jobId || jobId.length > 128) {
        throw new Error("A background job needs an id of 1 to 128 characters.");
      }
      const { [BACKGROUND_JOB_PARAM]: _job, ...jobless } = forwardedParams as Record<string, unknown>;
      const jobEntry = await handlerFor(projectId);
      const outcome = await backgroundActionJobs.run({
        key: `${projectId}\u0000${jobId}`,
        fingerprint: backgroundJobFingerprint(actionDomain, actionName, actionArgs),
        waitMs: Number((jobParam as { waitMs?: unknown }).waitMs) || 0,
        start: () => jobEntry.handler({ ...request, params: jobless as typeof forwardedParams }),
      });
      if (outcome.state === "running") {
        return { ok: true, domain: actionDomain, action: actionName, result: null, backgroundJob: { id: jobId, state: "running" } };
      }
      // The same answer a caller that asked for a conditional result got before.
      return actionEnvelope && params[CONDITIONAL_ACTION_PARAM] === true
        ? conditionalActionResult(outcome.value, params[CONDITIONAL_ACTION_IF_NONE_MATCH_PARAM])
        : outcome.value;
    }

    const entry = await handlerFor(projectId);
    const result = await entry.handler({
      ...request,
      params: forwardedParams,
    });
    if (childWakeTokenFromCaller) {
      const childSessionId = createdChatSessionId(result);
      if (childSessionId) rememberChildWakeToken(childSessionId, childWakeTokenFromCaller);
    }
    if (actionEnvelope && params[CONDITIONAL_ACTION_PARAM] === true) {
      return conditionalActionResult(result, params[CONDITIONAL_ACTION_IF_NONE_MATCH_PARAM]);
    }
    return result;
  }) as JsonRpcHandler & {
    dispose: () => void;
    setNotifier: (notify: JsonRpcNotifier | null) => void;
  };

  handler.dispose = () => {
    disposed = true;
    if (countedAsDesktop || countedAsRemote) {
      // Only a brain whose scopes outlive this connection has memory to give back.
      const sharedScopes = options.scopeRegistry && options.disposeScopesOnDispose !== true ? options.scopeRegistry : null;
      const sources: IdleMemorySources | null = sharedScopes
        ? { listRuntimes: () => (typeof sharedScopes.listReady === "function" ? sharedScopes.listReady() : []).map((scope) => scope.runtime) }
        : null;
      if (countedAsDesktop) {
        countedAsDesktop = false;
        noteUserClientClosed("desktop", sources);
      }
      if (countedAsRemote) {
        countedAsRemote = false;
        noteUserClientClosed("remote", sources);
      }
    }
    for (const subscription of eventSubscriptions.values()) {
      subscription.unsubscribe();
    }
    eventSubscriptions.clear();
    frameDemand.dispose();
    for (const cached of handlers.values()) {
      void cached.then((entry) => entry.handler.dispose?.()).catch(() => {});
    }
    handlers.clear();
    for (const cached of foreignHandlers.values()) {
      void cached.then((entry) => entry.handler.dispose?.()).catch(() => {});
    }
    foreignHandlers.clear();
    void botsScopeHandler?.entry.then((entry) => entry.handler.dispose?.()).catch(() => {});
    botsScopeHandler = null;
    removeScopeDisposeListener?.();
    removeSyncScopeReadyListener?.();
    if (options.disposeScopesOnDispose ?? !options.scopeRegistry) {
      void scopeRegistry.disposeAll();
    }
    if (ownsPersonalChatScope) void personalChatScope.dispose();
    stopGithubTokenSignOut?.();
    stopGithubTokenSignIn();
  };

  handler.setNotifier = (notify: JsonRpcNotifier | null) => {
    notifier = notify;
  };

  return handler;
}

export function createPersonalChatScope(
  options?: ConstructorParameters<typeof PersonalChatScope>[0],
): PersonalChatScope {
  const scope = new PersonalChatScope(options ?? {});
  void scope.warmExisting().catch(() => {
    // The first explicit personal-chat call retries runtime creation and
    // returns the actionable error to the caller.
  });
  return scope;
}

/**
 * The kind of client a caller of `machine.updateAndRestart` is, from the name
 * its connection gave, for a caller that names no known kind of its own.
 */
function updateRequestClientKindFromClientName(name: string | null): UpdateRequestClientKind {
  if (isDesktopClientName(name)) return "desktop";
  if (isRemoteBrainCallerClientName(name)) return "agent";
  if (name === "ade-cli") return "cli";
  return "unknown";
}

/**
 * Who asked for a remote update. The machine name comes from the paired
 * device record the connection authenticated with; the client's own claim
 * counts only when there is none. The client kind comes from the claim when
 * it is a known kind, else from the connection's client name.
 */
function updateRequester(
  claimed: unknown,
  connection: { authenticatedName: string | null; clientName: string | null },
): UpdateRequestedBy {
  const claim = sanitizeUpdateRequestedBy(claimed);
  const machineName = sanitizeMachineName(connection.authenticatedName) ?? claim?.machineName ?? null;
  const clientKind = claim?.clientKind ?? updateRequestClientKindFromClientName(connection.clientName);
  return { ...(machineName ? { machineName } : {}), clientKind };
}
