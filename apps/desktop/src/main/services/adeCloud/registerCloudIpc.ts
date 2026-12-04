import { randomUUID } from "node:crypto";
import { AdeExpectedError } from "../../../shared/expectedError";
import { encodeCodedErrorMessage } from "../../../shared/codedError";
import { hostname } from "node:os";
import path from "node:path";
import { app, BrowserWindow, ipcMain, powerMonitor } from "electron";
import {
  cloudKindLabel,
  cloudMadeByMetadata,
  type CloudAccountState,
  type CloudAgentLimits,
  type CloudComputerStatus,
  type CloudShapeId,
  isCloudInstanceId,
  isPaidPlanId,
  cloudMachineState,
  type CloudCreateProgress,
  type CloudMachineActionArgs,
  type CloudMachineActionKind,
  type CloudMachineActionResult,
  type CloudMachinesResult,
  type CloudOpenCheckoutResult,
  type CloudStatus,
  type CloudInviteRedeemOutcome,
} from "../../../shared/adeCloud";
import { type CloudSignInStatus } from "../../../shared/cloudSignIns";
import type { CloudGitPreflight } from "../../../shared/cloudGitCredential";
import { IPC } from "../../../shared/ipc";
import { isGravityUrl, type CloudMacViewLink, type CloudFreeModelsSeenRequest, type CloudFreeModelsState, type CloudAdProofAnswer, type CloudAdSentRequest, type CloudAdStartedRequest, type CloudSponsoredAdAnswer, type CloudSponsoredAdRequest, type CloudSponsoredHideRequest, type CloudSponsoredSeenRequest, type CloudSponsoredState, type CloudSponsoredRefusal } from "../../../shared/adeCloud";
import type { CloudPhoneState } from "../../../../../account-directory/src/cloud/contract";
import { CloudApiError, cloudSponsoredRefusalOf, createCloudApiClient } from "../../../shared/cloudApiClient";
import { CLOUD_CHAT_MESSAGE_ID_PATTERN, droppedControlsAnswer, type CloudChatSendAnswer } from "../../../shared/adeCloudMachine";
import { isCloudTierId } from "../../../shared/cloudTiers";
import { isCloudPhoneProviderChoice, type CloudPhoneProviderChoiceAnswer } from "../../../shared/cloudPhone";
import { CLOUD_CHAT_MESSAGE_MAX_CHARS, cloudChatMessageSettingsOf, isCloudRefusalCode, type CloudCarriedSignIns, type CloudLaneBackup, type CloudLaunchRecord, type CloudModelCatalog } from "../../../../../account-directory/src/cloud/contract";
import { launchFreeModelVia, type CloudLaunchFreeModelResult, type CloudRemoteSignInStatus } from "../../../shared/accountCloudLaunches";
import { readCloudSignInEnd, type CloudSignInEndList, type CloudSignInSettingRead } from "./cloudSignInEndWarning";
import { setCloudMacViewPictureInPicture } from "./cloudMacViewPage";
import type { CloudSignInEnd } from "../../../shared/cloudSignIns";
import type { CloudAccessIpcAnswer } from "../../../shared/adeCloudMachine";
import type { AdeAccountMachinesResult } from "../../../shared/types/account";
import { getSignedInAccountAccessToken } from "../../../../../ade-cli/src/services/account/accountAuthService";
import {
  getSharedAccountAuthService,
  getSharedAccountDirectoryBaseUrl,
} from "../../../../../ade-cli/src/services/account/sharedAccountAuthService";
import { EncryptedFileCredentialStore } from "../../../../../ade-cli/src/services/credentials/credentialStore";
import { resolveMachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { isTrustedAdeRendererSenderOrWarn } from "../ipc/trustedRendererSender";
import {
  cloudAccessDepsFor,
  cloudAccessEnabled,
  cloudNoProviderSentence,
  cloudVaultFromBridge,
  DESKTOP_CLOUD_TOKEN_WAIT_MS,
  readCloudAccessView,
  getCloudProvider,
  knownCloudProvider,
  readCloudStatus,
  requireCloudProvider,
  watchCloudAccessForSkills,
  type CloudAccessDeps,
} from "./cloudAccess";
import { accountAppConnection, cloudGitPreflight } from "./cloudGitCredential";
import { createCloudMachine, type CloudMachineCreatorDeps } from "./cloudMachineCreator";
import { openCloudApprovalWindow } from "./cloudApprovalWindow";
import { createCloudMachines } from "./cloudMachines";
import { registerCloudLaneBackupIpc } from "./cloudLaneBackupIpc";
import type { CloudProvider } from "./cloudProvider";
import { setCloudAsleepCheck, setCloudRestChanged, setCloudUpdateBlocker, setCloudWakeForUse } from "./cloudWakeHook";
import { startCloudSleepWatch } from "./cloudSleepWatch";
import { setCloudDesktopActions } from "./cloudDesktopActions";
import { CLOUD_STOP_FOLLOWING, copyCloudMachine, moveCloudMachine, type CloudCopyDeps } from "./cloudMachineCopy";
import { reconnectCloudMachine } from "./cloudReconnect";
import { sendToAllWindows } from "./broadcast";
import {
  CLOUD_AGENT_LIMITS_VAULT_KEY,
  createCloudAgentLimitsStore,
  cloudInstanceForMachine,
  wakeCloudMachineForUse,
} from "./cloudSleep";
import { openExternalUrl } from "../shared/externalLinks";
import { getErrorMessage, isRecord } from "../shared/utils";
import { normalizeAppPackageChannel } from "../../../shared/packageChannel";
import { createCloudPendingCreateStore, sweepCloudPendingCreates } from "./cloudPendingCreates";
import { createLaneFollower } from "./cloudLaneFollow";
import { isCloudMacId } from "./cloudComputerRules";
import type { MachineConnector, MachineWakeResult } from "../machines/machineConnector";
import { BRAND } from "../../../shared/brand";

type Logger = {
  info(event: string, meta?: Record<string, unknown>): void;
  warn(event: string, meta?: Record<string, unknown>): void;
};

/**
 * ADE Cloud in Settings and the machine picker.
 *
 * No pin anywhere: cloud access is account-wide (the account vault answers the same
 * on every computer), and making a box acts on the account's cloud machines and the
 * ADE account, never on a lane, chat or another machine. The new box's own
 * actions afterwards go through the machine list like any other computer.
 */

/** Set while the app is up: re-asks ADE Cloud's access after a sign-in or sign-out. */
let recheckCloudAccess: (() => void) | null = null;

/**
 * The ADE account on this computer changed: every window drops what it read
 * for the account before (`accountReader.clear` in the preload), and the
 * server is asked again (every window hears again if the answer moved).
 */
export function cloudAccountChanged(): void {
  sendToAllWindows(IPC.cloudStatusChanged);
  recheckCloudAccess?.();
}

export function registerCloudIpc(args: {
  /** `list` reads the account's pass store for the end warning (`cloudSignInEndWarning.ts`). */
  vaultBridge: Parameters<typeof cloudVaultFromBridge>[0] & { list?: CloudSignInEndList };
  /** The account setting `providerLogins.cloud`, for the end warning's keys (only keys on for ADE Cloud). */
  readCloudSignInSetting?: CloudSignInSettingRead;
  listAccountMachines: () => Promise<AdeAccountMachinesResult>;
  renameMachine: (machineKey: string, name: string) => Promise<unknown>;
  /** Takes a machine off the ADE account (what Delete box does once the box is gone). */
  removeAccountMachine: (machineKey: string) => Promise<unknown>;
  /** Forgets this desktop's saved connections to a machine a move deleted (the remote connection service). */
  forgetMachineConnections?: (machine: { machineKey: string | null; instanceId: string }) => void;
  /** The account's queue is waking this machine for a send from this app: its connections redial as it comes up. */
  noteMachineWakeRequested?: (machineKey: string) => void;
  /** Contract C2: reaches any machine of the account by key (`machines/machineConnector.ts`). */
  machineConnector?: () => MachineConnector | null;
  /** One coarse product fact per finished create (analytics; never the box or the error). */
  recordMachineCreate?: (outcome: "completed" | "partial" | "cancelled" | "failed") => void;
  /** One coarse product fact per box action that worked (analytics; never the box). */
  recordMachineAction?: (action: CloudMachineActionKind | "copy" | "move" | "reconnect" | "push_all_work") => void;
  /** One coarse fact per plan decision (analytics; never an amount). */
  recordPlan?: (outcome: "plan_checkout" | "plan_portal" | "extra_on" | "extra_off" | "free_unlock_card") => void;
  /**
   * A `cloud` action on this computer's brain. Sign-ins for cloud machines
   * run there: a PTY can't start from this process in a packaged app.
   */
  brainAction: (action: string, actionArgs?: Record<string, unknown>) => Promise<unknown>;
  logger: Logger;
}): {
  machineCreatorDeps: CloudMachineCreatorDeps;
  machines: ReturnType<typeof createCloudMachines>;
  copyDeps: CloudCopyDeps;
  client: () => Promise<CloudProvider>;
  /** Contract C2's wake before a pairing (`machines/machineConnector.ts`). */
  wakeForPair: (machineKey: string) => Promise<MachineWakeResult>;
  /**
   * Contract C4 (`cloudGitPreflight`): the account's GitHub sign-in, read
   * only while ADE is signed in, else one unauthenticated visibility read.
   * The lane launch checks it before a computer is made.
   */
  gitPreflight: (originUrl: string | null) => Promise<CloudGitPreflight>;
  /** This app's update track: a computer it makes follows the same one. */
  updateChannel: () => "stable" | "beta" | null;
  /** The account's lane backups of one computer, with no wake (an asleep computer's work check). */
  laneBackups: (machineKey: string) => Promise<CloudLaneBackup[]>;
  /** A plain-text message for a resting DAEX Cloud chat through the account's queue (DAEX Scouts). */
  queueChatMessage: (send: { machineKey: string; chatId: string; messageId: string; text: string }) => Promise<
    | { state: "sent"; messageId: string; wake: { state: "awake" | "waking" | "launching" | "moving"; launchId: string | null } }
    | { state: "refused"; code: string | null; message: string }
    | { state: "unsupported" }
  >;
} {
  const { logger } = args;
  const account = () => getSharedAccountAuthService();
  let machineStore: EncryptedFileCredentialStore | null = null;
  const getMachineStore = () => (machineStore ??= new EncryptedFileCredentialStore({ secretsDir: resolveMachineAdeLayout().secretsDir }));
  const getAccountToken = (options?: { forceRefresh?: boolean }) => getSignedInAccountAccessToken(account(), options);
  const credentials: CloudAccessDeps = cloudAccessDepsFor({
    account,
    directoryBaseUrl: () => getSharedAccountDirectoryBaseUrl(),
    deviceName: () => hostname(),
    runningVersion: () => app.getVersion(),
    logger,
    onDirectoryUnavailable: (error) => logger.warn("cloud.account_directory_unavailable", { error: getErrorMessage(error) }),
    tokenWaitMs: DESKTOP_CLOUD_TOKEN_WAIT_MS,
  });
  const directoryBaseUrl = credentials.directoryBaseUrl;

  // The one answer that decides whether ADE Cloud exists in this app. No poll:
  // asked when a window opens or takes focus, and on a sign-in or sign-out;
  // its cache keeps that to the server at most every 10 minutes.
  let lastAccess: boolean | null = null;
  // The end warning's fact (`cloudSignInEndWarning.ts`), from the local pass store, only
  // while ADE Cloud is on. A window asks on open and on focus, so one answer
  // serves a minute; a pass write here (an approve, a remove) drops it at once.
  const SIGN_IN_END_FRESH_MS = 60_000;
  let signInEndMemo: { at: number; value: CloudSignInEnd | null } | null = null;
  const readAccess = async (): Promise<boolean> => {
    const enabled = await cloudAccessEnabled(credentials).catch((error: unknown) => {
      logger.warn("cloud.access_read_failed", { error: getErrorMessage(error) });
      return false;
    });
    if (lastAccess !== null && lastAccess !== enabled) sendToAllWindows(IPC.cloudStatusChanged);
    lastAccess = enabled;
    return enabled;
  };
  recheckCloudAccess = () => void readAccess();
  watchCloudAccessForSkills(credentials);

  const pendingCreates = createCloudPendingCreateStore(getMachineStore, logger);
  // Read now, before any create of this session can add to it.
  const leftoverCreates = pendingCreates.list();
  // Off the boot path: delete any machine a quit left half-made.
  const startupTimer = setTimeout(() => {
    // Which machines are cloud computers, so wake and rest work before anyone
    // opens the Connections pane. Nothing is read without ADE Cloud access.
    void machines.loadKnownMachines();
    void (async () => {
      if (!leftoverCreates.length) return;
      const provider = await getCloudProvider(credentials);
      if (provider) await sweepCloudPendingCreates(provider, leftoverCreates, pendingCreates, logger);
    })().catch((error: unknown) => logger.warn("cloud.startup_check_failed", { error: getErrorMessage(error) }));
  }, STARTUP_CHECK_DELAY_MS);
  startupTimer.unref?.();

  // Sign-ins for cloud machines (cloudSignInActions.ts): kept in the
  // account vault, which each cloud computer's brain reads, and run on this
  // computer's brain. Account-wide, so no pin: the brain here is the one with this browser.
  const cloudSignIn = async (action: string, actionArgs?: Record<string, unknown>): Promise<CloudSignInStatus> => {
    const status = await args.brainAction(action, actionArgs) as CloudSignInStatus;
    // Every window shows the card; the one that acted already has the answer.
    if (action !== "cloud_sign_in_status") {
      signInEndMemo = null;
      sendToAllWindows(IPC.cloudSignInChanged);
    }
    return status;
  };
  const shortString = (value: unknown): string | null =>
    (typeof value === "string" && value.length <= 320 ? value : null);
  const cloudSignInHandlers: Array<[string, string, (arg: Record<string, unknown> | undefined) => Record<string, unknown> | undefined]> = [
    [IPC.cloudSignInStatus, "cloud_sign_in_status", () => undefined],
    // Only short strings pass; the action checks the email shape and that a
    // Renew names a pass of this account.
    [IPC.cloudSignInClaudeStart, "cloud_sign_in_start", (arg) => ({
      forEmail: shortString(arg?.forEmail),
      renewKey: shortString(arg?.renewKey),
      labelEmail: shortString(arg?.labelEmail),
    })],
    [IPC.cloudSignInClaudeCode, "cloud_sign_in_code", (arg) => ({ code: typeof arg?.code === "string" ? arg.code : "" })],
    [IPC.cloudSignInClaudeKeep, "cloud_sign_in_keep", () => undefined],
    [IPC.cloudSignInClaudeCancel, "cloud_sign_in_cancel", () => undefined],
    [IPC.cloudSignInSaveKey, "cloud_sign_in_save_key", (arg) => ({ id: arg?.id, key: arg?.key })],
    [IPC.cloudSignInRemove, "cloud_sign_in_remove", (arg) => ({ id: arg?.id })],
  ];
  // C4: the account's GitHub sign-in (no pin), else one unauthenticated visibility read.
  const gitPreflight = (originUrl: string | null): Promise<CloudGitPreflight> =>
    cloudGitPreflight({
      vault: (key) => (credentials.signedIn() ? cloudVaultFromBridge(args.vaultBridge, key) : null),
      // The account's GitHub App sign-in also lets the new computer's git clone.
      accountApp: () => accountAppConnection({
        baseUrl: directoryBaseUrl() || null,
        accessToken: async (options) => (credentials.signedIn() ? await getAccountToken(options) : null),
        logger,
      }),
    }, originUrl);
  // The same check as a published call (`window.ade.cloud.gitPreflight`). The
  // launch runs it itself; no renderer surface calls it yet.
  ipcMain.handle(IPC.cloudGitPreflight, async (event, arg?: { originUrl?: unknown }): Promise<CloudGitPreflight | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudGitPreflight)) return null;
    const originUrl = typeof arg?.originUrl === "string" && arg.originUrl.length <= 2_048 ? arg.originUrl : null;
    return await gitPreflight(originUrl);
  });
  // The code from a provider's sign-in page (Claude's pasted code) for the
  // sign-in job of one ADE Cloud computer: the account server runs it on that
  // computer (`POST /cloud/instances/:id/sign-ins/:job/code`), so it never
  // goes to this window's machine and needs no connection to the computer.
  ipcMain.handle(IPC.cloudLaunchSignInCode, async (event, arg?: { instanceId?: unknown; jobId?: unknown; code?: unknown }): Promise<CloudRemoteSignInStatus> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudLaunchSignInCode)) throw new Error(`${BRAND.NAME} can't do that from here.`);
    const instanceId = typeof arg?.instanceId === "string" ? arg.instanceId.trim() : "";
    const jobId = typeof arg?.jobId === "string" ? arg.jobId.trim() : "";
    const code = typeof arg?.code === "string" ? arg.code.trim() : "";
    if (!instanceId || !jobId || !code) throw new Error("A sign-in code needs its computer, its sign-in and the code.");
    const baseUrl = directoryBaseUrl();
    if (!baseUrl) throw new Error(`${BRAND.NAME}'s account service isn't set up on this computer.`);
    return await createCloudApiClient({ baseUrl, accessToken: getAccountToken }).sendSignInCode(instanceId, jobId, code);
  });
  // "Start with a free model instead" on a launch waiting in its sign-in step:
  // the account server moves the chat to DAEX Free Models and the launch's
  // computer starts it. Account level, by the launch id: no pin.
  ipcMain.handle(IPC.cloudLaunchFreeModel, async (event, arg?: { launchId?: unknown }): Promise<CloudLaunchFreeModelResult> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudLaunchFreeModel)) throw new Error(`${BRAND.NAME} can't do that from here.`);
    const launchId = typeof arg?.launchId === "string" ? arg.launchId.trim() : "";
    if (!launchId || launchId.length > 80) throw new Error(`${BRAND.NAME} doesn't know that start.`);
    const baseUrl = directoryBaseUrl();
    if (!baseUrl) throw new Error(`${BRAND.NAME}'s account service isn't set up on this computer.`);
    return await launchFreeModelVia(createCloudApiClient({ baseUrl, accessToken: getAccountToken }), launchId);
  });
  // A message for an existing ADE Cloud chat whose computer is asleep or gone:
  // the account server queues it, wakes the computer (or starts a launch that
  // continues the chat in the same row), and the computer sends it. Account
  // level, by the chat's machine key: no pin, and nothing goes to this
  // window's machine.
  const accountApi = () => {
    const baseUrl = directoryBaseUrl();
    if (!baseUrl) throw new AdeExpectedError(`${BRAND.NAME}'s account service isn't set up on this computer.`, "environment");
    return createCloudApiClient({ baseUrl, accessToken: getAccountToken });
  };
  // Sponsored cards on Free-plan ADE Cloud chats (`gravity.ts`). Account level,
  // so no pin: the server checks the plan, the answer, and that the chat's
  // computer is one of this account's ADE Cloud computers. The renderer only
  // shows what the server returns.
  ipcMain.handle(IPC.cloudSponsoredConsent, async (event, arg: { consent?: unknown; confirmed?: unknown; noticeSeen?: unknown }): Promise<CloudSponsoredState | CloudSponsoredRefusal | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudSponsoredConsent)) return null;
    if (arg?.consent !== "granted" && arg?.consent !== "declined" && arg?.consent !== "notice") throw new AdeExpectedError("Pick yes or no.", "user");
    let state: CloudSponsoredState;
    try {
      state = await accountApi().setSponsoredConsent(arg.consent, arg.confirmed === true, arg.noticeSeen === true);
    } catch (error) {
      const refusal = cloudSponsoredRefusalOf(error);
      if (!refusal) throw error;
      logger.info("cloud.sponsored_consent_refused", { code: error instanceof CloudApiError ? error.code : null });
      return refusal;
    }
    logger.info("cloud.sponsored_consent", { consent: arg.consent, noticeSeen: arg.noticeSeen === true });
    sendToAllWindows(IPC.cloudStatusChanged);
    return state;
  });
  ipcMain.handle(IPC.cloudSponsoredSeen, async (event, arg: CloudSponsoredSeenRequest | undefined): Promise<void> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudSponsoredSeen)) return;
    if (!arg || typeof arg.instanceId !== "string") return;
    try {
      await accountApi().sponsoredSeen(arg);
    } catch (error) {
      logger.info("cloud.sponsored_seen_failed", { error: getErrorMessage(error) });
    }
  });
  // The account's cloud iPhone through the account server, for a pane whose
  // chat's computer can't answer: the phone is the account's, so no pin.
  ipcMain.handle(IPC.cloudPhoneAccountState, async (event): Promise<CloudPhoneState | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudPhoneAccountState)) return null;
    return await accountApi().phoneState();
  });
  ipcMain.handle(IPC.cloudPhoneAccountStop, async (event, arg: { phoneId?: unknown } | undefined): Promise<{ stopped: boolean }> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudPhoneAccountStop)) return { stopped: false };
    const phoneId = typeof arg?.phoneId === "string" && arg.phoneId.length <= 128 ? arg.phoneId : undefined;
    const answer = await accountApi().phoneStop(phoneId);
    logger.info("cloud.phone_account_stop", { stopped: answer.stopped });
    return answer;
  });
  // A hidden card, for the formats' A/B test: an account call, no machine pin.
  ipcMain.handle(IPC.cloudSponsoredHide, async (event, arg: CloudSponsoredHideRequest | undefined): Promise<void> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudSponsoredHide)) return;
    if (!arg || typeof arg.chatId !== "string" || typeof arg.turnId !== "string") return;
    try {
      await accountApi().sponsoredHide({ chatId: arg.chatId, turnId: arg.turnId });
    } catch (error) {
      logger.info("cloud.sponsored_hide_failed", { error: getErrorMessage(error) });
    }
  });
  ipcMain.handle(IPC.cloudSponsoredAd, async (event, arg: CloudSponsoredAdRequest | undefined): Promise<CloudSponsoredAdAnswer> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudSponsoredAd)) return { ad: null, reason: "unavailable" };
    // A chat on the person's own machine (an ADE Free Models chat there) asks with no ADE Cloud computer (null).
    if (!arg || (arg.instanceId !== null && typeof arg.instanceId !== "string") || (arg.phoneId != null && typeof arg.phoneId !== "string") || typeof arg.chatId !== "string" || typeof arg.turnId !== "string") {
      return { ad: null, reason: "unavailable" };
    }
    try {
      return await accountApi().sponsoredAd(arg);
    } catch (error) {
      logger.info("cloud.sponsored_ad_failed", { error: getErrorMessage(error) });
      return { ad: null, reason: "unavailable" };
    }
  });
  // Pricing v3's proof that a person sent a message in a chat on one of the
  // account's cloud computers or holding its iPhone. Account level, so no pin:
  // the renderer names the chat's own computer (`instanceId`) and the server
  // checks it is the caller's. Never thrown: a refusal is "not counted".
  // Pricing v3's proof that a person pressed Start, Wake or Try again on one
  // of the account's cloud computers, before the start. Only the app's own
  // window can send it: it is an IPC handler, not a runtime action, so no CLI,
  // agent shell, automation or DAEX MCP client reaches it. Account level, no
  // pin. Never thrown: a refusal is "not counted", and the start goes on.
  ipcMain.handle(IPC.cloudSponsoredStarted, async (event, arg: CloudAdStartedRequest | undefined): Promise<CloudAdProofAnswer> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudSponsoredStarted)) return { counted: false };
    if (!arg || typeof arg.instanceId !== "string" || !arg.instanceId || typeof arg.startId !== "string" || !arg.startId) return { counted: false };
    try {
      return await accountApi().sponsoredStarted({ instanceId: arg.instanceId, startId: arg.startId });
    } catch (error) {
      // A lost proof prices the start without ads until the first message: a warn, so Sentry sees it.
      logger.warn("cloud.sponsored_started_failed", { error: getErrorMessage(error) });
      return { counted: false };
    }
  });
  ipcMain.handle(IPC.cloudSponsoredSent, async (event, arg: CloudAdSentRequest | undefined): Promise<CloudAdProofAnswer> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudSponsoredSent)) return { counted: false };
    if (
      !arg
      || (arg.instanceId !== null && typeof arg.instanceId !== "string")
      || (arg.phoneId != null && typeof arg.phoneId !== "string")
      || typeof arg.chatId !== "string" || !arg.chatId
      || typeof arg.messageId !== "string" || !arg.messageId
      || (!arg.instanceId && !arg.phoneId)
    ) {
      return { counted: false };
    }
    try {
      return await accountApi().sponsoredSent({
        instanceId: arg.instanceId,
        ...(arg.phoneId ? { phoneId: arg.phoneId } : {}),
        chatId: arg.chatId,
        messageId: arg.messageId,
      });
    } catch (error) {
      // A lost proof prices the computer without ads: a warn, so Sentry sees it (rate-limited by the log bridge).
      logger.warn("cloud.sponsored_sent_failed", { error: getErrorMessage(error) });
      return { counted: false };
    }
  });
  // ADE Free Models (`freeModels.ts`): account level, so no pin. The chat may
  // run on any machine; the server checks the answer, the country, and that
  // someone has the chat open before it serves a request.
  ipcMain.handle(IPC.cloudFreeModelsConsent, async (event, arg: { consent?: unknown; termsVersion?: unknown } | undefined): Promise<CloudFreeModelsState | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudFreeModelsConsent)) return null;
    if (arg?.consent !== "granted" && arg?.consent !== "declined") throw new AdeExpectedError("Pick yes or no.", "user");
    // The version of the sheet's text the renderer showed; absent when it showed none.
    const raw = arg.termsVersion;
    const termsVersion = typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0 ? raw : undefined;
    const state = await accountApi().freeModelsConsent(arg.consent, termsVersion);
    logger.info("cloud.free_models_consent", { consent: arg.consent });
    sendToAllWindows(IPC.cloudStatusChanged);
    return state;
  });
  ipcMain.handle(IPC.cloudFreeModelsSeen, async (event, arg: CloudFreeModelsSeenRequest | undefined): Promise<boolean> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudFreeModelsSeen)) return false;
    if (!arg || typeof arg.chatId !== "string" || !arg.chatId.trim() || !arg.device || typeof arg.device !== "object") return false;
    try {
      await accountApi().freeModelsSeen({ chatId: arg.chatId, device: arg.device });
      return true;
    } catch (error) {
      logger.info("cloud.free_models_seen_failed", { error: getErrorMessage(error) });
      return false;
    }
  });
  // The page may not reach outside hosts (`rendererCsp.ts`), so its card's view
  // link goes from here: only one of Gravity's own links, once per card. A
  // second window asking while the first report runs gets that report's answer.
  const viewedAds = new Map<string, Promise<boolean>>();
  const sendView = async (impUrl: string): Promise<boolean> => {
    try {
      // Gravity counts the view on its own host; a redirect elsewhere is never followed from this machine.
      const response = await fetch(impUrl, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(10_000) });
      // A manual redirect reads as status 0 or 3xx: Gravity got the view. A server error or "too many" may be sent again.
      if (response.status >= 500 || response.status === 429) throw new Error(`Gravity answered ${response.status}`);
      return true;
    } catch (error) {
      // Not delivered: a later look at the card sends it again.
      viewedAds.delete(impUrl);
      logger.info("cloud.sponsored_viewed_failed", { error: getErrorMessage(error) });
      return false;
    }
  };
  ipcMain.handle(IPC.cloudSponsoredViewed, async (event, arg: { impUrl?: unknown } | undefined): Promise<boolean> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudSponsoredViewed)) return false;
    const impUrl = arg?.impUrl;
    if (!isGravityUrl(impUrl)) return false;
    const known = viewedAds.get(impUrl);
    if (known) return known;
    const report = sendView(impUrl);
    viewedAds.set(impUrl, report);
    if (viewedAds.size > 500) viewedAds.delete(viewedAds.keys().next().value as string);
    return report;
  });
  // A lane's saved work (`laneBackups.ts`): read with no wake and no hours, account level.
  registerCloudLaneBackupIpc({ accountApi, logger });
  ipcMain.handle(IPC.cloudChatMessageSend, async (event, arg?: Record<string, unknown>): Promise<CloudChatSendAnswer> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudChatMessageSend)) throw new Error(`${BRAND.NAME} can't do that from here.`);
    const text = (value: unknown, max: number) => (typeof value === "string" && value.trim() && value.length <= max ? value : null);
    const machineKey = text(arg?.machineKey, 256)?.trim() ?? null;
    const chatId = text(arg?.chatId, 256)?.trim() ?? null;
    const messageId = typeof arg?.messageId === "string" && CLOUD_CHAT_MESSAGE_ID_PATTERN.test(arg.messageId) ? arg.messageId : null;
    const body = text(arg?.text, CLOUD_CHAT_MESSAGE_MAX_CHARS);
    if (!machineKey || !chatId || !messageId || !body) throw new AdeExpectedError("A message needs its chat and some text.", "user");
    const provider = text(arg?.provider, 64);
    const modelId = text(arg?.modelId, 256);
    const settings = cloudChatMessageSettingsOf(arg?.settings);
    const sizeId = isCloudTierId(arg?.sizeId) ? arg.sizeId : null;
    try {
      const api = accountApi();
      const result = await api.sendChatMessage(machineKey, chatId, {
        messageId,
        text: body,
        ...(provider ? { provider } : {}),
        ...(modelId ? { modelId } : {}),
        ...(settings ? { settings } : {}),
        ...(sizeId ? { sizeId } : {}),
      });
      const dropped = await droppedControlsAnswer(api, { machineKey, chatId, messageId, settings }, result, (event, meta) => logger.warn(event, meta));
      if (dropped) return dropped;
      logger.info("cloud.chat_message_sent", { wake: result.wake.state });
      // This computer wakes (or is up) for the message: the chat's link comes
      // back as it does, not after the asleep recheck. A launch or a move goes
      // to another computer.
      if (result.wake.state === "waking" || result.wake.state === "awake") args.noteMachineWakeRequested?.(machineKey);
      if (result.wake.state !== "awake") sendToAllWindows(IPC.cloudStatusChanged);
      return { state: "sent", messageId: result.message.messageId, wake: { state: result.wake.state, launchId: result.wake.launchId ?? null } };
    } catch (error) {
      if (error instanceof CloudApiError) {
        // No queue on this server, or a computer that can't drain it: the caller wakes, then sends.
        if ((error.status === 404 && error.code === "not_found") || error.code === "update_needed") return { state: "unsupported" };
        if (isCloudRefusalCode(error.code) || error.status === 400 || error.status === 409 || error.status === 429) {
          logger.info("cloud.chat_message_refused", { code: error.code });
          return { state: "refused", code: error.code || null, message: error.message };
        }
      }
      throw error;
    }
  });
  // The record of a launch the queue started (`wake.state: "launching"`), read
  // by the chat's setup card. Account level, by its id: no pin.
  ipcMain.handle(IPC.cloudServerLaunchStatus, async (event, arg?: { launchId?: unknown }): Promise<CloudLaunchRecord | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudServerLaunchStatus)) return null;
    const launchId = typeof arg?.launchId === "string" ? arg.launchId.trim() : "";
    if (!launchId || launchId.length > 64) return null;
    try {
      return await accountApi().launchStatus(launchId);
    } catch (error) {
      if (error instanceof CloudApiError && error.status === 404) return null;
      throw error;
    }
  });
  // Which provider sign-ins the account carries to ADE Cloud (key names only),
  // for a picker that must say truthfully whether a send works. Null when the
  // server or the vault didn't say.
  ipcMain.handle(IPC.cloudCarriedSignIns, async (event): Promise<CloudCarriedSignIns | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudCarriedSignIns)) return null;
    const answer = await accountApi().accountSignIns().catch((error: unknown) => {
      logger.warn("cloud.carried_sign_ins_failed", { error: getErrorMessage(error) });
      return null;
    });
    return answer?.carried ?? null;
  });
  // The models a chat on ADE Cloud can run, for the composer's picker while
  // ADE Cloud is the destination: no computer of the person's own needs to be
  // online. The same list for every account, so no pin.
  ipcMain.handle(IPC.cloudModelCatalog, async (event): Promise<CloudModelCatalog | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudModelCatalog)) return null;
    return await accountApi().modelCatalog();
  });
  for (const [channel, action, toArgs] of cloudSignInHandlers) {
    ipcMain.handle(channel, async (event, arg?: Record<string, unknown>): Promise<CloudSignInStatus | null> => {
      if (!isTrustedAdeRendererSenderOrWarn(event, logger, channel)) return null;
      return await cloudSignIn(action, toArgs(arg));
    });
  }

  const machineCreatorDeps: CloudMachineCreatorDeps = {
    client: () => requireCloudProvider(credentials),
    getAccountToken,
    directoryBaseUrl,
    listAccountMachines: args.listAccountMachines,
    renameMachine: args.renameMachine,
    approveInWindow: (window) => openCloudApprovalWindow(window, logger),
    minAdeVersion: releasedAdeVersion,
    pendingCreates,
    logger,
  };

  const agentLimits = createCloudAgentLimitsStore({
    vault: () => (credentials.signedIn() ? cloudVaultFromBridge(args.vaultBridge, CLOUD_AGENT_LIMITS_VAULT_KEY) : null),
    machineStore: getMachineStore,
    accountApi: () => (credentials.signedIn() && directoryBaseUrl() ? accountApi() : null),
    logger,
  });

  const savedClient = () => getCloudProvider(credentials);


  // Contract C3: a lane follows its computer (cloudLaneFollow.ts). It reads
  // nothing of its own: every good read of the account's computers reaches it.
  let readMachinesNow: () => Promise<boolean> = async () => false;
  const laneFollower = createLaneFollower({
    readNow: () => readMachinesNow(),
    connector: () => args.machineConnector?.() ?? null,
    forgetMachine: (machine) => args.forgetMachineConnections?.(machine),
    statePath: path.join(app.getPath("userData"), "cloud-lane-computers.json"),
    emit: (move) => sendToAllWindows(IPC.cloudLaneMoved, move),
    logger,
  });
  const machines = createCloudMachines({
    whyNoClient: () => cloudNoProviderSentence(credentials),
    client: savedClient,
    // A miss refreshes the known computers only on a known yes to access.
    knownClient: () => knownCloudProvider(credentials),
    removeAccountMachine: args.removeAccountMachine,
    onInstancesRead: (instances, unconfirmed) => laneFollower.note(instances, unconfirmed),
    accountId: () => credentials.accountId(),
    // A computer made or deleted elsewhere (another device, the server's own
    // cleanup): this computer's saved connections to one that is gone go, and
    // every window reads the list again (the dashboard, the machine lists).
    onMachinesChanged: ({ gone }) => {
      for (const machine of gone) {
        try {
          args.forgetMachineConnections?.(machine);
        } catch (error) {
          logger.warn("cloud.gone_machine_forget_failed", { instanceId: machine.instanceId, error: getErrorMessage(error) });
        }
      }
      sendToAllWindows(IPC.cloudStatusChanged);
    },
    logger,
  });
  readMachinesNow = async () => (await machines.list()).state === "ok";
  ipcMain.handle(IPC.cloudLaneComputer, async (event, raw: unknown) => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudLaneComputer)) throw new Error(`${BRAND.NAME} can't do that from here.`);
    const request = isRecord(raw) ? raw : {};
    return await laneFollower.laneComputer(typeof request.laneId === "string" ? request.laneId : "");
  });
  ipcMain.handle(IPC.cloudFollowLane, async (event, raw: unknown) => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudFollowLane)) throw new Error(`${BRAND.NAME} can't do that from here.`);
    const request = isRecord(raw) ? raw : {};
    return await laneFollower.follow(typeof request.laneId === "string" ? request.laneId : "", { connect: request.connect !== false });
  });
  // Off the list this asks nothing: access is read at sign-in and on focus only.
  startCloudSleepWatch({
    client: async () => knownCloudProvider(credentials),
    logger,
    firstPassDelayMs: STARTUP_CHECK_DELAY_MS + 30_000,
    // Its read is one more good read of the list: a computer deleted from another device shows there.
    onInstancesRead: () => {
      const read = machines.startRead();
      return (instances) => machines.noteInstances(instances, read);
    },
  });
  // Remote connections wake a sleeping box the person is about to use. Only a
  // machine known as a cloud box is looked up (`knowsBox`: at most one bounded
  // read for an unknown one), so a Connect to a laptop barely waits.
  setCloudWakeForUse(async (target, use) => {
    const machineKey = target.pairedMachine?.machineKey?.trim();
    if (!machineKey || !(await machines.knowsBox(machineKey))) return false;
    const client = await savedClient().catch(() => null);
    if (!client) return false;
    // The start's cause is log truth only (the power log): who may wake and the price stay as they are.
    const result = await wakeCloudMachineForUse(client, { machineKey, hostname: target.hostname }, { logger, adProof: use?.adProof ?? null, ...(use?.cause ? { cause: use.cause } : {}), ...(use?.onStarting ? { onStarting: use.onStarting } : {}), notConnected: use?.notConnected === true }).catch((error: unknown) => {
      logger.warn("cloud.wake_for_use_failed", { error: getErrorMessage(error) });
      return null;
    });
    if (!result) return false;
    // A refusal (hours, a block, too many awake, a delete under way) is an
    // answer, not a failure: the connect stops with the server's sentence,
    // which the renderer shows inline and in its toast.
    if (result.state === "refused") {
      logger.info("cloud.wake_for_use_refused", { code: result.code ?? null });
      throw Object.assign(new AdeExpectedError(result.message, "user"), { code: result.code ?? null });
    }
    if (result.state !== "woken") return false;
    sendToAllWindows(IPC.cloudStatusChanged);
    // A Mac's start takes minutes: the connect waits that long for it.
    return isCloudMacId(result.instanceId) ? { mac: true } : true;
  });

  // A call to a sleeping computer times out on a relay tunnel that still looks
  // open. One bounded read of the account's computers says whether that is why.
  setCloudAsleepCheck((target) => {
    const machineKey = target.pairedMachine?.machineKey?.trim();
    if (!machineKey) return null;
    return (async () => {
      // Not a cloud computer: null, so the caller takes the normal failure path.
      if (!(await machines.knowsBox(machineKey))) return null;
      // A read `knowsBox` just made is fresh enough: no second read in a row.
      let instances = machines.recentInstances(5_000);
      if (!instances) {
        const client = await savedClient();
        if (!client) return false;
        instances = await Promise.race([
          client.listInstances(),
          new Promise<null>((resolve) => { setTimeout(() => resolve(null), 5_000).unref?.(); }),
        ]);
      }
      const instance = instances ? cloudInstanceForMachine(instances, machineKey, target.hostname) : null;
      if (!instance) return false;
      const state = cloudMachineState(instance.status);
      return state === "asleep" || state === "stopped" || state === "stopping";
    })().catch((error: unknown) => {
      logger.warn("cloud.asleep_check_failed", { error: getErrorMessage(error) });
      return false;
    });
  });

  // A rest starts or ends with no cloud action and no wake, so nothing else
  // tells the windows: a gate shown while the computer was awake kept saying
  // "running". One event per change; the windows read the list again.
  setCloudRestChanged(() => sendToAllWindows(IPC.cloudStatusChanged));

  // A computer whose ADE start script can't restart on an update would install
  // the update and keep running the old ADE. Asked before the update goes out,
  // so the card says so at once and points at Update this computer.
  setCloudUpdateBlocker(async (target) => {
    const machineKey = target.pairedMachine?.machineKey?.trim();
    if (!machineKey || !(await machines.knowsBox(machineKey))) return null;
    let probe: { exitCode: number } | null = null;
    let instance: ReturnType<typeof cloudInstanceForMachine> = null;
    try {
      const client = await savedClient();
      if (!client) return null;
      instance = cloudInstanceForMachine(await client.listInstances(), machineKey, target.hostname);
      if (!instance || instance.status !== "running") return null;
      probe = await client.exec(instance.id, CLOUD_ENTRYPOINT_SUPERVISOR_PROBE, { timeoutMs: 15_000 });
    } catch (error) {
      // Unknown is not "blocked": the update goes out, and the computer's own
      // ADE refuses it there if it can't take it.
      logger.warn("cloud.update_blocker_check_failed", { error: getErrorMessage(error) });
      return null;
    }
    if (probe.exitCode !== 1) return null;
    logger.info("cloud.update_blocked_needs_update", { instanceId: instance.id });
    return `This computer needs updating before ${BRAND.NAME} can update it. Choose Update this computer in its menu.`;
  });

  const readSignInEnd = async (): Promise<CloudSignInEnd | null> => {
    const list = args.vaultBridge.list?.bind(args.vaultBridge);
    if (!list || !credentials.signedIn()) return null;
    const now = Date.now();
    if (signInEndMemo && now - signInEndMemo.at < SIGN_IN_END_FRESH_MS) return signInEndMemo.value;
    const value = await readCloudSignInEnd(list, { now, readSetting: args.readCloudSignInSetting, logger }).catch((error: unknown) => {
      logger.warn("cloud.pass_end_read_failed", { error: getErrorMessage(error) });
      return null;
    });
    signInEndMemo = { at: now, value };
    return value;
  };

  // Account-level, so no pin: every computer answers the same for this account.
  ipcMain.handle(IPC.cloudGetAccess, async (event): Promise<CloudAccessIpcAnswer> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudGetAccess)) return { enabled: false };
    const enabled = await readAccess();
    // The same cached ask: the state and the server's sentence for a blocked account.
    const view = await readCloudAccessView(credentials).catch(() => null);
    const state = view ? { state: view.state, reason: view.reason, account: view.account } : {};
    // Off: no pass read at all.
    if (!enabled) return { enabled, ...state };
    return { enabled, ...state, signInEnd: await readSignInEnd() };
  });

  ipcMain.handle(IPC.cloudGetStatus, async (event): Promise<CloudStatus | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudGetStatus)) return null;
    return await readCloudStatus(credentials);
  });

  ipcMain.handle(IPC.cloudListMachines, async (event): Promise<CloudMachinesResult | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudListMachines)) return null;
    return await machines.list();
  });

  ipcMain.handle(IPC.cloudMachineAction, async (event, arg: CloudMachineActionArgs): Promise<CloudMachineActionResult | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudMachineAction)) return null;
    const result = await machines.run(arg);
    if (result.ok) {
      args.recordMachineAction?.(arg.action);
      // The box count moved: Settings and the picker read again.
      sendToAllWindows(IPC.cloudStatusChanged);
    }
    return result;
  });

  // Agent limits are the account's (`GET/PUT /cloud/limits`), so every
  // computer and ADE Cloud read the same ones with no computer awake. This
  // computer's vault copy stays: an older server (404) or no network reads it,
  // and every write also goes there. Account level: no pin.
  const serverAgentLimits = async (): Promise<CloudAgentLimits | null> => {
    if (!credentials.signedIn() || !directoryBaseUrl()) return null;
    try {
      const state = await accountApi().agentLimits();
      return state ? { ...state.limits } as CloudAgentLimits : null;
    } catch (error) {
      logger.warn("cloud.agent_limits_server_read_failed", { error: getErrorMessage(error) });
      return null;
    }
  };

  ipcMain.handle(IPC.cloudGetAgentLimits, async (event): Promise<CloudAgentLimits | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudGetAgentLimits)) return null;
    return (await serverAgentLimits()) ?? await agentLimits.read();
  });

  ipcMain.handle(IPC.cloudSetAgentLimits, async (event, arg: { limits?: Partial<CloudAgentLimits> }): Promise<CloudAgentLimits | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudSetAgentLimits)) return null;
    const changes = { ...(arg?.limits ?? {}) };
    const onServer = await agentLimits.save(changes).catch((error: unknown) => {
      // IPC keeps only the message: a refusal carries a code, so the card shows it with no Report.
      if (error instanceof AdeExpectedError && error.adeExpected === "user") {
        throw new AdeExpectedError(encodeCodedErrorMessage("limits_refused", error.message), "user");
      }
      throw error;
    });
    // Signed out or an older server: this computer's copy and the account vault item, as before.
    const answer = onServer ?? await agentLimits.write({ ...(await agentLimits.read()), ...changes });
    logger.info("cloud.agent_limits_set", { unattendedSpend: answer.unattendedSpend, machinesPerDay: answer.machinesPerDay, onServer: Boolean(onServer) });
    sendToAllWindows(IPC.cloudStatusChanged);
    return answer;
  });

  /** The server's one sentence, so the renderer shows it without an error class name in front. */
  const billingCall = async <T,>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      throw new Error(getErrorMessage(error));
    }
  };

  // Account-level like the rest of this file: the plan is the account's, so no pin.
  ipcMain.handle(IPC.cloudSetExtraHours, async (event, arg: { enabled?: unknown }): Promise<CloudAccountState | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudSetExtraHours)) return null;
    const account = await billingCall(async () => (await requireCloudProvider(credentials)).setExtraHours(arg?.enabled === true));
    logger.info("cloud.extra_hours_set", { enabled: arg?.enabled === true });
    if (account) args.recordPlan?.(arg?.enabled === true ? "extra_on" : "extra_off");
    sendToAllWindows(IPC.cloudStatusChanged);
    return account;
  });

  // Account-level, so no pin: an account has one referrer, whichever computer asks.
  // The invite link itself rides the account read (`CloudAccountState.referral`).
  ipcMain.handle(IPC.cloudRedeemInvite, async (event, arg: { code?: unknown }): Promise<CloudInviteRedeemOutcome> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudRedeemInvite)) return { ok: false, reason: "unavailable", message: `${BRAND.NAME} can't do that from here.` };
    const code = typeof arg?.code === "string" ? arg.code : "";
    try {
      const outcome = await machines.redeemInvite(code);
      if (outcome.ok) sendToAllWindows(IPC.cloudStatusChanged);
      return outcome;
    } catch (error) {
      return { ok: false, reason: "unavailable", message: getErrorMessage(error) };
    }
  });

  /**
   * The person's pick for an account already over a cheaper plan: the server
   * frees exactly those computers. Account-level (the server acts on the
   * account's computers, wherever they are), so no pin.
   */
  ipcMain.handle(IPC.cloudPickPlanCleanup, async (event, arg: { planId?: unknown; push?: unknown; instanceIds?: unknown }): Promise<CloudAccountState | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudPickPlanCleanup)) return null;
    const pick = readPick(arg);
    const planId = arg?.planId === "free" || isPaidPlanId(arg?.planId) ? arg.planId : null;
    if (!pick || !planId) throw new Error(`${BRAND.NAME} couldn't read which computers to free.`);
    const account = await billingCall(async () => (await requireCloudProvider(credentials)).pickPlanCleanup({ planId, ...pick }));
    logger.info("cloud.plan_cleanup_picked", { plan: planId, computers: pick.instanceIds.length, push: pick.push });
    sendToAllWindows(IPC.cloudStatusChanged);
    return account;
  });

  // Account-level: a tester's pick of who runs their phones, so no pin. The
  // server refuses anyone not on the iPhone's beta list with its own sentence.
  ipcMain.handle(IPC.cloudSetPhoneProvider, async (event, arg: { provider?: unknown }): Promise<CloudPhoneProviderChoiceAnswer> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudSetPhoneProvider)) throw new Error(`${BRAND.NAME} can't change that from here.`);
    if (!isCloudPhoneProviderChoice(arg?.provider)) throw new Error("Pick auto, nomac or revyl.");
    const provider = await requireCloudProvider(credentials);
    if (!provider.setPhoneProvider) throw new Error(`This ${BRAND.CLOUD_NAME} can't change the cloud iPhone provider yet.`);
    const choice = arg.provider;
    const answer = await billingCall(async () => await provider.setPhoneProvider!(choice));
    logger.info("cloud.phone_provider_set", { provider: answer.provider });
    sendToAllWindows(IPC.cloudStatusChanged);
    return answer;
  });

  /**
   * A signed view link for a running DAEX Cloud Mac's screen (`cloudMachines.macView`):
   * watch only unless `control`. Account level, so no pin: the account server
   * answers for the Mac wherever the chat runs, and nothing is woken. Null from
   * an older account server without the route, so the pane keeps its own video.
   */
  ipcMain.handle(IPC.cloudMacView, async (event, arg: { instanceId?: unknown; control?: unknown }): Promise<CloudMacViewLink | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudMacView)) throw new Error(`${BRAND.NAME} can't show that from here.`);
    const instanceId = typeof arg?.instanceId === "string" ? arg.instanceId.trim() : "";
    if (!isCloudInstanceId(instanceId)) throw new Error(`${BRAND.NAME} doesn't know that computer.`);
    return await machines.macView(instanceId, { control: arg?.control === true });
  });
  ipcMain.handle(IPC.cloudMacViewPictureInPicture, async (event, arg: { url?: unknown; on?: unknown }): Promise<boolean> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudMacViewPictureInPicture)) return false;
    return await setCloudMacViewPictureInPicture(event.sender, arg?.url, arg?.on === true);
  });

  /**
   * Opens Stripe's checkout for a plan in the person's browser. On a paid
   * account asking for its other plan, the server changes the plan itself
   * and nothing opens; a downgrade carries the person's pick (`cleanup`).
   * Account-level, so no pin: the server frees the picked computers itself,
   * wherever they are.
   */
  ipcMain.handle(IPC.cloudOpenCheckout, async (event, arg?: { plan?: unknown; cleanup?: unknown }): Promise<CloudOpenCheckoutResult> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudOpenCheckout)) return { opened: false };
    const plan = isPaidPlanId(arg?.plan) ? arg.plan : undefined;
    const cleanup = readPick(arg?.cleanup);
    // A pick that was sent but can't be read must not become "no pick": the plan would change and nothing the person chose would go.
    if (arg?.cleanup != null && !cleanup) {
      logger.warn("cloud.plan_cleanup_pick_unreadable", { plan: plan ?? null });
      throw new Error(`${BRAND.NAME} couldn't read the computers you picked, so your plan didn't change. Try again.`);
    }
    const result = await billingCall(async () => (await requireCloudProvider(credentials)).billingCheckout(plan, cleanup ?? undefined));
    if (result.url == null) {
      logger.info("cloud.plan_changed", { change: result.change, freeing: result.freeing?.length ?? 0 });
      sendToAllWindows(IPC.cloudStatusChanged);
      return { opened: false, change: result.change, ...(result.cleanup ? { cleanup: result.cleanup } : {}), ...(result.freeing ? { freeing: result.freeing } : {}) };
    }
    await openExternalUrl(result.url);
    args.recordPlan?.("plan_checkout");
    return { opened: true };
  });

  // "Still watching": the window is in front and the person moved or typed
  // lately. The system's idle time covers what the renderer can't see (a
  // browser view, a remote desktop); a window in front keeps it about this app.
  ipcMain.handle(IPC.cloudPersonIsHere, (event): boolean => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudPersonIsHere)) return false;
    const window = BrowserWindow.fromWebContents(event.sender);
    return Boolean(window?.isFocused()) && powerMonitor.getSystemIdleTime() < PERSON_ACTIVE_WITHIN_S;
  });

  ipcMain.handle(IPC.cloudPushAllWork, async (event, arg: { instanceId?: unknown }): Promise<CloudMachineActionResult> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudPushAllWork)) return { ok: false, blocker: null, message: `${BRAND.NAME} can't do that from here.` };
    const instanceId = typeof arg?.instanceId === "string" ? arg.instanceId.trim() : "";
    if (!isCloudInstanceId(instanceId)) return { ok: false, blocker: null, message: `${BRAND.NAME} doesn't know that computer.` };
    const result = await machines.pushAllWork(instanceId);
    if (result.ok) args.recordMachineAction?.("push_all_work");
    sendToAllWindows(IPC.cloudStatusChanged);
    return result;
  });

  /**
   * A card saved with no charge starts the free hours of a GitHub account
   * younger than 30 days: opens Stripe's page in the browser, or answers
   * `unlocked` when a card already on file did it. Account level, so no pin.
   */
  ipcMain.handle(IPC.cloudOpenFreeUnlock, async (event): Promise<{ opened: boolean; unlocked: boolean }> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudOpenFreeUnlock)) return { opened: false, unlocked: false };
    const provider = await requireCloudProvider(credentials);
    if (!provider.billingFreeUnlock) throw new Error(`This ${BRAND.CLOUD_NAME} can't take a card for the free credits yet.`);
    const result = await billingCall(async () => await provider.billingFreeUnlock!());
    if (result.unlocked) {
      logger.info("cloud.free_unlocked", { source: "card_on_file" });
      sendToAllWindows(IPC.cloudStatusChanged);
      return { opened: false, unlocked: true };
    }
    await openExternalUrl(result.url);
    args.recordPlan?.("free_unlock_card");
    return { opened: true, unlocked: false };
  });

  /**
   * "Keep it" on an idle cleanup warning: the server restarts the computer's
   * idle clock with no wake. Account level, by the computer's ADE Cloud id
   * (the server owns the clock wherever the computer is), so no pin.
   */
  ipcMain.handle(IPC.cloudKeepIdleComputer, async (event, arg: { instanceId?: unknown }): Promise<{ ok: boolean; message?: string }> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudKeepIdleComputer)) return { ok: false, message: `${BRAND.NAME} can't do that from here.` };
    const instanceId = typeof arg?.instanceId === "string" ? arg.instanceId.trim() : "";
    if (!isCloudInstanceId(instanceId)) return { ok: false, message: `${BRAND.NAME} doesn't know that computer.` };
    const provider = await requireCloudProvider(credentials);
    if (!provider.keepIdleComputer) return { ok: false, message: `This ${BRAND.CLOUD_NAME} can't keep a computer that way.` };
    try {
      await provider.keepIdleComputer(instanceId);
    } catch (error) {
      logger.warn("cloud.idle_keep_failed", { error: getErrorMessage(error) });
      return { ok: false, message: getErrorMessage(error) };
    }
    // The server records the product event (`ade_cloud_idle_cleanup` step `kept`).
    logger.info("cloud.idle_kept", {});
    sendToAllWindows(IPC.cloudStatusChanged);
    return { ok: true };
  });

  /**
   * A lane computer's live status, for the status menu on a cloud lane's chat
   * header: read when the menu opens, never on a timer, and never a wake.
   * Account level, by the computer's ADE Cloud id, like the list. Null when it
   * can't be read (an older server, no ADE Cloud access).
   */
  ipcMain.handle(IPC.cloudComputerStatus, async (event, arg: { instanceId?: unknown }): Promise<CloudComputerStatus | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudComputerStatus)) return null;
    const instanceId = typeof arg?.instanceId === "string" ? arg.instanceId.trim() : "";
    if (!isCloudInstanceId(instanceId)) return null;
    try {
      const provider = await requireCloudProvider(credentials);
      return (await provider.computerStatus?.(instanceId)) ?? null;
    } catch (error) {
      logger.warn("cloud.computer_status_read_failed", { error: getErrorMessage(error) });
      return null;
    }
  });

  ipcMain.handle(IPC.cloudOpenBillingPortal, async (event): Promise<{ opened: boolean }> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudOpenBillingPortal)) return { opened: false };
    const { url } = await billingCall(async () => (await requireCloudProvider(credentials)).billingPortal());
    await openExternalUrl(url);
    args.recordPlan?.("plan_portal");
    return { opened: true };
  });


  const creates = new Map<string, AbortController>();

  const copyDeps: CloudCopyDeps = {
    ...machineCreatorDeps,
    removeAccountMachine: args.removeAccountMachine,
    // Every move this desktop runs (its menu, and the CLI or an agent over the
    // desktop bridge) forgets the deleted source's connection here.
    ...(args.forgetMachineConnections ? { forgetMachineConnections: args.forgetMachineConnections } : {}),
  };
  // The CLI and agents make, copy and move machines through this app (the
  // new machine signs in through its approval window), over the desktop bridge.
  setCloudDesktopActions({
    create: async (machine) => {
      const { madeByChat, madeByAgent, ...shape } = machine;
      const madeBy = cloudMadeByMetadata({ madeByChat, madeByAgent });
      const result = await createCloudMachine(machineCreatorDeps, randomUUID(), shape, () => undefined, {
        ...(Object.keys(madeBy).length ? { metadata: madeBy } : {}),
      });
      args.recordMachineCreate?.(result.joined ? "completed" : "partial");
      sendToAllWindows(IPC.cloudStatusChanged);
      return result;
    },
    copy: async (input) => {
      const result = await copyCloudMachine(copyDeps, input, () => undefined);
      sendToAllWindows(IPC.cloudStatusChanged);
      return result;
    },
    move: async (input) => {
      const result = await moveCloudMachine(copyDeps, input, () => undefined);
      sendToAllWindows(IPC.cloudStatusChanged);
      return result;
    },
  });

  /**
   * A copy or move from the machine card: answers at once and reports like a
   * create (`cloudCreateProgress`, ending in done or failed), since a fork
   * or a move runs for minutes. When the window that asked goes away, one
   * run here stops, and one ADE's server runs goes on there (only this app
   * stops following it); only Cancel (`cloudCancelCreate`) cancels that.
   */
  const startLongAction = (
    event: Electron.IpcMainInvokeEvent,
    requestId: string,
    run: (signal: AbortSignal, send: (progress: CloudCreateProgress) => void) => Promise<{ message: string; result?: CloudCreateProgress["result"] }>,
  ) => {
    if (creates.has(requestId)) return { started: true };
    const sender = event.sender;
    const controller = new AbortController();
    creates.set(requestId, controller);
    const onSenderGone = () => controller.abort(CLOUD_STOP_FOLLOWING);
    sender.once("destroyed", onSenderGone);
    const send = (progress: CloudCreateProgress) => {
      if (sender.isDestroyed()) return;
      try {
        sender.send(IPC.cloudCreateProgress, { ...progress, requestId });
      } catch {
        // The window closed mid-action.
      }
    };
    void run(controller.signal, send).then(
      (done) => send({ requestId, stage: "done", message: done.message, ...(done.result ? { result: done.result } : {}) }),
      (error: unknown) => {
        const message = getErrorMessage(error);
        logger.warn("cloud.long_action_failed", { error: message });
        send({ requestId, stage: "failed", message, error: message });
      },
    ).finally(() => {
      creates.delete(requestId);
      if (!sender.isDestroyed()) sender.removeListener("destroyed", onSenderGone);
      sendToAllWindows(IPC.cloudStatusChanged);
    });
    return { started: true };
  };

  ipcMain.handle(IPC.cloudCopyMachine, async (event, arg: { requestId?: unknown; instanceId?: unknown; name?: unknown; shape?: unknown }) => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudCopyMachine)) return { started: false };
    const instanceId = typeof arg?.instanceId === "string" ? arg.instanceId.trim() : "";
    if (!isCloudInstanceId(instanceId)) throw new Error(`${BRAND.NAME} doesn't know that computer.`);
    const requestId = typeof arg?.requestId === "string" && arg.requestId ? arg.requestId : randomUUID();
    return startLongAction(event, requestId, async (signal, send) => {
      const result = await copyCloudMachine(copyDeps, {
        instanceId,
        requestId,
        name: typeof arg?.name === "string" ? arg.name : null,
        shape: typeof arg?.shape === "string" ? arg.shape as CloudShapeId : null,
      }, send, { signal });
      args.recordMachineAction?.("copy");
      return { message: `${result.name} is ready: a copy with the same files.`, result };
    });
  });

  ipcMain.handle(IPC.cloudMoveMachine, async (event, arg: { requestId?: unknown; instanceId?: unknown; machineKey?: unknown; to?: unknown; shape?: unknown }) => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudMoveMachine)) return { started: false };
    const instanceId = typeof arg?.instanceId === "string" ? arg.instanceId.trim() : "";
    if (!isCloudInstanceId(instanceId)) throw new Error(`${BRAND.NAME} doesn't know that computer.`);
    if (arg?.to !== "vm" && arg?.to !== "box") throw new Error("Move it to a standard or a full computer.");
    const to = arg.to;
    const requestId = typeof arg?.requestId === "string" && arg.requestId ? arg.requestId : randomUUID();
    return startLongAction(event, requestId, async (signal, send) => {
      const result = await moveCloudMachine(copyDeps, {
        instanceId,
        requestId,
        to,
        machineKey: typeof arg?.machineKey === "string" ? arg.machineKey : null,
        shape: typeof arg?.shape === "string" ? arg.shape as CloudShapeId : null,
      }, send, { signal });
      args.recordMachineAction?.("move");
      return {
        message: result.sourceDeleted
          ? `${result.name} is now a ${cloudKindLabel(to)}, with all its files.`
          : `${result.name} has all its files on the new ${cloudKindLabel(to)}. ${BRAND.NAME} couldn't delete the old one; delete it from its card.`,
        result,
      };
    });
  });

  ipcMain.handle(IPC.cloudReconnectMachine, async (event, arg: { requestId?: unknown; instanceId?: unknown }) => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudReconnectMachine)) return { started: false };
    const instanceId = typeof arg?.instanceId === "string" ? arg.instanceId.trim() : "";
    if (!isCloudInstanceId(instanceId)) throw new Error(`${BRAND.NAME} doesn't know that computer.`);
    const requestId = typeof arg?.requestId === "string" && arg.requestId ? arg.requestId : randomUUID();
    return startLongAction(event, requestId, async (signal, send) => {
      const result = await reconnectCloudMachine(machineCreatorDeps, { instanceId, requestId }, send, { signal });
      args.recordMachineAction?.("reconnect");
      return {
        message: result.joined ? `${result.name} is back in ${BRAND.NAME}.` : `${result.name} is signed in again. It shows up in a minute.`,
        result,
      };
    });
  });

  ipcMain.handle(IPC.cloudCancelCreate, async (event, arg: { requestId?: unknown }): Promise<{ cancelled: boolean }> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudCancelCreate)) return { cancelled: false };
    const controller = typeof arg?.requestId === "string" ? creates.get(arg.requestId) : undefined;
    if (!controller) return { cancelled: false };
    controller.abort();
    return { cancelled: true };
  });

  // The ADE Cloud lane launch makes its computer with these same pieces.
  /** Contract C2's wake before a pairing: a sleeping cloud computer of this account, by machine key. */
  const wakeForPair = async (machineKey: string): Promise<MachineWakeResult> => {
    // Not `knowsBox`: it answers no until this app has read ADE Cloud access,
    // and a pairing is rare and started by a person. One bounded list read.
    const client = await savedClient().catch((error: unknown) => {
      logger.warn("cloud.wake_for_pair_client_failed", { error: getErrorMessage(error) });
      return null;
    });
    if (!client) return { state: "not_cloud" };
    const result = await wakeCloudMachineForUse(client, { machineKey }, { logger, notConnected: true });
    if (result.state === "woken") sendToAllWindows(IPC.cloudStatusChanged);
    return result.state === "refused" ? { state: "refused", message: result.message } : { state: result.state };
  };
  return {
    machineCreatorDeps,
    machines,
    copyDeps,
    client: () => requireCloudProvider(credentials),
    wakeForPair,
    gitPreflight,
    updateChannel: () => credentials.updateChannel?.() ?? null,
    laneBackups: (machineKey) => accountApi().laneBackups(null, machineKey),
    /**
     * A plain-text message for a resting DAEX Cloud chat, through the
     * account's queue (DAEX Scouts: a send to a scout whose cloud computer
     * rests). The same refusals as `IPC.cloudChatMessageSend`, as data.
     */
    queueChatMessage: async (send: { machineKey: string; chatId: string; messageId: string; text: string }): Promise<
      | { state: "sent"; messageId: string; wake: { state: "awake" | "waking" | "launching" | "moving"; launchId: string | null } }
      | { state: "refused"; code: string | null; message: string }
      | { state: "unsupported" }
    > => {
      try {
        const result = await accountApi().sendChatMessage(send.machineKey, send.chatId, { messageId: send.messageId, text: send.text });
        if (result.wake.state === "waking" || result.wake.state === "awake") args.noteMachineWakeRequested?.(send.machineKey);
        if (result.wake.state !== "awake") sendToAllWindows(IPC.cloudStatusChanged);
        return { state: "sent", messageId: result.message.messageId, wake: { state: result.wake.state, launchId: result.wake.launchId ?? null } };
      } catch (error) {
        if (error instanceof CloudApiError) {
          if ((error.status === 404 && error.code === "not_found") || error.code === "update_needed") return { state: "unsupported" };
          if (isCloudRefusalCode(error.code) || error.status === 400 || error.status === 409 || error.status === 429) {
            return { state: "refused", code: error.code || null, message: error.message };
          }
        }
        throw error;
      }
    },
  };
}

/** A pick from the renderer (`CloudPlanCleanupPick`), or null when it isn't one. The server checks it again. */
function readPick(value: unknown): { push: boolean; instanceIds: string[] } | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as { push?: unknown; instanceIds?: unknown };
  if (typeof raw.push !== "boolean" || !Array.isArray(raw.instanceIds)) return null;
  const ids = raw.instanceIds.filter((id): id is string => typeof id === "string" && isCloudInstanceId(id));
  return ids.length === raw.instanceIds.length ? { push: raw.push, instanceIds: ids } : null;
}

/** This app's ADE release, or null for a development build (whose version may not be published). */
function releasedAdeVersion(): string | null {
  if (!app.isPackaged) return null;
  if (normalizeAppPackageChannel(process.env.ADE_PACKAGE_CHANNEL) === "alpha") return null;
  const version = app.getVersion().trim();
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) ? version : null;
}


/** Long enough that the boot path, the brain and the vault are settled first. */
/** Moved or typed within this long counts as here, for "still watching". */
const PERSON_ACTIVE_WITHIN_S = 3 * 60;

const STARTUP_CHECK_DELAY_MS = 20_000;

/**
 * Exits 0 when the box's entrypoint supervises the brain so that an update can
 * restart it on the new ADE (infra/ade-cloud/template/ade-entrypoint.sh), 1 when
 * it is an older ADE entrypoint, 2 when the box has no ADE entrypoint at all.
 */
const CLOUD_ENTRYPOINT_SUPERVISOR_PROBE = "grep -q 'ADE_BRAIN_SUPERVISOR=entrypoint' /usr/local/bin/ade-entrypoint.sh";
