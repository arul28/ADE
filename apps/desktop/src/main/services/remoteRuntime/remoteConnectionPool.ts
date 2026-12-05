import { app } from "electron";
import { randomUUID } from "node:crypto";
import net from "node:net";
import { captureError } from "../../../shared/sentry/capture";
import type { Client, ClientChannel } from "ssh2";
import type {
  RemoteRuntimeActionRequest,
  RemoteRuntimeActionResult,
  RemoteRuntimeBufferedEvent,
  RemoteRuntimeConnectResult,
  RemoteRuntimeHostStorageWait,
  RemoteRuntimeHostUpdating,
  RemoteRuntimePortForward,
  RemoteRuntimePortForwardRequest,
  RemoteRuntimeMachineProjectCapability,
  RemoteRuntimeStreamEventsRequest,
  RemoteRuntimeStreamEventsResult,
  RemoteRuntimeProjectRecord,
  RemoteRuntimeRouteKind,
  RemoteRuntimeTarget,
  RemoteRuntimeCapabilities,
} from "../../../shared/types/remoteRuntime";
import {
  isRemoteRuntimeEventCategory,
  RemoteRuntimeConnectError,
} from "../../../shared/types/remoteRuntime";

import type { AdeActionRegistryEntry } from "../../../shared/types/automations";
import type { SyncHostHealth } from "../../../shared/types/sync";
import { hostStorageWaitFromHealth } from "../../../shared/connectionDiagnosis";
import { hostUpdatingChangeKey, hostUpdatingFromHealth } from "../../../shared/machineUpdating";
import {
  isRemoteRuntimeConnectionError,
  isRuntimeTransportTimeoutError,
} from "../../../shared/runtimeErrors";
import { ATTACHMENT_PARTS_MIN_BYTES, createAttachmentUploadMeter, sendAttachmentInParts } from "./remoteAttachmentParts";
import { linkWantsSlowPath, type LinkMeter } from "./remoteLinkMeter";
import type { RuntimeRpcClient } from "./runtimeRpcClient";
import { subscribeMachineEvents, type MachineEventRequest } from "../bots/machineEventSubscription";
import type { RemotePtyDataFilter } from "../pty/ptyDataSubscriptions";
import { bootstrapRemoteRuntime, ensureRemoteProject } from "./remoteBootstrap";
import type { RemoteTargetRegistry } from "./remoteTargetRegistry";
import { actionWaitsWhileRunning, chatWriteDedupeId, isReplaySafeAdeAction } from "../../../shared/adeActionAccess";
import { checkLinkAlive, SharedLinkChecks, type LinkCheck } from "./remoteLinkLiveness";
import { REMOTE_PENDING_SILENCE_CHECK_MS } from "../../../shared/remoteConnectionPhase";
import { RUNNING_REQUEST_MAX_EXTENSION_MS } from "../../../shared/runningRequests";
import { FILE_DELETE_TIMEOUT_MS } from "../../../shared/removeTreeTimeouts";
import {
  IOS_SIMULATOR_LAUNCH_REMOTE_TRANSPORT_TIMEOUT_MS,
  LANE_ENV_SETUP_REMOTE_TRANSPORT_TIMEOUT_MS,
  ARCHIVE_DELETE_TIMEOUT_MS,
  ARCHIVE_RESTORE_TIMEOUT_MS,
  CHAT_CANCEL_LAUNCH_TIMEOUT_MS,
  IOS_SIMULATOR_PREVIEW_REMOTE_TRANSPORT_TIMEOUT_MS,
  IOS_SIMULATOR_DEVICE_CLEANUP_REMOTE_TRANSPORT_TIMEOUT_MS,
  IOS_SIMULATOR_RUN_TESTS_REMOTE_TRANSPORT_TIMEOUT_MS,
  USAGE_REFRESH_HISTORY_REMOTE_TRANSPORT_TIMEOUT_MS,
  AI_STATUS_TIMEOUT_MS,
  WINDOWS_DESKTOP_INTERACTIVE_REMOTE_TRANSPORT_TIMEOUT_MS,
  WINDOWS_DESKTOP_TYPE_REMOTE_TRANSPORT_TIMEOUT_MS,
  ANDROID_EMULATOR_LIFECYCLE_REMOTE_TRANSPORT_TIMEOUT_MS,
  ANDROID_EMULATOR_BUILD_REMOTE_TRANSPORT_TIMEOUT_MS,
  ANDROID_EMULATOR_UI_REMOTE_TRANSPORT_TIMEOUT_MS,
  ANDROID_EMULATOR_LEASE_REMOTE_TRANSPORT_TIMEOUT_MS,
  ANDROID_EMULATOR_RECORD_STOP_REMOTE_TRANSPORT_TIMEOUT_MS,
} from "../localRuntime/localRuntimeTimeoutPolicy";
import { GIT_PULL_ACTION_TIMEOUT_MS, LANE_GIT_WRITE_ACTION_TIMEOUT_MS } from "../git/gitTimeouts";
import { bootstrapPairedRuntime } from "./pairedRuntimeBootstrap";
import { ConditionalActionCache } from "./conditionalActionCache";
import { CONDITIONAL_ACTION_IF_NONE_MATCH_PARAM, CONDITIONAL_ACTION_PARAM } from "../../../shared/conditionalActionResult";
import { BACKGROUND_JOB_PARAM, isBackgroundJobRunningReply } from "../../../shared/backgroundActionJob";
import {
  PairedRuntimeCompatibilityError,
  PairedRuntimeRelayAuthRequiredError,
  PairedRuntimeSshTrustRequiredError,
  PairedRuntimeTransportUnavailableError,
  RemoteActionOutcomeUnknownError,
  RemoteConnectBackoffError,
  type PairedRuntimeRouteDiagnostic,
} from "./pairedRuntimeErrors";
import {
  DesktopPairedMachineStore,
} from "./syncPairedMachineStore";
import type { SyncPortForwardClient } from "./syncPortForwardClient";
import { buildForwardFailureResponse, looksLikeHttpRequest, loopbackDialFailureReason } from "./forwardFailurePage";
import type { SyncRuntimeTransport } from "./syncRuntimeTransport";
import {
  resolveRemoteAttachmentUploadRoute,
  type RemoteAttachmentUploadRoute,
} from "./attachmentUploadRoute";
import {
  classifyPairedRuntimeEndpoint,
  REMOTE_RUNTIME_STREAM_EVENTS_TIMEOUT_MS,
  REMOTE_RUNTIME_SYNC_CALL_TIMEOUT_MS,
  REMOTE_RUNTIME_SYNC_DEADLINE_MS,
} from "./pairedRuntimeRoutes";
import { withDeadline } from "../shared/withTimeout";
import { getSshHostKeyTrustForTarget } from "./sshTransport";
import { callerReportsFailureParam } from "../../sentry/ipcCallScope";
import { expectedErrorKind, markExpected } from "../../../shared/expectedError";
import { runtimeActionReplyError } from "../../../shared/runtimeActionReplyError";
import { compareUpdateVersions } from "../../../shared/updateVersions";
import { isPeerVersionGapMessage } from "../../../shared/sentry/expectedFailure";
import type { RemoteEventSetupPhase } from "./remoteEventSetup";
import { isBrainStartableByUserError, type RemoteConnectInitiator, type RemoteConnectIntent } from "./remoteBrainStart";
import { BRAND } from "../../../shared/brand";
import { appControlFrameDemandParams } from "../../../shared/appControlFrameDemand";

type PoolEntryBase = {
  client: RuntimeRpcClient;
  result: RemoteRuntimeConnectResult;
  dispose?: (closeClient: boolean, notify?: boolean) => void | Promise<void>;
};

type PoolEntry =
  | (PoolEntryBase & {
      transport: "ssh";
      ssh: Client;
    })
  | (PoolEntryBase & {
      transport: "paired";
      pairedPortForwardClient: SyncPortForwardClient;
      /**
       * The live authenticated sync socket. Retained (not just its derived
       * port-forward client) because `connection.hello.features` is the host's
       * capability advertisement and `connection.endpoint` is the only place
       * the host's address and port exist on this side. Both are needed to
       * decide whether an attachment can be uploaded over HTTP and where to.
       */
      pairedTransport: SyncRuntimeTransport;
      relayAccountOwnerUserId: string | null;
    });

type LocalPortForwardEntry = RemoteRuntimePortForward & {
  server: net.Server;
};

function closePoolEntryResources(
  entry: PoolEntry,
  closeClient: boolean,
  forceSshDestroy = false,
): void {
  try {
    if (entry.transport === "paired") {
      entry.pairedPortForwardClient.dispose(false);
    }
  } catch {}
  if (closeClient) {
    try {
      entry.client.close();
    } catch {}
  }
  if (entry.transport === "ssh") {
    try {
      entry.ssh.end();
    } catch {}
    if (forceSshDestroy) {
      try {
        (entry.ssh as unknown as { destroy?: () => void }).destroy?.();
      } catch {}
    }
  }
}

type RuntimeEventNotification = {
  subscriptionId: string;
  projectId: string;
  event: RemoteRuntimeBufferedEvent;
  eventEpoch: string | null;
};

type ConnectFailureBackoff = { error: Error; failureCount: number } & (
  | { kind: "retry"; retryAfterMs: number }
  /** Retrying cannot fix it; only Try again or an edit to the machine can. */
  | { kind: "needs_user_action" }
);


type RemoteConnectionPoolConnectOptions = {
  bypassFailureBackoff?: boolean;
  /**
   * Who asked for this dial: a person's connect (Add machine, Test, Connect,
   * Try again) or a background reconnect. Only the first may start the
   * machine's brain (`remoteBrainStart.ts`).
   */
  initiatedBy: RemoteConnectInitiator;
  /** Optional wait budget (ms) for a waking host on a Relay `/connect/` URL. */
  relayWaitForHostMs?: number;
};

function assertRequiredActionRoute(
  entry: PoolEntry,
  requiredRouteKind: RemoteRuntimeRouteKind | undefined,
): void {
  if (!requiredRouteKind) return;
  const actualRouteKind = entry.result.route?.kind;
  if (actualRouteKind === requiredRouteKind) return;
  const actualLabel = actualRouteKind ? `'${actualRouteKind}'` : "an unknown route";
  throw new Error(
    `The destination route changed from '${requiredRouteKind}' to ${actualLabel}. `
      + "Review the connection security and confirm the handoff again.",
  );
}

export { isRemoteRuntimeConnectionError };

/**
 * A connect failure that the same attempt repeated cannot fix: the SSH server
 * refused every key, or its host key is not the trusted one. Retrying these on
 * a timer only repeats the refusal (and can trip the server's lockout).
 *
 * Only for SSH targets. A paired machine reaches SSH as a fallback when its
 * own route is down, and that route can come back without the person.
 */
function isUserActionConnectFailure(target: RemoteRuntimeTarget, error: unknown): boolean {
  if (target.transport === "paired") return false;
  return error instanceof RemoteRuntimeConnectError
    && (error.info.kind === "ssh_auth" || error.info.kind === "host_key");
}

/** The remote machine runs an older ADE: an answer for the user, not a bug here. */
/**
 * A peer's "domain unavailable" or "requires projectId" answer is a version
 * gap only when that peer runs an older ADE (or says nothing of its version);
 * from a peer on this version or newer it means this side called it wrong,
 * which stays reportable. A mark the error already carries is kept.
 */
function markPeerVersionGap(error: unknown, peerVersion: string | null | undefined, ownVersion: string): unknown {
  if (!(error instanceof Error) || expectedErrorKind(error) || !isPeerVersionGapMessage(error.message)) return error;
  if (peerVersion && ownVersion && compareUpdateVersions(peerVersion, ownVersion) >= 0) return error;
  return markExpected(error, "environment");
}

function isRemoteRuntimeStreamFailure(error: unknown): boolean {
  return isRemoteRuntimeConnectionError(error) || isRuntimeTransportTimeoutError(error);
}

/** A sync call on another machine that ran past REMOTE_RUNTIME_SYNC_DEADLINE_MS, naming the method and the step. */
class RemoteSyncCallTimeoutError extends Error {
  readonly code = "REMOTE_SYNC_CALL_TIMEOUT" as const;

  constructor(machineName: string, method: string, step: RemoteEventSetupPhase, timeoutMs: number) {
    const waited = step === "connect" || step === "reconnect"
      ? "was still waiting for the connection"
      : step === "liveness_probe"
        ? "got no reply, and the connection stopped answering"
        : "got no reply";
    super(`${method} on ${machineName} ${waited} after ${Math.round(timeoutMs / 1000)}s.`);
    this.name = "RemoteSyncCallTimeoutError";
    // A machine that is asleep, busy or offline, like the event setup's
    // timeout. The method and step stay in the message.
    markExpected(this, "network");
  }
}

/**
 * An action with no budget of its own: a read's whole budget, and when work
 * first asks whether it still runs.
 */
const REMOTE_ACTION_RPC_TIMEOUT_MS = 25_000;
/** `appControl.setFrameDemand` is a small write; a host that sits on it is not waited for. */
const APP_CONTROL_FRAME_DEMAND_TIMEOUT_MS = 5_000;
/**
 * Work with no budget of its own, against an ADE from before the running
 * check: the client default it always had, so it is not cut short.
 */
const REMOTE_ACTION_WITHOUT_CHECK_RPC_TIMEOUT_MS = 10 * 60_000;
/** A project list read: a registry read on the other machine, as cheap as an event read. */
const REMOTE_RUNTIME_PROJECT_LIST_TIMEOUT_MS = REMOTE_RUNTIME_STREAM_EVENTS_TIMEOUT_MS;
const LONG_RUNNING_REMOTE_RUNTIME_ACTION_TIMEOUTS: ReadonlyMap<string, number> = new Map([
  ["file.deletePath", FILE_DELETE_TIMEOUT_MS],
  // A forced refresh waits on the other machine's ACP auth probes; see
  // AI_STATUS_TIMEOUT_MS. The renderer's budget for it sits above this.
  ["ai.getStatus", AI_STATUS_TIMEOUT_MS],
  ["chat.suggestLaneNameFromPrompt", 120_000],
  ["chat.generateAutoLaneIdentity", 120_000],
  ["chat.resolveBranchVars", 200_000],
  ["chat.prepareCrossMachineHandoff", 120_000],
  // A provider fork, then the side chat's first send.
  ["chat.startSideChat", 120_000],
  // A GitHub Stack merge polls GitHub, then cleans up each merged PR.
  ["pr.land", 120_000],
  // Replay-safe, but two forced GitHub snapshots and up to 25 PR refreshes do
  // not fit the 25s replay-safe budget.
  ["pr.reconcileOnFocus", 60_000],
  ["chat.preflightCrossMachineDestination", 60_000],
  ["chat.acceptCrossMachineHandoff", 180_000],
  // The remote daemon answers Refresh by running the same isolated ledger
  // worker a local one does, so the transport must outlive the worker's own
  // ceiling — and stay under the renderer's IPC budget for this action.
  ["usage.refreshHistory", USAGE_REFRESH_HISTORY_REMOTE_TRANSPORT_TIMEOUT_MS],
  // A remote Mac runtime builds with the same xcodebuild a local one does, so
  // the transport has to outlive a cold build. Without these the launch and
  // the three compiling Preview Lab actions fell back to RuntimeRpcClient's
  // 600s default — for a launch that is under xcodebuild's own 600s allowance,
  // so it failed with "Remote ADE service timed out" while the remote build
  // was still running.
  ["ios_simulator.launch", IOS_SIMULATOR_LAUNCH_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["ios_simulator.installApp", IOS_SIMULATOR_LAUNCH_REMOTE_TRANSPORT_TIMEOUT_MS],
  // A lane template's installs on the other machine; see LANE_ENV_SETUP_TIMEOUT_MS.
  ["lane.initEnv", LANE_ENV_SETUP_REMOTE_TRANSPORT_TIMEOUT_MS],
  // Checkout, `worktree add` and `worktree remove` on the other machine; see
  // LANE_GIT_WRITE_ACTION_TIMEOUT_MS. The renderer's budget for these sits
  // above it (localRuntimeActionIpcTimeoutMs).
  ["lane.create", LANE_GIT_WRITE_ACTION_TIMEOUT_MS],
  ["lane.importBranch", LANE_GIT_WRITE_ACTION_TIMEOUT_MS],
  // "Push this branch?" before an ADE Cloud launch: one push of the start branch.
  ["lane.pushCloudStartBranch", LANE_GIT_WRITE_ACTION_TIMEOUT_MS],
  ["lane.restoreDeletedLane", LANE_GIT_WRITE_ACTION_TIMEOUT_MS],
  ["lane.switchBranch", LANE_GIT_WRITE_ACTION_TIMEOUT_MS],
  ["git.checkoutBranch", LANE_GIT_WRITE_ACTION_TIMEOUT_MS],
  // A pull fetches and then writes the tree; see GIT_PULL_TIMEOUT_MS.
  ["git.pull", GIT_PULL_ACTION_TIMEOUT_MS],
  ["lane.unarchive", LANE_GIT_WRITE_ACTION_TIMEOUT_MS],
  ["lane.archiveAndReclaim", LANE_GIT_WRITE_ACTION_TIMEOUT_MS],
  ["lane.delete", LANE_GIT_WRITE_ACTION_TIMEOUT_MS],
  ["pr.createLaneFromPrBranch", LANE_GIT_WRITE_ACTION_TIMEOUT_MS],
  ["chat.cancelLaunch", CHAT_CANCEL_LAUNCH_TIMEOUT_MS],
  ["archive.restore", ARCHIVE_RESTORE_TIMEOUT_MS],
  ["archive.delete", ARCHIVE_DELETE_TIMEOUT_MS],
  ["lane.applyTemplate", LANE_ENV_SETUP_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["ios_simulator.renderPreview", IOS_SIMULATOR_PREVIEW_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["ios_simulator.renderCurrentPreview", IOS_SIMULATOR_PREVIEW_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["ios_simulator.ensurePreviewWorkspace", IOS_SIMULATOR_PREVIEW_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["ios_simulator.runTests", IOS_SIMULATOR_RUN_TESTS_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["ios_simulator.deviceCleanup", IOS_SIMULATOR_DEVICE_CLEANUP_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["ios_simulator.runtimeDelete", IOS_SIMULATOR_DEVICE_CLEANUP_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["ios_simulator.requestRender", IOS_SIMULATOR_DEVICE_CLEANUP_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["ios_simulator.runtimePrune", IOS_SIMULATOR_DEVICE_CLEANUP_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["ios_simulator.derivedDataList", IOS_SIMULATOR_DEVICE_CLEANUP_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["ios_simulator.derivedDataDelete", IOS_SIMULATOR_DEVICE_CLEANUP_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["ios_simulator.xcodeRunFirstLaunch", IOS_SIMULATOR_DEVICE_CLEANUP_REMOTE_TRANSPORT_TIMEOUT_MS],
  // `foreground --wait` asks for up to 30s; the replay-safe 25s default ended it early.
  ["ios_simulator.getForegroundApp", 60_000],
  // A lease waits in line for up to nine minutes.
  ["ios_simulator.deviceLease", IOS_SIMULATOR_LAUNCH_REMOTE_TRANSPORT_TIMEOUT_MS],
  // Windows Desktop actions that wait on a person at the Windows PC (UAC,
  // the password dialog, Windows' sign-in window). From another machine the
  // 30s default reported a timeout while Windows was still waiting.
  ["mac_desktop.start", WINDOWS_DESKTOP_INTERACTIVE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["mac_desktop.setupWindows", WINDOWS_DESKTOP_INTERACTIVE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["mac_desktop.takeoverWindows", WINDOWS_DESKTOP_INTERACTIVE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["mac_desktop.useSharedDesktop", WINDOWS_DESKTOP_INTERACTIVE_REMOTE_TRANSPORT_TIMEOUT_MS],
  // Waits on the user's answer to the shared-seat card, then the start.
  ["mac_desktop.requestSharedDesktop", WINDOWS_DESKTOP_INTERACTIVE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["mac_desktop.requestInputLease", WINDOWS_DESKTOP_INTERACTIVE_REMOTE_TRANSPORT_TIMEOUT_MS],
  // A long Windows `type` is typed one character at a time.
  ["mac_desktop.type", WINDOWS_DESKTOP_TYPE_REMOTE_TRANSPORT_TIMEOUT_MS],
  // An Android boot on the other machine (a Windows or Linux brain hosting
  // the lane's emulator); see ANDROID_EMULATOR_LIFECYCLE_TIMEOUT_MS.
  ["android_emulator.createDevice", ANDROID_EMULATOR_LIFECYCLE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.attachDevice", ANDROID_EMULATOR_LIFECYCLE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.start", ANDROID_EMULATOR_LIFECYCLE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.stop", ANDROID_EMULATOR_LIFECYCLE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.releaseDevice", ANDROID_EMULATOR_LIFECYCLE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.devicePromote", ANDROID_EMULATOR_LIFECYCLE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.deleteDevice", ANDROID_EMULATOR_LIFECYCLE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.getSdkSetupPlan", ANDROID_EMULATOR_LIFECYCLE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.requestRender", ANDROID_EMULATOR_LIFECYCLE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.attachRenderProof", ANDROID_EMULATOR_LIFECYCLE_REMOTE_TRANSPORT_TIMEOUT_MS],
  // P1 agent suite: a Gradle build, the UI tree verbs and a lease wait on
  // the emulator's machine; see ANDROID_EMULATOR_BUILD_TIMEOUT_MS.
  ["android_emulator.installApp", ANDROID_EMULATOR_BUILD_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.launchApp", ANDROID_EMULATOR_BUILD_REMOTE_TRANSPORT_TIMEOUT_MS],
  // P3: see the same rows in localRuntimeTimeoutPolicy.ts.
  ["android_emulator.runInstrumentationTests", ANDROID_EMULATOR_BUILD_REMOTE_TRANSPORT_TIMEOUT_MS],
  // P3: a Compose preview builds the module (the first one also downloads the preview pack).
  ["android_emulator.listComposePreviews", ANDROID_EMULATOR_BUILD_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.renderComposePreviews", ANDROID_EMULATOR_BUILD_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.listSystemImages", ANDROID_EMULATOR_LIFECYCLE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.removeSystemImage", ANDROID_EMULATOR_LIFECYCLE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.installSystemImage", ANDROID_EMULATOR_LIFECYCLE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.getScreenSnapshot", ANDROID_EMULATOR_UI_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.findElement", ANDROID_EMULATOR_UI_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.tapElement", ANDROID_EMULATOR_UI_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.fillElement", ANDROID_EMULATOR_UI_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.waitForElement", ANDROID_EMULATOR_UI_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.assertVisible", ANDROID_EMULATOR_UI_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.captureProofBundle", ANDROID_EMULATOR_UI_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.deviceLease", ANDROID_EMULATOR_LEASE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.recordStart", ANDROID_EMULATOR_UI_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.readLog", ANDROID_EMULATOR_UI_REMOTE_TRANSPORT_TIMEOUT_MS],
  // Parity: see the local table (localRuntimeTimeoutPolicy.ts).
  ["android_emulator.deviceCleanup", ANDROID_EMULATOR_LIFECYCLE_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.relaunchApp", ANDROID_EMULATOR_UI_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.getForegroundApp", ANDROID_EMULATOR_UI_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.inspectPoint", ANDROID_EMULATOR_UI_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.selectPoint", ANDROID_EMULATOR_UI_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.storeScreenshots", ANDROID_EMULATOR_UI_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.windowLayout", ANDROID_EMULATOR_UI_REMOTE_TRANSPORT_TIMEOUT_MS],
  ["android_emulator.recordStop", ANDROID_EMULATOR_RECORD_STOP_REMOTE_TRANSPORT_TIMEOUT_MS],
]);
const CONNECT_FAILURE_BASE_BACKOFF_MS = 3_000;
const CONNECT_FAILURE_MAX_BACKOFF_MS = 15_000;
const LOCAL_FORWARD_HOST = "127.0.0.1";

/** Project-scoped sync RPCs that are safe to replay after a reconnect. */
const RETRYABLE_REMOTE_SYNC_METHODS = new Set([
  "sync.getStatus",
  "sync.refreshDiscovery",
  "sync.listDevices",
  "sync.getTransferReadiness",
  "sync.getPin",
  "sync.getRuntimeName",
  "sync.setActiveLanePresence",
  "modelPicker.getFavorites",
  "modelPicker.getRecents",
]);

const MACHINE_PROJECT_METHOD_CAPABILITY = new Map<string, RemoteRuntimeMachineProjectCapability>([
  ["projects.browseDirectories", "browseDirectories"],
  ["projects.getDetail", "getDetail"],
  ["projects.getWorkSummary", "getWorkSummary"],
  ["projects.getDefaultParentDir", "getDefaultParentDir"],
  ["projects.getHandoffStoragePreflight", "handoffStoragePreflight"],
  ["projects.create", "create"],
  ["projects.clone", "clone"],
  ["projects.listMyGitHubRepos", "listMyGitHubRepos"],
  ["projects.setIcon", "setIcon"],
  ["projects.removeIcon", "setIcon"],
  ["projects.inspectRemoval", "removeCopy"],
  ["projects.removeCopy", "removeCopy"],
  ["projects.copySize", "copySize"],
  ["projects.accountList", "accountList"],
]);

const MACHINE_PROJECT_CAPABILITY_LABEL: Record<RemoteRuntimeMachineProjectCapability, string> = {
  browseDirectories: "browsing remote directories",
  getDetail: "reading remote project details",
  getWorkSummary: "checking remote worktree state",
  getDefaultParentDir: "reading the default remote project folder",
  handoffStoragePreflight: "checking remote handoff storage",
  create: "creating remote projects",
  clone: "cloning remote projects",
  listMyGitHubRepos: "listing GitHub repositories on the remote machine",
  setIcon: "changing project icons",
  removeCopy: "removing projects with their folders",
  copySize: "measuring a project's size",
  accountList: "reading the account's project list",
};

/**
 * Which machine and account a kept read result belongs to: the paired host's
 * device id (an SSH target's address) and the target's account owner. A target
 * id re-paired to another machine or account gets a new scope.
 */
function conditionalResultScope(target: RemoteRuntimeTarget): string {
  const machine = target.pairedMachine?.hostIdentity
    ?? `${target.hostname ?? ""}:${target.port ?? ""}`;
  return `${machine}|${target.accountOwnerUserId ?? ""}`;
}

function shouldRetryRemoteRuntimeAction(
  request: RemoteRuntimeActionRequest,
): boolean {
  return isReplaySafeAdeAction(request.domain, request.action);
}

/**
 * A send with a client id that the brain answers once: a chat send to a brain
 * that drops a repeat of an id it has seen (`clientSendDedupe`), or text for an
 * agent CLI (`chat.typeIntoCli` with a `clientMessageId`) to a brain that
 * advertises `agentCliTypeNow`, whose one answer ledger covers both `when`
 * modes. Sending it again is safe: the brain answers a repeat
 * with the first send's result and types or writes no second copy. So a send
 * whose answer a dropped link lost goes out again after the reconnect, instead
 * of ending as "outcome unknown" and a second copy from the person's retry.
 */
export function isDedupedSend(
  request: RemoteRuntimeActionRequest,
  capabilities: Pick<RemoteRuntimeCapabilities, "clientSendDedupe" | "agentCliTypeNow" | "threadCommentClientDedupe"> | null | undefined,
): boolean {
  if (!chatWriteDedupeId(request.domain, request.action, request.args)) return false;
  switch (request.action) {
    case "sendMessage":
      return capabilities?.clientSendDedupe === true;
    case "typeIntoCli":
      return capabilities?.agentCliTypeNow === true;
    case "createThreadComment":
      return capabilities?.threadCommentClientDedupe === true;
    case "deleteThreadComment":
      return true;
    default:
      return false;
  }
}

/**
 * Long actions a desktop follows by job id instead of one open request
 * (`BACKGROUND_JOB_PARAM`), against a brain that announces
 * `backgroundActionJobs`. One request held open for minutes ends as "outcome
 * unknown" on the first drop, and a retry finds the work half done or
 * "already running". Followed, each call waits at most `FOLLOW_WAIT_MS` on
 * the other machine, and a call sent again after a drop joins the same run.
 * Not here: `lane.delete` (its own follow, `laneDeleteFollow.ts`), leases and
 * starts whose stop follows the connection.
 */
const FOLLOWED_REMOTE_ACTIONS: ReadonlySet<string> = new Set([
  "lane.create",
  "lane.importBranch",
  "lane.restoreDeletedLane",
  "lane.switchBranch",
  "lane.unarchive",
  "lane.archive",
  "lane.archiveAndReclaim",
  "lane.pushCloudStartBranch",
  "lane.initEnv",
  "lane.applyTemplate",
  "git.checkoutBranch",
  "git.pull",
  "pr.createLaneFromPrBranch",
  "pr.land",
  "archive.restore",
  "archive.delete",
  "file.deletePath",
]);
const FOLLOW_WAIT_MS = 20_000;
/** One followed call: its wait on the other machine, plus the slowest round trip. */
const FOLLOW_CALL_RPC_TIMEOUT_MS = FOLLOW_WAIT_MS + 25_000;
/** Without a budget of its own, a followed action gets this long in all. */
const FOLLOW_DEFAULT_BUDGET_MS = 10 * 60_000;
const FOLLOW_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000] as const;

/** The other machine answered "still running": send the same call again. */
class BackgroundJobStillRunning extends Error {}

/**
 * Work waits while the other machine still runs it
 * (`shared/runningRequests.ts`); its budget is only when it first asks. So
 * work with no budget of its own asks early (it used to end at the renderer's
 * 30s IPC timer). A machine that went to sleep or a link that dropped leaves
 * that check unanswered and fails about as soon as before, while real work
 * goes on. A replay-safe read keeps a plain budget.
 */
function remoteRuntimeActionCallOptions(
  request: RemoteRuntimeActionRequest,
): { timeoutMs: number; waitWhileRunning?: true; timeoutWithoutCheckMs?: number } {
  const budgetMs = LONG_RUNNING_REMOTE_RUNTIME_ACTION_TIMEOUTS.get(
    `${request.domain}.${request.action}`,
  );
  if (!actionWaitsWhileRunning(request.domain, request.action)) {
    return { timeoutMs: budgetMs ?? REMOTE_ACTION_RPC_TIMEOUT_MS };
  }
  return budgetMs !== undefined
    ? { timeoutMs: budgetMs, waitWhileRunning: true }
    : {
        timeoutMs: REMOTE_ACTION_RPC_TIMEOUT_MS,
        waitWhileRunning: true,
        timeoutWithoutCheckMs: REMOTE_ACTION_WITHOUT_CHECK_RPC_TIMEOUT_MS,
      };
}

function normalizeForwardRemoteHost(value: string | null | undefined): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed || "127.0.0.1";
}

/** How long a refused SSH forward waits for the browser's first bytes. */
const SSH_FAILURE_PAGE_WAIT_MS = 2_000;

function isIpv4LoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === "127.0.0.1" || normalized === "localhost";
}

function normalizeForwardPort(value: unknown): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`Remote port must be an integer from 1 to 65535 (received ${String(value)}).`);
  }
  return port;
}

function portForwardKey(targetId: string, remoteHost: string, remotePort: number): string {
  return `${targetId}\0${remoteHost}\0${remotePort}`;
}

/** Builds an SSH-only view of a paired target from explicit, non-relay routes. */
function pairedSshFallbackTarget(
  target: RemoteRuntimeTarget,
  pairedStore: DesktopPairedMachineStore,
): RemoteRuntimeTarget | null {
  const credentials = target.pairedMachine
    ? pairedStore.getForReference(target.pairedMachine)
    : null;
  const relayHosts = new Set<string>();
  for (const endpoint of credentials?.endpoints ?? []) {
    try {
      if (classifyPairedRuntimeEndpoint(endpoint, credentials?.relayUrl) === "relay") {
        relayHosts.add(new URL(endpoint).hostname.toLowerCase());
      }
    } catch {
      // Invalid endpoints are already ignored by the paired-machine store.
    }
  }
  const routes = (target.routes ?? []).filter(
    (route) => route.source === "manual"
      && !relayHosts.has(route.hostname.trim().toLowerCase()),
  );
  const primary = routes[0];
  if (!primary) return null;
  return {
    ...target,
    hostname: primary.hostname,
    port: primary.port ?? target.port,
    routes,
  };
}

function destroyAcceptedSocket(socket: net.Socket, error: Error): void {
  if (socket.listenerCount("error") === 0) {
    socket.once("error", () => {});
  }
  socket.destroy(error);
}

function snapshotPortForward(entry: LocalPortForwardEntry): RemoteRuntimePortForward {
  const {
    targetId,
    remoteHost,
    remotePort,
    localHost,
    localPort,
    localUrl,
    label,
    createdAt,
    lastUsedAt,
  } = entry;
  return {
    targetId,
    remoteHost,
    remotePort,
    localHost,
    localPort,
    localUrl,
    label,
    createdAt,
    lastUsedAt,
  };
}

function assertMachineProjectCapability(entry: PoolEntry, method: string): void {
  const capability = MACHINE_PROJECT_METHOD_CAPABILITY.get(method);
  if (!capability) return;
  if (entry.result.capabilities?.machineProjects?.[capability] === true) return;
  const version = entry.result.version ? ` ${entry.result.version}` : "";
  throw new Error(
    `Remote ${BRAND.NAME} service${version} does not support ${MACHINE_PROJECT_CAPABILITY_LABEL[capability]}. ` +
      `Update ${BRAND.NAME} on that machine, or connect with a runtime that advertises this project capability.`,
  );
}

function optionalRemoteActionFallbackResult(
  request: RemoteRuntimeActionRequest,
): RemoteRuntimeActionResult | null {
  if (request.domain === "file" && request.action === "refreshGitDecorations") {
    const args = request.args && typeof request.args === "object" && !Array.isArray(request.args)
      ? request.args as Record<string, unknown>
      : {};
    const workspaceId = typeof args.workspaceId === "string" && args.workspaceId.trim()
      ? args.workspaceId.trim()
      : "primary";
    return {
      domain: "file",
      action: "refreshGitDecorations",
      result: {
        workspaceId,
        files: [],
        directories: [],
      },
      statusHints: {
        optionalActionMissing: true,
      },
    };
  }
  return null;
}

function isRemoteActionNotCallableMessage(message: string): boolean {
  return /not callable|not exposed|not available|unknown action/i.test(message);
}

function isRemoteActionNotCallableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return isRemoteActionNotCallableMessage(message);
}

function unsupportedOptionalActionKey(
  targetId: string,
  projectId: string,
  request: RemoteRuntimeActionRequest,
): string {
  return `${targetId}\0${projectId}\0${request.domain}.${request.action}`;
}

export class RemoteConnectionPool {
  private readonly entries = new Map<string, Promise<PoolEntry>>();
  private readonly localPortForwards = new Map<
    string,
    Promise<LocalPortForwardEntry>
  >();
  private readonly unsupportedOptionalActionKeys = new Set<string>();
  private readonly conditionalResults = new ConditionalActionCache();
  private readonly pendingDisconnects = new Set<string>();
  private readonly resolvedEntryPromises = new Set<Promise<PoolEntry>>();
  /** Who started each dial, so a person who joins a background one can be served as theirs. */
  private readonly entryInitiators = new WeakMap<Promise<PoolEntry>, RemoteConnectInitiator>();
  private readonly connectFailureBackoffByTargetId = new Map<
    string,
    ConnectFailureBackoff
  >();
  private readonly disconnectGenerationByTargetId = new Map<string, number>();
  private readonly pendingDialAbortByTargetId = new Map<string, AbortController>();
  private readonly relayAccountOwnerByTargetId = new Map<string, string>();
  /**
   * Whether each target's host answered connection probes at its last
   * connect. Kept across disconnects, so a reconnect still in flight knows
   * the host it is reaching.
   */
  private readonly hostAcceptsProbesByTargetId = new Map<string, boolean>();
  /** How each target's latest resolved connection reached it. */
  private readonly resolvedTransportByTargetId = new Map<string, PoolEntry["transport"]>();
  /** The service's last measured round trip per machine (`setLinkRoundTripReader`). */
  private linkRoundTripMs: ((targetId: string) => number | null) | null = null;
  /** Upload meter per machine, so a paste starts at the rate the last one measured. */
  private readonly uploadMeterByTargetId = new Map<string, LinkMeter>();
  /** The live connection's client per machine: the link summary log, its liveness, a ping on it (`pingOpenLink`). */
  private readonly clientByTargetId = new Map<string, RuntimeRpcClient>();
  /** The link check out per machine: maintenance, a waiting call and a timed-out call share it. */
  private readonly linkChecks = new SharedLinkChecks();
  private readonly evictionListeners = new Set<
    (targetId: string, error: Error) => void
  >();
  private readonly connectedListeners = new Set<
    (targetId: string, result: RemoteRuntimeConnectResult) => void
  >();
  private readonly hostStorageWaitListeners = new Set<
    (targetId: string, wait: RemoteRuntimeHostStorageWait | null) => void
  >();
  private readonly hostUpdatingListeners = new Set<
    (targetId: string, updating: RemoteRuntimeHostUpdating | null) => void
  >();
  private readonly portForwardInvalidationListeners = new Set<
    (targetId: string) => void
  >();

  private readonly dialFailedListeners = new Set<(targetId: string, error: unknown) => void>();

  constructor(
    private readonly registry: RemoteTargetRegistry,
    private readonly appVersion: string,
    private readonly pairedStore: DesktopPairedMachineStore = new DesktopPairedMachineStore(),
    private readonly options: {
      getAccountRelayProof?: () => Promise<{
        userId: string;
        token: string;
      } | null>;
    } = {},
  ) {}

  async connect(
    target: RemoteRuntimeTarget,
    options: RemoteConnectionPoolConnectOptions,
  ): Promise<RemoteRuntimeConnectResult> {
    return (await this.connectEntry(target, options)).result;
  }

  /** Every dial that failed, whoever started it: a Connect press or a call that found the link gone. */
  onDialFailed(listener: (targetId: string, error: unknown) => void): () => void {
    this.dialFailedListeners.add(listener);
    return () => {
      this.dialFailedListeners.delete(listener);
    };
  }

  /**
   * Every connection that opens, including the quiet reconnect a call makes
   * after the machine restarted. Its result carries the version the machine
   * runs now, which is how a finished update is seen.
   */
  onEntryConnected(listener: (targetId: string, result: RemoteRuntimeConnectResult) => void): () => void {
    this.connectedListeners.add(listener);
    return () => {
      this.connectedListeners.delete(listener);
    };
  }

  /**
   * A paired machine's live word on its project folders: set when one stops
   * answering (a permission prompt on its screen), null when they all answer.
   * Read from its `host_health` pushes, so it arrives while the connection stays up.
   */
  onHostStorageWait(listener: (targetId: string, wait: RemoteRuntimeHostStorageWait | null) => void): () => void {
    this.hostStorageWaitListeners.add(listener);
    return () => {
      this.hostStorageWaitListeners.delete(listener);
    };
  }

  /**
   * A paired machine said it is stopping to install an update, or (null) that
   * the install was called off. Read from `host_health` pushes that carry the
   * `updating` key; an older host's push without it changes nothing.
   */
  onHostUpdatingChange(listener: (targetId: string, updating: RemoteRuntimeHostUpdating | null) => void): () => void {
    this.hostUpdatingListeners.add(listener);
    return () => {
      this.hostUpdatingListeners.delete(listener);
    };
  }

  onEntryEvicted(listener: (targetId: string, error: Error) => void): () => void {
    this.evictionListeners.add(listener);
    return () => {
      this.evictionListeners.delete(listener);
    };
  }

  /** Tells the eviction listeners a connection is gone that closed no socket (`withEntryForTarget`). */
  private notifyEntryEvicted(targetId: string, error: Error): void {
    for (const listener of [...this.evictionListeners]) {
      try {
        listener(targetId, error);
      } catch (listenerError) {
        // Best-effort for the other listeners, but a listener that throws is a
        // defect: the machine may not show as reconnecting.
        captureError(listenerError, { fingerprint: ["remote-connection-pool", "entry-evicted-listener"] });
      }
    }
  }

  /**
   * Every loopback forward this target had is gone.
   *
   * Fires on both teardown paths — an explicit `disconnect()` and an eviction
   * when the transport drops — because a forward's local listener does not
   * outlive the connection that carried it: the paired client disposes its
   * listeners on transport close, and SSH forwards are closed here. Anything
   * that remembers a `localPort` for this machine (the browser's
   * remote-origin registry, the preload's in-flight forward de-dupe) is stale
   * the moment this fires, and the OS is free to hand that port number to an
   * unrelated local server.
   */
  onPortForwardsInvalidated(listener: (targetId: string) => void): () => void {
    this.portForwardInvalidationListeners.add(listener);
    return () => {
      this.portForwardInvalidationListeners.delete(listener);
    };
  }

  private notifyPortForwardsInvalidated(targetId: string): void {
    for (const listener of [...this.portForwardInvalidationListeners]) {
      try {
        listener(targetId);
      } catch {
        // Lifecycle notifications are best-effort.
      }
    }
  }

  private async connectEntry(
    target: RemoteRuntimeTarget,
    options: RemoteConnectionPoolConnectOptions,
  ): Promise<PoolEntry> {
    const existing = this.entries.get(target.id);
    if (existing) {
      this.pendingDisconnects.delete(target.id);
      if (options.initiatedBy !== "user" || this.entryInitiators.get(existing) !== "background") {
        return await existing;
      }
      // A person's connect that joined a background dial: that dial could not
      // start the brain. If that is why it failed, dial once more as theirs.
      const joinedAbandoned = this.dialAbandonedCheck(target.id);
      try {
        return await existing;
      } catch (error) {
        if (joinedAbandoned() || !isBrainStartableByUserError(error)) throw error;
        // Another person's connect may already have started that dial: join it.
        return await this.connectEntry(this.registry.get(target.id) ?? target, {
          ...options,
          bypassFailureBackoff: true,
        });
      }
    }
    if (options.bypassFailureBackoff) {
      this.connectFailureBackoffByTargetId.delete(target.id);
    } else {
      this.assertConnectNotBackingOff(target.id);
    }
    const dialAbort = options.relayWaitForHostMs ? new AbortController() : undefined;
    if (dialAbort) {
      this.pendingDialAbortByTargetId.set(target.id, dialAbort);
    }
    const pending = this.bootstrapTarget(target, {
      initiatedBy: options.initiatedBy,
      isAbandoned: this.dialAbandonedCheck(target.id),
    }, {
      relayWaitForHostMs: options.relayWaitForHostMs,
      signal: dialAbort?.signal,
    });
    let entryPromise: Promise<PoolEntry>;
    entryPromise = pending.then(async (entry) => {
      const needsLatencyProbe = Boolean(entry.result.route && entry.result.route.latencyMs == null);
      this.clearUnsupportedOptionalActionsForTarget(target.id);
      this.connectFailureBackoffByTargetId.delete(target.id);
      if (entry.transport === "paired" && entry.relayAccountOwnerUserId) {
        this.relayAccountOwnerByTargetId.set(
          target.id,
          entry.relayAccountOwnerUserId,
        );
      } else {
        this.relayAccountOwnerByTargetId.delete(target.id);
      }
      this.resolvedTransportByTargetId.set(target.id, entry.transport);
      this.clientByTargetId.set(target.id, entry.client);
      if (entry.transport === "paired") {
        this.hostAcceptsProbesByTargetId.set(
          target.id,
          entry.pairedTransport.connection.hello?.features?.connectionProbe === true,
        );
      }
      this.resolvedEntryPromises.add(entryPromise);
      this.attachEntryLifecycle(target.id, entryPromise, entry);
      if (needsLatencyProbe && entry.result.route) {
        // Measure optional route latency asynchronously so cold connects never
        // stall queued actions by an extra round trip.
        const startedAt = Date.now();
        void Promise.resolve().then(() => entry.client.call("ping", {}, { timeoutMs: 5_000 })).then(() => {
          if (this.entries.get(target.id) !== entryPromise || !entry.result.route) return;
          entry.result = {
            ...entry.result,
            route: {
              ...entry.result.route,
              latencyMs: Math.max(0, Date.now() - startedAt),
            },
          };
        }).catch(() => {
          // Latency is optional; connection lifecycle listeners evict dead transports.
        });
      }
      for (const listener of [...this.connectedListeners]) {
        try {
          listener(target.id, entry.result);
        } catch (error) {
          // The connection still stands; a listener that throws is a bug in
          // the listener, reported, not a failed connect.
          captureError(error, { fingerprint: ["remote-connection-pool", "entry-connected-listener"] });
        }
      }
      return entry;
    });
    this.entries.set(target.id, entryPromise);
    this.entryInitiators.set(entryPromise, options.initiatedBy);
    try {
      return await entryPromise;
    } catch (error) {
      if (this.entries.get(target.id) === entryPromise) {
        this.entries.delete(target.id);
        this.pendingDisconnects.delete(target.id);
        this.relayAccountOwnerByTargetId.delete(target.id);
      }
      this.resolvedEntryPromises.delete(entryPromise);
      if (!dialAbort?.signal.aborted) {
        this.noteConnectFailure(target.id, error, isUserActionConnectFailure(target, error));
        for (const listener of [...this.dialFailedListeners]) {
          try {
            listener(target.id, error);
          } catch (listenerError) {
            // Reporting a failed dial must not replace the failure the caller gets.
            captureError(listenerError, { fingerprint: ["remote-connection-pool", "dial-failed-listener"] });
          }
        }
      }
      throw error;
    } finally {
      if (dialAbort && this.pendingDialAbortByTargetId.get(target.id) === dialAbort) {
        this.pendingDialAbortByTargetId.delete(target.id);
      }
    }
  }

  /**
   * Whether a dial started now has since been given up: the target was
   * disconnected (its disconnect generation moved on) or removed.
   */
  private dialAbandonedCheck(targetId: string): () => boolean {
    const disconnectGeneration = this.disconnectGenerationByTargetId.get(targetId) ?? 0;
    return () =>
      (this.disconnectGenerationByTargetId.get(targetId) ?? 0) !== disconnectGeneration
      || this.registry.get(targetId) == null;
  }

  private async bootstrapTarget(
    target: RemoteRuntimeTarget,
    connect: RemoteConnectIntent,
    dialOptions?: { relayWaitForHostMs?: number; signal?: AbortSignal },
  ): Promise<PoolEntry> {
    let sshTarget = target;
    let pairedDiagnostic: PairedRuntimeRouteDiagnostic | undefined;
    if (target.transport === "paired") {
      try {
        const paired = await bootstrapPairedRuntime({
          target,
          registry: this.registry,
          pairedStore: this.pairedStore,
          appVersion: this.appVersion,
          options: {
            getAccountRelayProof: this.options.getAccountRelayProof,
            relayWaitForHostMs: dialOptions?.relayWaitForHostMs,
            signal: dialOptions?.signal,
          },
        });
        if (paired.relayAccountOwnerUserId) {
          const refreshedProof = await this.options.getAccountRelayProof?.()
            .catch(() => null) ?? null;
          if (refreshedProof?.userId.trim() !== paired.relayAccountOwnerUserId) {
            paired.portForwardClient.dispose(false);
            paired.client.close();
            throw new PairedRuntimeRelayAuthRequiredError(
              `Your ${BRAND.NAME} account changed before the Relay connection finished.`,
            );
          }
        }
        return {
          client: paired.client,
          transport: "paired",
          pairedPortForwardClient: paired.portForwardClient,
          pairedTransport: paired.transport,
          relayAccountOwnerUserId: paired.relayAccountOwnerUserId,
          result: paired.result,
        };
      } catch (error) {
        if (dialOptions?.signal?.aborted) {
          throw error;
        }
        // Paired transport and compatibility failures fall through only when
        // discovery or the user supplied an explicit non-relay SSH route.
        const fallbackTarget = pairedSshFallbackTarget(target, this.pairedStore);
        const canFallBackToSsh = fallbackTarget != null && (
          error instanceof PairedRuntimeTransportUnavailableError
          || error instanceof PairedRuntimeCompatibilityError
          || error instanceof PairedRuntimeRelayAuthRequiredError
        );
        if (!canFallBackToSsh) {
          throw error;
        }
        sshTarget = fallbackTarget;
        pairedDiagnostic = (error as { diagnostic?: PairedRuntimeRouteDiagnostic }).diagnostic;
        const trustStatus = await getSshHostKeyTrustForTarget(sshTarget);
        if (trustStatus.state !== "trusted") {
          throw new PairedRuntimeSshTrustRequiredError(trustStatus);
        }
      }
    }

    const ssh = await bootstrapRemoteRuntime({
      target: sshTarget,
      registry: this.registry,
      resourcesPath: process.resourcesPath ?? app.getAppPath(),
      appVersion: this.appVersion,
      pairedStore: this.pairedStore,
      connect,
    }).catch((sshError: unknown) => {
      // The failed dial's report still lists the routes tried before SSH.
      if (pairedDiagnostic && sshError instanceof Error) Object.assign(sshError, { diagnostic: pairedDiagnostic });
      throw sshError;
    });
    return {
      client: ssh.client,
      transport: "ssh",
      ssh: ssh.ssh,
      result: ssh.result,
    };
  }

  async projects(targetId: string): Promise<unknown> {
    const entry = await this.requireEntry(targetId);
    return await entry.client.call("projects.list", {}, { timeoutMs: REMOTE_RUNTIME_PROJECT_LIST_TIMEOUT_MS });
  }

  async projectsForTarget(
    target: RemoteRuntimeTarget,
    options: { onPhase?: (phase: RemoteEventSetupPhase) => void } = {},
  ): Promise<unknown> {
    return await this.withEntryForTarget(
      target,
      (entry) => entry.client.call("projects.list", {}, { timeoutMs: REMOTE_RUNTIME_PROJECT_LIST_TIMEOUT_MS }),
      { retryOnConnectionError: true, phases: { onPhase: options.onPhase, operation: "list_projects" } },
    );
  }

  /**
   * One machine-level event stream on the target's brain (no project): a
   * scout's chat push (`bots.subscribeChatEvents`). Same contract as the
   * local pool's `subscribeMachineEvents` (`machineEventSubscription.ts`).
   */
  async subscribeMachineEventsForTarget(
    target: RemoteRuntimeTarget,
    request: MachineEventRequest,
    onEvent: (payload: Record<string, unknown>) => void,
    onEnded: () => void,
  ): Promise<() => void> {
    return await this.withEntryForTarget(
      target,
      (entry) => subscribeMachineEvents(entry.client, request, onEvent, onEnded),
      { retryOnConnectionError: true, isRetryableError: isRemoteRuntimeStreamFailure },
    );
  }

  async callMachineForTarget(
    target: RemoteRuntimeTarget,
    method: string,
    params: Record<string, unknown> = {},
    options: { retryOnConnectionError?: boolean; timeoutMs?: number } = {},
  ): Promise<unknown> {
    return await this.withEntryForTarget(
      target,
      (entry) => {
        assertMachineProjectCapability(entry, method);
        return options.timeoutMs
          ? entry.client.call(method, params, { timeoutMs: options.timeoutMs })
          : entry.client.call(method, params);
      },
      { retryOnConnectionError: options.retryOnConnectionError ?? true },
    );
  }

  async addProject(
    targetId: string,
    rootPath: string,
  ): Promise<RemoteRuntimeProjectRecord> {
    const entry = await this.requireEntry(targetId);
    return await this.addProjectWithEntry(entry, rootPath);
  }

  async addProjectForTarget(
    target: RemoteRuntimeTarget,
    rootPath: string,
  ): Promise<RemoteRuntimeProjectRecord> {
    const entry = await this.connectEntry(target, { initiatedBy: "background" });
    return await this.addProjectWithEntry(entry, rootPath);
  }

  async callAction(
    targetId: string,
    projectId: string,
    request: RemoteRuntimeActionRequest,
  ): Promise<RemoteRuntimeActionResult> {
    const entry = await this.requireEntry(targetId);
    assertRequiredActionRoute(entry, request.requiredRouteKind);
    return await this.callActionWithEntry(entry, projectId, request);
  }

  /**
   * The HTTP attachment-upload route this target advertises, or null when it
   * has none. Null is an ordinary answer — an SSH target, a relay-routed
   * paired target, and a host older than the feature all return it, and every
   * caller falls back to the base64 command path.
   */
  async getAttachmentUploadRoute(targetId: string): Promise<RemoteAttachmentUploadRoute | null> {
    const entry = await this.requireEntry(targetId);
    if (entry.transport !== "paired") return null;
    return resolveRemoteAttachmentUploadRoute({
      endpoint: entry.pairedTransport.connection.endpoint,
      hello: entry.pairedTransport.connection.hello,
    });
  }

  async callActionForTarget(
    target: RemoteRuntimeTarget,
    projectId: string,
    request: RemoteRuntimeActionRequest,
  ): Promise<RemoteRuntimeActionResult> {
    const parted = await this.saveAttachmentInParts(target, projectId, request);
    if (parted) return parted;
    const followed = await this.followLongAction(target, projectId, request);
    if (followed) return followed;
    return await this.withEntryForTarget(
      target,
      (entry) => {
        assertRequiredActionRoute(entry, request.requiredRouteKind);
        return this.callActionWithEntry(entry, projectId, request);
      },
      {
        retryOnConnectionError: (entry) => shouldRetryRemoteRuntimeAction(request)
          || isDedupedSend(request, entry.result.capabilities),
        // A send may have arrived before the link dropped. If the redial
        // fails too, that is an unknown outcome, not "can't reach": the
        // caller waits for the message instead of handing it back.
        sentWriteOnLostLink: (entry) => !shouldRetryRemoteRuntimeAction(request)
          && isDedupedSend(request, entry.result.capabilities),
      },
    );
  }

  /**
   * A long action (`FOLLOWED_REMOTE_ACTIONS`) to a brain that runs jobs:
   * sent with one job id until it answers, through drops and reconnects.
   * Null: send it as one call.
   */
  private async followLongAction(
    target: RemoteRuntimeTarget,
    projectId: string,
    request: RemoteRuntimeActionRequest,
  ): Promise<RemoteRuntimeActionResult | null> {
    const key = `${request.domain}.${request.action}`;
    if (!FOLLOWED_REMOTE_ACTIONS.has(key)) return null;
    const runsJobs = await this.withEntryForTarget(
      target,
      async (entry) => entry.result.capabilities?.backgroundActionJobs === true,
      { retryOnConnectionError: true },
    );
    if (!runsJobs) return null;
    const jobId = randomUUID();
    // How long a link that is down is waited out. A machine that keeps
    // answering "still running" is followed past it, to the same bound a
    // call that waits while it runs has (`shared/runningRequests.ts`).
    const deadline = Date.now() + (LONG_RUNNING_REMOTE_RUNTIME_ACTION_TIMEOUTS.get(key) ?? FOLLOW_DEFAULT_BUDGET_MS);
    const runningDeadline = deadline + RUNNING_REQUEST_MAX_EXTENSION_MS;
    // A person's Disconnect (or a removed machine) ends the follow: it must
    // not dial again behind their back. The connection's own redial after a
    // drop is not that — it bumps the disconnect generation — so this reads
    // the record the service writes only for a manual disconnect.
    const startedAt = Date.now();
    const tracked = this.registry.get(target.id) !== null;
    const cancelled = () => {
      const current = this.registry.get(target.id);
      if (tracked && !current) return true;
      const at = current?.manuallyDisconnectedAt;
      return typeof at === "number" && at >= startedAt;
    };
    let failures = 0;
    for (;;) {
      try {
        return await this.withEntryForTarget(
          target,
          (entry) => {
            assertRequiredActionRoute(entry, request.requiredRouteKind);
            return this.callActionWithEntry(entry, projectId, request, { jobId });
          },
          // Safe: the same job id joins the run that is already going.
          { retryOnConnectionError: true },
        );
      } catch (error) {
        if (cancelled()) throw error;
        if (error instanceof BackgroundJobStillRunning) {
          failures = 0;
          if (Date.now() > runningDeadline) throw new RemoteActionOutcomeUnknownError(true);
          continue;
        }
        const lostLink = isRemoteRuntimeConnectionError(error)
          || isRuntimeTransportTimeoutError(error)
          || error instanceof RemoteActionOutcomeUnknownError
          // A dial that could not reach the machine (unreachable, timed out) is
          // the link being down, not a refusal: keep asking. A sign-in or host
          // key refusal needs the person, so it stays fatal.
          || (error instanceof RemoteRuntimeConnectError && !isUserActionConnectFailure(target, error));
        // The action may still be running there: keep asking until its own
        // budget runs out, so a long outage does not send the person back with
        // a new job id and a second run.
        if (!lostLink || Date.now() > deadline) throw error;
        await new Promise<void>((resolve) => setTimeout(resolve, FOLLOW_RETRY_DELAYS_MS[Math.min(failures, FOLLOW_RETRY_DELAYS_MS.length - 1)]!));
        failures += 1;
      }
    }
  }

  /**
   * A paste larger than `ATTACHMENT_PARTS_MIN_BYTES`, to a brain that takes
   * parts, goes in parts (`sendAttachmentInParts`). Null: send it as one call.
   */
  private async saveAttachmentInParts(
    target: RemoteRuntimeTarget,
    projectId: string,
    request: RemoteRuntimeActionRequest,
  ): Promise<RemoteRuntimeActionResult | null> {
    if (request.domain !== "chat" || request.action !== "saveTempAttachment") return null;
    const args = request.args as { data?: unknown; filename?: unknown } | undefined;
    if (typeof args?.data !== "string" || typeof args.filename !== "string") return null;
    // Base64 is 4/3 of the bytes; decoding a small paste costs more than it saves.
    if (args.data.length < (ATTACHMENT_PARTS_MIN_BYTES * 4) / 3) return null;
    const takesParts = await this.withEntryForTarget(
      target,
      async (entry) => entry.result.capabilities?.chatAttachmentParts === true,
      { retryOnConnectionError: true },
    );
    if (!takesParts) return null;
    // On a fast, near link one call is as quick and survives as well.
    if (!linkWantsSlowPath(this.uploadMeterByTargetId.get(target.id) ?? null, this.linkRoundTripMs?.(target.id) ?? null)) return null;
    const filename = args.filename;
    let meter = this.uploadMeterByTargetId.get(target.id);
    if (!meter) {
      meter = createAttachmentUploadMeter();
      this.uploadMeterByTargetId.set(target.id, meter);
    }
    const saved = await sendAttachmentInParts({
      bytes: Buffer.from(args.data, "base64"),
      filename,
      meter,
      call: async (part) => (await this.callActionForTarget(target, projectId, {
        domain: "chat",
        action: "saveTempAttachmentPart",
        args: part,
        // The same route the whole paste asked for; a part must not slip onto
        // another one.
        requiredRouteKind: request.requiredRouteKind,
      })).result,
    });
    return { domain: "chat", action: "saveTempAttachment", result: saved, statusHints: {} };
  }

  async ensureLocalPortForward(
    targetId: string,
    request: RemoteRuntimePortForwardRequest,
  ): Promise<RemoteRuntimePortForward> {
    const remoteHost = normalizeForwardRemoteHost(request.remoteHost);
    const remotePort = normalizeForwardPort(request.remotePort);
    const activeEntry = await this.requireEntry(targetId);
    if (activeEntry.transport === "paired") {
      const forwardClient = activeEntry.pairedPortForwardClient;
      if (!forwardClient) {
        throw new Error("The paired runtime port-forward client is unavailable.");
      }
      const forward = await forwardClient.ensureForward(remoteHost, remotePort);
      return {
        targetId,
        remoteHost: forward.remoteHost,
        remotePort: forward.remotePort,
        localHost: forward.localHost,
        localPort: forward.localPort,
        localUrl: forward.localUrl,
        label: typeof request.label === "string" && request.label.trim()
          ? request.label.trim()
          : null,
        createdAt: forward.createdAt,
        lastUsedAt: forward.lastUsedAt,
      };
    }
    const key = portForwardKey(targetId, remoteHost, remotePort);
    const existing = this.localPortForwards.get(key);
    if (existing) {
      const entry = await existing.catch(() => null);
      // Validate before reuse rather than trusting the map. The `close`
      // listener that prunes this entry runs a tick after the server actually
      // stops accepting, and a rejected in-flight forward can still be sitting
      // here, so a cache hit is not on its own evidence of a live listener —
      // handing one out is how a caller ended up loading a port nothing was
      // bound to any more.
      if (entry?.server.listening) {
        entry.lastUsedAt = Date.now();
        return snapshotPortForward(entry);
      }
      if (this.localPortForwards.get(key) === existing) {
        this.localPortForwards.delete(key);
      }
    }

    const pending = (async (): Promise<LocalPortForwardEntry> => {
      await this.requireEntry(targetId);
      const createdAt = Date.now();
      const label =
        typeof request.label === "string" && request.label.trim()
          ? request.label.trim()
          : null;
      const server = net.createServer(async (socket) => {
        let activeEntryPromise = this.entries.get(targetId);
        if (!activeEntryPromise) {
          destroyAcceptedSocket(socket, new Error(`Remote target is not connected: ${targetId}`));
          return;
        }
        let activeEntry: PoolEntry;
        try {
          activeEntry = await activeEntryPromise;
          const latestEntryPromise = this.entries.get(targetId);
          if (!latestEntryPromise) {
            destroyAcceptedSocket(socket, new Error(`Remote target is not connected: ${targetId}`));
            return;
          }
          if (latestEntryPromise !== activeEntryPromise) {
            activeEntryPromise = latestEntryPromise;
            activeEntry = await activeEntryPromise;
          }
        } catch (error) {
          destroyAcceptedSocket(
            socket,
            error instanceof Error ? error : new Error(String(error)),
          );
          return;
        }
        if (activeEntry.transport !== "ssh") {
          destroyAcceptedSocket(socket, new Error("The active SSH transport is unavailable."));
          return;
        }
        const ssh = activeEntry.ssh;
        // A dev server bound only to `[::1]` (Node resolves `localhost` to
        // IPv6 first on macOS) refuses the IPv4 dial. Try the other loopback
        // before giving up, the same way the paired transport does.
        const hosts = isIpv4LoopbackHost(remoteHost) ? [remoteHost, "::1"] : [remoteHost];
        const dial = (index: number): void => {
          ssh.forwardOut(LOCAL_FORWARD_HOST, 0, hosts[index]!, remotePort, (error, stream: ClientChannel) => {
            if (error && index + 1 < hosts.length) {
              dial(index + 1);
              return;
            }
            if (error) {
              // The browser's request is buffered on this paused socket, or
              // about to be; when it is HTTP, answer with a readable page
              // rather than an empty response.
              const answer = (firstBytes: Buffer | null): void => {
                if (looksLikeHttpRequest(firstBytes)) {
                  socket.end(buildForwardFailureResponse({
                    remotePort,
                    machineLabel: activeEntry.result.target.name?.trim() || null,
                    reason: loopbackDialFailureReason(error, remotePort),
                  }));
                  return;
                }
                destroyAcceptedSocket(socket, error);
              };
              const buffered = socket.read() as Buffer | null;
              if (buffered || socket.destroyed) {
                answer(buffered);
                return;
              }
              // A client that has not spoken yet gets as long as the paired
              // transport gives it, then a plain close.
              const timer = setTimeout(() => {
                socket.off("readable", onReadable);
                answer(null);
              }, SSH_FAILURE_PAGE_WAIT_MS);
              timer.unref?.();
              const onReadable = (): void => {
                clearTimeout(timer);
                answer(socket.read() as Buffer | null);
              };
              socket.once("readable", onReadable);
              return;
            }
            const closeBoth = () => {
              try {
                socket.destroy();
              } catch {}
              try {
                stream.destroy();
              } catch {}
            };
            socket.once("error", closeBoth);
            stream.once("error", closeBoth);
            socket.once("close", closeBoth);
            stream.once("close", closeBoth);
            socket.pipe(stream).pipe(socket);
          });
        };
        dial(0);
      });

      return await new Promise<LocalPortForwardEntry>((resolve, reject) => {
        let settled = false;
        const rejectStart = (error: Error) => {
          if (settled) return;
          settled = true;
          try {
            server.close();
          } catch {}
          reject(error);
        };
        server.once("error", rejectStart);
        server.listen(0, LOCAL_FORWARD_HOST, () => {
          if (settled) return;
          server.off("error", rejectStart);
          const address = server.address();
          if (!address || typeof address === "string") {
            rejectStart(new Error("Local remote-preview forward did not bind to a TCP port."));
            return;
          }
          settled = true;
          const localPort = address.port;
          const forward: LocalPortForwardEntry = {
            targetId,
            remoteHost,
            remotePort,
            localHost: LOCAL_FORWARD_HOST,
            localPort,
            localUrl: `http://${LOCAL_FORWARD_HOST}:${localPort}`,
            label,
            createdAt,
            lastUsedAt: createdAt,
            server,
          };
          resolve(forward);
        });
      });
    })();
    this.localPortForwards.set(key, pending);
    try {
      const forward = await pending;
      forward.server.once("close", () => {
        if (this.localPortForwards.get(key) === pending) {
          this.localPortForwards.delete(key);
        }
      });
      return snapshotPortForward(forward);
    } catch (error) {
      if (this.localPortForwards.get(key) === pending) {
        this.localPortForwards.delete(key);
      }
      throw error;
    }
  }

  async callSyncForTarget(
    target: RemoteRuntimeTarget,
    projectId: string,
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<unknown> {
    let step: RemoteEventSetupPhase = "connect";
    // Set once the caller has its answer (the deadline included). A dial that
    // finishes later stays shared with other calls, but this call never sends
    // its method then: a `sync.connectToBrain` sent after the caller was told
    // it failed would still change the other machine's connection.
    let settled = false;
    const call = this.withEntryForTarget(
      target,
      (entry) => {
        if (settled) {
          return Promise.reject(new RemoteSyncCallTimeoutError(target.name, method, step, REMOTE_RUNTIME_SYNC_DEADLINE_MS));
        }
        return entry.client.call(method, {
          ...params,
          projectId,
        }, { timeoutMs: REMOTE_RUNTIME_SYNC_CALL_TIMEOUT_MS });
      },
      {
        retryOnConnectionError: RETRYABLE_REMOTE_SYNC_METHODS.has(method),
        phases: { onPhase: (phase) => { step = phase; }, operation: "read" },
      },
    );
    try {
      return await withDeadline(
        call,
        REMOTE_RUNTIME_SYNC_DEADLINE_MS,
        () => new RemoteSyncCallTimeoutError(target.name, method, step, REMOTE_RUNTIME_SYNC_DEADLINE_MS),
      );
    } finally {
      settled = true;
    }
  }

  async listActionRegistryForTarget(
    target: RemoteRuntimeTarget,
    projectId: string,
  ): Promise<AdeActionRegistryEntry[]> {
    return await this.withEntryForTarget(
      target,
      async (entry) => {
        const value = await entry.client.call("ade/actions/call", {
          projectId,
          name: "list_ade_actions",
          ...callerReportsFailureParam(),
          arguments: { domain: "all" },
        });
        return normalizeAdeActionRegistry(value);
      },
      { retryOnConnectionError: true },
    );
  }

  private async addProjectWithEntry(
    entry: PoolEntry,
    rootPath: string,
  ): Promise<RemoteRuntimeProjectRecord> {
    const project = await ensureRemoteProject(entry.client, rootPath, {
      catalogVisibility: "recent",
      registrationSource: "desktop",
    });
    entry.result.projects = [
      project,
      ...entry.result.projects.filter(
        (candidate) => candidate.projectId !== project.projectId,
      ),
    ];
    return project;
  }

  private async callActionWithEntry(
    entry: PoolEntry,
    projectId: string,
    request: RemoteRuntimeActionRequest,
    follow?: { jobId: string },
  ): Promise<RemoteRuntimeActionResult> {
    const optionalFallback = optionalRemoteActionFallbackResult(request);
    const optionalFallbackKey = optionalFallback
      ? unsupportedOptionalActionKey(entry.result.target.id, projectId, request)
      : null;
    if (
      optionalFallback &&
      optionalFallbackKey &&
      this.unsupportedOptionalActionKeys.has(optionalFallbackKey)
    ) {
      return optionalFallback;
    }
    // Only reads go conditional: the host runs the action before it answers
    // "not modified", and asking again in full must never run a write twice.
    const conditionalKey = !follow && isReplaySafeAdeAction(request.domain, request.action)
      ? this.conditionalResults.key(entry.result.target.id, projectId, request, conditionalResultScope(entry.result.target))
      : null;
    // A followed call answers "still running" by itself within FOLLOW_WAIT_MS.
    const callOptions = follow ? { timeoutMs: FOLLOW_CALL_RPC_TIMEOUT_MS } : remoteRuntimeActionCallOptions(request);
    // `etag`: the hash of the copy this side kept, so the host can answer "not modified".
    const callWith = (etag: string | null): Promise<unknown> => {
      const params = {
        projectId,
        name: "run_ade_action",
        ...callerReportsFailureParam(),
        ...(conditionalKey ? { [CONDITIONAL_ACTION_PARAM]: true } : {}),
        ...(etag ? { [CONDITIONAL_ACTION_IF_NONE_MATCH_PARAM]: etag } : {}),
        ...(follow ? { [BACKGROUND_JOB_PARAM]: { id: follow.jobId, waitMs: FOLLOW_WAIT_MS } } : {}),
        arguments: {
          domain: request.domain,
          action: request.action,
          ...(request.args ? { args: request.args } : {}),
          ...(Object.prototype.hasOwnProperty.call(request, "arg")
            ? { arg: request.arg }
            : {}),
          ...(request.argsList ? { argsList: request.argsList } : {}),
        },
      };
      return entry.client.call("ade/actions/call", params, callOptions);
    };
    let value: unknown;
    try {
      value = await callWith(conditionalKey ? this.conditionalResults.etagFor(conditionalKey) : null);
    } catch (error) {
      if (optionalFallback && optionalFallbackKey && isRemoteActionNotCallableError(error)) {
        this.unsupportedOptionalActionKeys.add(optionalFallbackKey);
        return optionalFallback;
      }
      throw markPeerVersionGap(error, entry.result.version, this.appVersion);
    }

    if (value && typeof value === "object" && !Array.isArray(value)) {
      let record = value as Record<string, unknown>;
      if (conditionalKey && record.ok !== false) {
        const kept = this.conditionalResults.resolve(entry.result.target.id, conditionalKey, record);
        if (kept) {
          record = kept;
        } else {
          // "Not modified" for a result this side has since dropped: ask again in full.
          const full = await callWith(null);
          if (!full || typeof full !== "object" || Array.isArray(full)) {
            return { domain: request.domain, action: request.action, result: full, statusHints: {} };
          }
          const fullRecord = full as Record<string, unknown>;
          record = this.conditionalResults.resolve(entry.result.target.id, conditionalKey, fullRecord) ?? fullRecord;
        }
      }
      if (record.ok === false) {
        const error =
          record.error &&
          typeof record.error === "object" &&
          !Array.isArray(record.error)
            ? (record.error as Record<string, unknown>)
            : {};
        const message = typeof error.message === "string"
          ? error.message
          : `Remote ${BRAND.NAME} service action failed.`;
        if (optionalFallback && optionalFallbackKey && isRemoteActionNotCallableMessage(message)) {
          this.unsupportedOptionalActionKeys.add(optionalFallbackKey);
          return optionalFallback;
        }
        // The reply's code, expected mark and the brain's top frames ride on
        // the rebuilt error (`runtimeActionReplyError.ts`).
        throw markPeerVersionGap(runtimeActionReplyError({ ...error, message }, message), entry.result.version, this.appVersion);
      }
      if (follow && isBackgroundJobRunningReply(record)) throw new BackgroundJobStillRunning();
      return {
        domain:
          typeof record.domain === "string" ? record.domain : request.domain,
        action:
          typeof record.action === "string" ? record.action : request.action,
        result: record.result,
        statusHints:
          record.statusHints &&
          typeof record.statusHints === "object" &&
          !Array.isArray(record.statusHints)
            ? (record.statusHints as Record<string, unknown>)
            : {},
      };
    }

    return {
      domain: request.domain,
      action: request.action,
      result: value,
      statusHints: {},
    };
  }

  async streamEvents(
    targetId: string,
    projectId: string,
    request: RemoteRuntimeStreamEventsRequest = {},
  ): Promise<RemoteRuntimeStreamEventsResult> {
    const entry = await this.requireEntry(targetId);
    return await this.streamEventsWithEntry(entry, projectId, request);
  }

  private async streamEventsWithEntry(
    entry: PoolEntry,
    projectId: string,
    request: RemoteRuntimeStreamEventsRequest = {},
  ): Promise<RemoteRuntimeStreamEventsResult> {
    const value = await entry.client.call("ade/actions/call", {
      projectId,
      name: "stream_events",
      ...callerReportsFailureParam(),
      arguments: {
        cursor: clampCursor(request.cursor),
        limit: clampLimit(request.limit),
        ...(isRemoteRuntimeEventCategory(request.category)
          ? { category: request.category }
          : {}),
        ...(request.ptyDataIds && entry.result.capabilities?.ptyDataFilter === true
          ? { ptyDataIds: request.ptyDataIds }
          : {}),
      },
    }, {
      timeoutMs: REMOTE_RUNTIME_STREAM_EVENTS_TIMEOUT_MS,
    });

    if (value && typeof value === "object" && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      if (record.ok === false) {
        const error =
          record.error &&
          typeof record.error === "object" &&
          !Array.isArray(record.error)
            ? (record.error as Record<string, unknown>)
            : {};
        throw new Error(
          typeof error.message === "string"
            ? error.message
            : `Remote ${BRAND.NAME} service event stream failed.`,
        );
      }

      const eventEpoch =
        typeof record.eventEpoch === "string" && record.eventEpoch.trim()
          ? record.eventEpoch.trim()
          : null;
      return {
        events: Array.isArray(record.events)
          ? record.events
              .map(normalizeBufferedEvent)
              .filter(
                (event): event is RemoteRuntimeBufferedEvent => event != null,
              )
          : [],
        nextCursor:
          typeof record.nextCursor === "number" &&
          Number.isFinite(record.nextCursor)
            ? Math.max(0, Math.floor(record.nextCursor))
            : clampCursor(request.cursor),
        hasMore: record.hasMore === true,
        ...(eventEpoch ? { eventEpoch } : {}),
        ...(record.gap === true ? { gap: true } : {}),
        ...(typeof record.oldestCursor === "number" && Number.isFinite(record.oldestCursor)
          ? { oldestCursor: Math.max(0, Math.floor(record.oldestCursor)) }
          : {}),
      };
    }

    return {
      events: [],
      nextCursor: clampCursor(request.cursor),
      hasMore: false,
    };
  }

  async streamEventsForTarget(
    target: RemoteRuntimeTarget,
    projectId: string,
    request: RemoteRuntimeStreamEventsRequest = {},
    options: { onPhase?: (phase: RemoteEventSetupPhase) => void } = {},
  ): Promise<RemoteRuntimeStreamEventsResult> {
    return await this.withEntryForTarget(
      target,
      (entry) => this.streamEventsWithEntry(entry, projectId, request),
      {
        retryOnConnectionError: true,
        isRetryableError: isRemoteRuntimeStreamFailure,
        phases: { onPhase: options.onPhase, operation: "read" },
      },
    );
  }

  async subscribeEvents(
    targetId: string,
    projectId: string,
    request: RemoteRuntimeStreamEventsRequest = {},
    onEvent: (event: RemoteRuntimeBufferedEvent, eventEpoch?: string | null) => void,
    onEnded?: () => void,
    onSubscribed?: (result: RemoteRuntimeStreamEventsResult) => void,
  ): Promise<() => void> {
    const entry = await this.requireEntry(targetId);
    return await subscribeToRuntimeEvents(
      entry,
      projectId,
      request,
      onEvent,
      onEnded,
      onSubscribed,
    );
  }

  async subscribeEventsForTarget(
    target: RemoteRuntimeTarget,
    projectId: string,
    request: RemoteRuntimeStreamEventsRequest = {},
    onEvent: (event: RemoteRuntimeBufferedEvent, eventEpoch?: string | null) => void,
    onEnded?: () => void,
    onSubscribed?: (result: RemoteRuntimeStreamEventsResult) => void,
    options: {
      onPhase?: (phase: RemoteEventSetupPhase) => void;
      ptyDataFilter?: RemotePtyDataFilter;
    } = {},
  ): Promise<() => void> {
    return await this.withEntryForTarget(
      target,
      (entry) =>
        subscribeToRuntimeEvents(
          entry,
          projectId,
          request,
          onEvent,
          onEnded,
          onSubscribed,
          options.ptyDataFilter,
        ),
      {
        retryOnConnectionError: true,
        isRetryableError: isRemoteRuntimeStreamFailure,
        phases: { onPhase: options.onPhase, operation: "subscribe" },
      },
    );
  }

  /**
   * Forget the target's kept read results (`ConditionalActionCache`): it was
   * removed, unpaired, or its account changed. A drop and redial keep them,
   * since the host still decides whether a kept copy is right.
   */
  forgetResults(targetId: string): void {
    this.conditionalResults.forgetTarget(targetId);
  }

  async disconnect(targetId: string): Promise<void> {
    const abortedWaitDial = this.pendingDialAbortByTargetId.has(targetId);
    this.bumpDisconnectGeneration(targetId);
    this.relayAccountOwnerByTargetId.delete(targetId);
    const forwardsClosed = this.closeLocalPortForwardsForTarget(targetId);
    const existing = this.entries.get(targetId);
    if (!existing) {
      await forwardsClosed;
      return;
    }
    if (this.resolvedEntryPromises.has(existing) || abortedWaitDial) {
      this.entries.delete(targetId);
      this.resolvedEntryPromises.delete(existing);
      void existing
        .then((entry) => {
          if (entry.dispose) {
            entry.dispose(true, false);
            return;
          }
          closePoolEntryResources(entry, true, true);
        })
        .catch(() => {});
      await forwardsClosed;
      return;
    }
    this.pendingDisconnects.add(targetId);
    void existing
      .then((entry) => {
        if (!this.pendingDisconnects.delete(targetId)) return;
        this.relayAccountOwnerByTargetId.delete(targetId);
        if (this.entries.get(targetId) === existing) {
          this.entries.delete(targetId);
        }
        this.resolvedEntryPromises.delete(existing);
        if (entry.dispose) {
          entry.dispose(true, false);
          return;
        }
        closePoolEntryResources(entry, true, true);
      })
      .catch(() => {
        this.pendingDisconnects.delete(targetId);
        this.relayAccountOwnerByTargetId.delete(targetId);
        this.resolvedEntryPromises.delete(existing);
        if (this.entries.get(targetId) === existing) {
          this.entries.delete(targetId);
        }
      });
    await forwardsClosed;
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((targetId) => this.disconnect(targetId)));
  }

  /**
   * Close live Relay transports whose ephemeral account proof no longer
   * belongs to the active desktop account. Direct paired and SSH transports
   * are deliberately untouched.
   */
  reconcileAccountRelayOwner(
    currentOwnerUserIdValue: string | null,
  ): string[] {
    const currentOwnerUserId = currentOwnerUserIdValue?.trim() || null;
    const disconnectedTargetIds: string[] = [];
    for (const [targetId, relayOwnerUserId] of this.relayAccountOwnerByTargetId) {
      if (relayOwnerUserId === currentOwnerUserId) continue;
      disconnectedTargetIds.push(targetId);
      // Read through the old account's proof: not kept for the next one.
      this.forgetResults(targetId);
      void this.disconnect(targetId);
    }
    return disconnectedTargetIds;
  }

  private async closeLocalPortForwardsForTarget(targetId: string): Promise<void> {
    // Announce before awaiting the closes: the listeners are already unusable
    // (the paired forward client disposes with the transport, and the SSH
    // servers below are closing), so anything caching a local port for this
    // machine must stop handing it out now rather than after the sockets
    // finish draining. Both teardown paths — `disconnect()` and `evict()` —
    // funnel through here, which is why the notification lives here and not at
    // either call site.
    this.notifyPortForwardsInvalidated(targetId);
    const closes: Promise<void>[] = [];
    for (const [key, pending] of [...this.localPortForwards.entries()]) {
      if (!key.startsWith(`${targetId}\0`)) continue;
      this.localPortForwards.delete(key);
      closes.push(pending
        .then((entry) => new Promise<void>((resolve) => {
          try {
            if (!entry.server.listening) {
              resolve();
              return;
            }
            entry.server.close(() => resolve());
            (entry.server as net.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
          } catch {
            resolve();
          }
        }))
        .catch(() => undefined));
    }
    await Promise.all(closes);
  }

  private clearUnsupportedOptionalActionsForTarget(targetId: string): void {
    for (const key of [...this.unsupportedOptionalActionKeys]) {
      if (key.startsWith(`${targetId}\0`)) {
        this.unsupportedOptionalActionKeys.delete(key);
      }
    }
  }

  private async requireEntry(targetId: string): Promise<PoolEntry> {
    const entry = this.entries.get(targetId);
    if (!entry) throw new Error(`Remote target is not connected: ${targetId}`);
    return await entry;
  }

  private async withEntryForTarget<T>(
    target: RemoteRuntimeTarget,
    operation: (entry: PoolEntry) => Promise<T>,
    options: {
      /** May the call go out again on a new connection? A function decides per connection (its brain's capabilities). */
      retryOnConnectionError: boolean | ((entry: PoolEntry) => boolean);
      /**
       * A write that may have gone out on the lost link: a failed redial ends
       * it as `RemoteActionOutcomeUnknownError`, not as the dial's error.
       */
      sentWriteOnLostLink?: (entry: PoolEntry) => boolean;
      isRetryableError?: (error: unknown) => boolean;
      /** Told which step the call is waiting on, so a caller's own deadline can name it. */
      phases?: {
        onPhase: ((phase: RemoteEventSetupPhase) => void) | undefined;
        /** The step `operation` is. */
        operation: RemoteEventSetupPhase;
      };
    },
  ): Promise<T> {
    const notePhase = (phase: RemoteEventSetupPhase) => options.phases?.onPhase?.(phase);
    notePhase("connect");
    const entry = await this.connectEntry(target, { initiatedBy: "background" });
    if (options.phases) notePhase(options.phases.operation);
    // Re-asked for every connection: a replacement brain may not have what the
    // first one announced (a send's dedupe, say), and a replay it cannot take
    // must not happen.
    const mayRetryOn = (connection: PoolEntry): boolean => (typeof options.retryOnConnectionError === "function"
      ? options.retryOnConnectionError(connection)
      : options.retryOnConnectionError);
    const retryOnConnectionError = mayRetryOn(entry);
    const sentWrite = options.sentWriteOnLostLink?.(entry) === true;
    const disconnectGeneration =
      this.disconnectGenerationByTargetId.get(target.id) ?? 0;
    const droppedElsewhere = () =>
      (this.disconnectGenerationByTargetId.get(target.id) ?? 0) !== disconnectGeneration;
    try {
      return await operation(entry);
    } catch (error) {
      if (!(options.isRetryableError ?? isRemoteRuntimeConnectionError)(error)) throw error;
      // A reply that took too long is not a lost connection. The machine may
      // just be busy (a large folder being removed held a Windows brain's
      // file I/O for 30 s), and dropping the connection would fail every
      // other call on it, including actions that then finished there.
      // Only stream reads ask (`isRemoteRuntimeStreamFailure`): an action's
      // timeout is rethrown above, and its link is checked while it waits
      // (`watchQuietLink`).
      let silentDrop: Error | null = null;
      if (!droppedElsewhere() && isRuntimeTransportTimeoutError(error)) {
        notePhase("liveness_probe");
        const verdict = await this.linkChecks.run(target.id, entry.client, () => checkLinkAlive(entry.client)).check;
        if (verdict.alive) throw error;
        // Nothing came back and the socket never closed: a link that went
        // silent (the machine asleep, a Wi-Fi switch). The disconnect below
        // tells no eviction listener, so this does, as a closed link would:
        // the service holds the machine as reconnecting and redials it. A
        // check that closed the connection itself already told them.
        if (!droppedElsewhere() && !entry.client.isClosed()) silentDrop = verdict.error;
      }
      if (droppedElsewhere()) {
        // Another call dropped this connection, or the person disconnected.
        // An action that was in flight on it may or may not have run.
        if (!retryOnConnectionError) {
          if (isRemoteRuntimeConnectionError(error)) throw new RemoteActionOutcomeUnknownError(null);
          throw error;
        }
        // A dropped link fails every call on it at once, and only the first
        // one dials again. A call that may go out again joins that dial
        // instead of failing with the timeout. With no dial to join (the
        // person disconnected), it fails as before: it never dials itself.
        const redial = this.entries.get(target.id);
        if (!redial) throw sentWrite ? new RemoteActionOutcomeUnknownError(false) : error;
        notePhase("reconnect");
        const nextEntry = await redial.catch((redialError: unknown) => {
          throw sentWrite ? new RemoteActionOutcomeUnknownError(false) : redialError;
        });
        if (nextEntry === entry) throw error;
        if (!mayRetryOn(nextEntry)) throw new RemoteActionOutcomeUnknownError(null);
        if (options.phases) notePhase(options.phases.operation);
        return await operation(nextEntry);
      }
      this.disconnect(target.id);
      if (silentDrop) this.notifyEntryEvicted(target.id, silentDrop);
      const reconnectTarget = this.registry.get(target.id) ?? target;
      let nextEntry: PoolEntry;
      notePhase("reconnect");
      try {
        nextEntry = await this.connectEntry(reconnectTarget, { initiatedBy: "background" });
      } catch (reconnectError) {
        if (retryOnConnectionError && !sentWrite) throw reconnectError;
        throw new RemoteActionOutcomeUnknownError(false);
      }
      if (mayRetryOn(nextEntry) && retryOnConnectionError) {
        // The replacement must be able to take the replay *and* the original
        // call must have been safe to replay: a brain that only now announces
        // a send's dedupe cannot know it kept the first copy.
        if (options.phases) notePhase(options.phases.operation);
        return await operation(nextEntry);
      }
      throw new RemoteActionOutcomeUnknownError(true);
    }
  }

  /**
   * The 30 s maintenance's check of a machine's link joins one already out
   * (a call waiting on it, a call that timed out) instead of pinging again.
   * `started`: the maintenance's own check runs, and it acts on the verdict.
   */
  shareLinkCheck(targetId: string, start: () => Promise<LinkCheck>): { check: Promise<LinkCheck>; started: boolean } {
    return this.linkChecks.run(targetId, this.clientByTargetId.get(targetId) ?? null, start);
  }

  /**
   * A call has waited REMOTE_PENDING_SILENCE_CHECK_MS on this connection and nothing
   * arrived meanwhile: check the link now rather than when the call's budget
   * runs out. A link found down closes the way a closed socket does, with
   * `RemoteLinkSilentError`: every waiting call fails at once (a replay-safe
   * read goes out again after the redial, a write reports an unknown outcome)
   * and the eviction listeners hear it, which is where a sleeping ADE Cloud
   * computer is handed to the asleep check. The ping goes over this socket
   * only: no dial, nothing that wakes a computer.
   */
  private watchQuietLink(targetId: string, entry: PoolEntry): void {
    entry.client.onQuietWhileWaiting(REMOTE_PENDING_SILENCE_CHECK_MS, () => {
      if (entry.client.isClosed()) return;
      const { check, started } = this.linkChecks.run(targetId, entry.client, () => checkLinkAlive(entry.client));
      // Joined another asker's check: that one acts on what it finds.
      if (!started) return;
      void check.then((verdict) => {
        if (!verdict.alive && !entry.client.isClosed()) entry.client.close(verdict.error);
      });
    });
  }

  private attachEntryLifecycle(
    targetId: string,
    entryPromise: Promise<PoolEntry>,
    entry: PoolEntry,
  ): void {
    let cleanedUp = false;
    const notifyEvicted = (error: Error) => {
      for (const listener of [...this.evictionListeners]) {
        try {
          listener(targetId, error);
        } catch {
          // Lifecycle notifications are best-effort.
        }
      }
    };
    const evict = (
      closeClient: boolean,
      notify = true,
      error = new Error(`Remote ${BRAND.NAME} service connection was interrupted.`),
    ) => {
      if (this.entries.get(targetId) === entryPromise) {
        this.entries.delete(targetId);
      }
      // The connection's counters go with it; a stale client would keep the
      // closed transport's buffers alive.
      if (this.clientByTargetId.get(targetId) === entry.client) {
        this.clientByTargetId.delete(targetId);
      }
      this.resolvedEntryPromises.delete(entryPromise);
      this.relayAccountOwnerByTargetId.delete(targetId);
      if (cleanedUp) return;
      cleanedUp = true;
      void this.closeLocalPortForwardsForTarget(targetId);
      closePoolEntryResources(entry, closeClient, true);
      if (notify) notifyEvicted(error);
    };

    entry.client.onDisconnect((error) => evict(entry.transport === "paired", true, error));
    this.watchQuietLink(targetId, entry);
    if (entry.transport === "paired") {
      // The host pushes its health when it changes; an older host never does.
      // Seeded from the handshake, which already showed any wait, so the push
      // that clears it is not taken for "no change".
      const waitKey = (wait: RemoteRuntimeHostStorageWait | null | undefined): string | null =>
        wait ? `${wait.reason}:${wait.path}` : null;
      let lastWaitKey = waitKey(entry.result.hostStorageWait);
      // Same for an update install (`hostUpdatingChangeKey`).
      let lastUpdatingKey = hostUpdatingChangeKey(entry.result.hostUpdating);
      entry.pairedTransport.connection.onEnvelope((envelope) => {
        if (cleanedUp || envelope.type !== "host_health") return;
        const health = envelope.payload as SyncHostHealth | null;
        if (health && typeof health === "object" && "updating" in health) {
          const updating = hostUpdatingFromHealth(health, Date.now());
          const key = hostUpdatingChangeKey(updating);
          if (key !== lastUpdatingKey) {
            lastUpdatingKey = key;
            for (const listener of [...this.hostUpdatingListeners]) {
              try {
                listener(targetId, updating);
              } catch {
                // Lifecycle notifications are best-effort.
              }
            }
          }
        }
        const wait = hostStorageWaitFromHealth(health, Date.now());
        const key = waitKey(wait);
        if (key === lastWaitKey) return;
        lastWaitKey = key;
        for (const listener of [...this.hostStorageWaitListeners]) {
          try {
            listener(targetId, wait);
          } catch {
            // Lifecycle notifications are best-effort.
          }
        }
      });
    }
    if (entry.transport === "ssh") {
      entry.ssh.once("close", () => evict(true));
      entry.ssh.once("error", (error) => evict(true, true, error instanceof Error ? error : new Error(String(error))));
    }
    entry.dispose = evict;
  }

  /** True while a connection to this target is open or opening. */
  hasEntry(targetId: string): boolean {
    return this.entries.has(targetId);
  }

  /**
   * When the machine's open connection last received anything (a reply, an
   * event), or null with no open connection. The maintenance ping counts it as
   * proof of life (`remoteLinkLiveness.ts`).
   */
  lastInboundAt(targetId: string): number | null {
    if (!this.entries.has(targetId)) return null;
    return this.clientByTargetId.get(targetId)?.lastInboundAt() ?? null;
  }

  /**
   * A `ping` on the machine's open connection, and only on it: with none (it
   * closed between a check's two pings, or never opened) it fails as a closed
   * connection and dials nothing. A liveness check must never open a link: a
   * dial to an ADE Cloud computer that went to sleep is a use of it.
   */
  pingOpenLink(targetId: string, params: Record<string, unknown>, options: { timeoutMs?: number }): Promise<unknown> {
    const client = this.entries.has(targetId) ? this.clientByTargetId.get(targetId) : undefined;
    if (!client || client.isClosed()) return Promise.reject(new Error(`Remote ${BRAND.NAME} service connection closed.`));
    return client.call("ping", params, options);
  }

  /** The machine's connection when one is open right now; null while none is, or one is still opening. */
  private openClient(targetId: string): RuntimeRpcClient | null {
    const client = this.entries.has(targetId) ? this.clientByTargetId.get(targetId) : undefined;
    return client && !client.isClosed() ? client : null;
  }

  /** True while a connection to the machine is open (not only opening). Never dials. */
  hasOpenConnection(targetId: string): boolean {
    return this.openClient(targetId) !== null;
  }

  /**
   * Which of a project's lanes a window here shows App Control frames for,
   * said on the machine's open connection only (`remoteAppControlFrames.ts`).
   * The host keeps those lanes' screencasts running for this connection and
   * forgets it when the connection closes. Never dials: with no open
   * connection there is nothing to say, and the next one says it again.
   * Frames never come back on this connection's event subscription.
   */
  async setAppControlFrameDemand(targetId: string, projectId: string, laneIds: readonly string[]): Promise<void> {
    const client = this.openClient(targetId);
    if (!client) return;
    await client.call(
      "appControl.setFrameDemand",
      appControlFrameDemandParams(projectId, laneIds),
      { timeoutMs: APP_CONTROL_FRAME_DEMAND_TIMEOUT_MS },
    );
  }

  /** Lets bulk transfers pick the slow-link path from the measured round trip. */
  setLinkRoundTripReader(read: (targetId: string) => number | null): void {
    this.linkRoundTripMs = read;
  }

  /** Bytes on the machine's current connection since it opened, or null with none. */
  connectionTraffic(targetId: string): { bytesIn: number; bytesOut: number } | null {
    if (!this.entries.has(targetId)) return null;
    return this.clientByTargetId.get(targetId)?.traffic() ?? null;
  }

  /**
   * This app's paired connection to the target, open or still opening, which
   * a login from this device could replace: null when there is none, or when
   * the open connection went over SSH (it never logs in as this device).
   * `hostAcceptsProbes` is what the host said at its latest paired connect;
   * false when it never said.
   */
  liveConnectionState(targetId: string): { hostAcceptsProbes: boolean } | null {
    const pending = this.entries.get(targetId);
    if (!pending) return null;
    if (this.resolvedEntryPromises.has(pending) && this.resolvedTransportByTargetId.get(targetId) === "ssh") {
      return null;
    }
    return { hostAcceptsProbes: this.hostAcceptsProbesByTargetId.get(targetId) === true };
  }

  /**
   * True when the last connect failed in a way only the person can fix, so
   * nothing but `bypassFailureBackoff` (Try again) or an edit opens it again.
   */
  needsUserAction(targetId: string): boolean {
    return this.connectFailureBackoffByTargetId.get(targetId)?.kind === "needs_user_action";
  }

  /** True when `error` is the failure of this target's last connect attempt. */
  isLastConnectFailure(targetId: string, error: unknown): boolean {
    return error != null && this.connectFailureBackoffByTargetId.get(targetId)?.error === error;
  }

  /** The machine was edited: what failed before may work now. */
  clearConnectFailure(targetId: string): void {
    this.connectFailureBackoffByTargetId.delete(targetId);
  }

  /**
   * The machine is known to be coming up (a cloud computer's wake): a timed
   * backoff from dials while it slept ends now. A failure only the person can
   * fix stays. The next failure starts the backoff over at its first step.
   */
  clearRetryConnectFailure(targetId: string): void {
    if (this.connectFailureBackoffByTargetId.get(targetId)?.kind === "retry") {
      this.connectFailureBackoffByTargetId.delete(targetId);
    }
  }

  /** Throws `RemoteConnectBackoffError` while a recent failure holds dials back. */
  assertConnectNotBackingOff(targetId: string): void {
    const backoff = this.connectFailureBackoffByTargetId.get(targetId);
    if (!backoff) return;
    if (backoff.kind === "needs_user_action") {
      throw new RemoteConnectBackoffError(backoff.error.message, null);
    }
    if (backoff.retryAfterMs <= Date.now()) {
      this.connectFailureBackoffByTargetId.delete(targetId);
      return;
    }
    throw new RemoteConnectBackoffError(backoff.error.message, backoff.retryAfterMs);
  }

  private noteConnectFailure(targetId: string, error: unknown, needsUserAction: boolean): void {
    if (error instanceof PairedRuntimeRelayAuthRequiredError) return;
    const normalizedError =
      error instanceof Error ? error : new Error(String(error));
    const previous = this.connectFailureBackoffByTargetId.get(targetId);
    const failureCount = (previous?.failureCount ?? 0) + 1;
    const backoffMs = Math.min(
      CONNECT_FAILURE_MAX_BACKOFF_MS,
      CONNECT_FAILURE_BASE_BACKOFF_MS * 2 ** Math.max(0, failureCount - 1),
    );
    this.connectFailureBackoffByTargetId.set(
      targetId,
      needsUserAction
        ? { error: normalizedError, failureCount, kind: "needs_user_action" }
        : { error: normalizedError, failureCount, kind: "retry", retryAfterMs: Date.now() + backoffMs },
    );
  }

  private bumpDisconnectGeneration(targetId: string): void {
    this.disconnectGenerationByTargetId.set(
      targetId,
      (this.disconnectGenerationByTargetId.get(targetId) ?? 0) + 1,
    );
    const dialAbort = this.pendingDialAbortByTargetId.get(targetId);
    if (dialAbort) {
      this.pendingDialAbortByTargetId.delete(targetId);
      dialAbort.abort();
    }
  }
}

function clampCursor(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : 0;
}

function clampLimit(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(1, Math.min(1000, Math.floor(value)))
    : 100;
}

function normalizeBufferedEvent(
  value: unknown,
): RemoteRuntimeBufferedEvent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "number" || !Number.isFinite(record.id)) return null;
  if (typeof record.timestamp !== "string") return null;
  if (!isRemoteRuntimeEventCategory(record.category)) return null;
  const payload =
    record.payload &&
    typeof record.payload === "object" &&
    !Array.isArray(record.payload)
      ? (record.payload as Record<string, unknown>)
      : {};
  return {
    id: Math.max(0, Math.floor(record.id)),
    timestamp: record.timestamp,
    category: record.category,
    payload,
  };
}

function normalizeAdeActionRegistry(value: unknown): AdeActionRegistryEntry[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Remote ${BRAND.NAME} service did not return an action registry.`);
  }
  const record = value as Record<string, unknown>;
  if (record.ok === false) {
    const error =
      record.error &&
      typeof record.error === "object" &&
      !Array.isArray(record.error)
        ? (record.error as Record<string, unknown>)
        : {};
    throw new Error(
      typeof error.message === "string"
        ? error.message
        : `Remote ${BRAND.NAME} service action registry lookup failed.`,
    );
  }
  const rawActions = Array.isArray(record.actions) ? record.actions : null;
  if (!rawActions) {
    throw new Error(`Remote ${BRAND.NAME} service did not return an action registry.`);
  }

  const grouped = new Map<string, Map<string, { name: string; description?: string }>>();
  for (const raw of rawActions) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const actionRecord = raw as Record<string, unknown>;
    const domain =
      typeof actionRecord.domain === "string" ? actionRecord.domain.trim() : "";
    const action =
      typeof actionRecord.action === "string" ? actionRecord.action.trim() : "";
    if (!domain || !action) continue;
    const description =
      typeof actionRecord.description === "string" && actionRecord.description.trim()
        ? actionRecord.description.trim()
        : undefined;
    const domainActions = grouped.get(domain) ?? new Map<string, { name: string; description?: string }>();
    domainActions.set(action, {
      name: action,
      ...(description ? { description } : {}),
    });
    grouped.set(domain, domainActions);
  }

  return [...grouped.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([domain, actions]) => ({
      domain,
      actions: [...actions.values()].sort((left, right) =>
        left.name.localeCompare(right.name),
      ),
    }));
}

async function subscribeToRuntimeEvents(
  entry: Pick<PoolEntry, "client" | "result">,
  projectId: string,
  request: RemoteRuntimeStreamEventsRequest,
  onEvent: (event: RemoteRuntimeBufferedEvent, eventEpoch?: string | null) => void,
  onEnded?: () => void,
  onSubscribed?: (result: RemoteRuntimeStreamEventsResult) => void,
  ptyDataFilter?: RemotePtyDataFilter,
): Promise<() => void> {
  const client = entry.client;
  // Only a brain that takes a list gets one; an older one sends everything.
  const filter = entry.result.capabilities?.ptyDataFilter === true ? ptyDataFilter : undefined;
  // A window's list change waits on `ready` while the subscription opens; with
  // no list to send, nothing has to wait.
  if (ptyDataFilter && !filter) ptyDataFilter.markReady();
  const initialPtyDataIds = filter?.current() ?? null;
  const pendingNotifications: RuntimeEventNotification[] = [];
  let closed = false;
  let subscriptionId: string | null = null;

  const removeNotificationListener = client.onNotification(
    "runtime/event",
    (params) => {
      if (closed) return;
      const notification = normalizeRuntimeEventNotification(params);
      if (!notification || notification.projectId !== projectId) return;
      if (subscriptionId == null) {
        pendingNotifications.push(notification);
        return;
      }
      if (notification.subscriptionId === subscriptionId) {
        onEvent(notification.event, notification.eventEpoch);
      }
    },
  );
  const removeDisconnectListener = client.onDisconnect(() => {
    if (closed) return;
    closed = true;
    removeNotificationListener();
    onEnded?.();
  });

  try {
    const value = await client.call("runtimeEvents.subscribe", {
      projectId,
      cursor: clampCursor(request.cursor),
      limit: clampLimit(request.limit),
      // No `includeHighVolumeEvents` here, and that omission is the fix: App
      // Control screencast frames rode this subscription to a desktop that
      // cannot render them (App Control reports unavailable for a remote
      // project), and because runtime RPC is a *required* send over the paired
      // sync transport the host buffered them to 16 MiB and closed the
      // connection with 4001 every few seconds. Add the flag here — plumbed
      // from the request — only once a remote surface can actually paint a
      // frame, so the bytes are always answering a viewer that asked.
      ...(isRemoteRuntimeEventCategory(request.category)
        ? { category: request.category }
        : {}),
      ...(typeof request.replay === "boolean" ? { replay: request.replay } : {}),
      ...(initialPtyDataIds ? { ptyDataIds: initialPtyDataIds } : {}),
    }, {
      timeoutMs: REMOTE_RUNTIME_STREAM_EVENTS_TIMEOUT_MS,
    });
    subscriptionId = readSubscriptionId(value);
    if (filter && !closed) {
      const id = subscriptionId;
      let sent = ptyDataIdsSignature(initialPtyDataIds);
      // Calls still out, by list. An identical list waits for its own call
      // even after a later list replaced `sent` and failed back to it.
      const inFlight = new Map<string | null, Promise<void>>();
      filter.onChange = (ptyIds) => {
        const signature = ptyDataIdsSignature(ptyIds);
        if (closed) return Promise.resolve();
        // The same list asked for again while its call is out waits for that
        // call: `sent` records a request, and a settle must not pass before
        // the brain has it.
        if (signature === sent) return inFlight.get(signature) ?? Promise.resolve();
        const previous = sent;
        sent = signature;
        const call: Promise<void> = client.call("runtimeEvents.setPtyDataFilter", {
          subscriptionId: id,
          ptyDataIds: ptyIds,
        }, { timeoutMs: REMOTE_RUNTIME_STREAM_EVENTS_TIMEOUT_MS }).then(
          () => undefined,
          (error: unknown) => {
            // The brain kept the previous list: a later push of this one must
            // go out again, or a terminal it now shows would get no output.
            if (sent === signature) sent = previous;
            throw error;
          },
        );
        inFlight.set(signature, call);
        const settleInFlight = () => {
          if (inFlight.get(signature) === call) inFlight.delete(signature);
        };
        void call.then(settleInFlight, settleInFlight);
        return call;
      };
      // The window may have changed its list while the subscribe was in flight.
      // The list is on the brain when that call answers, so the wait for this
      // subscription ends then.
      void filter.onChange(filter.current())
        .catch(() => undefined)
        .finally(() => filter.markReady());
    }
    onSubscribed?.(normalizeRuntimeEventsSubscribeResult(value, request.cursor));
    for (const notification of pendingNotifications) {
      if (closed) break;
      if (notification.subscriptionId === subscriptionId) {
        onEvent(notification.event, notification.eventEpoch);
      }
    }
  } catch (error) {
    closed = true;
    if (filter) {
      filter.onChange = null;
      filter.markReady();
    }
    removeNotificationListener();
    removeDisconnectListener();
    throw error;
  }

  return () => {
    if (closed) return;
    closed = true;
    if (filter) {
      filter.onChange = null;
      filter.markReady();
    }
    removeNotificationListener();
    removeDisconnectListener();
    const id = subscriptionId;
    if (id != null) {
      void client
        .call("runtimeEvents.unsubscribe", { subscriptionId: id })
        .catch(() => {});
    }
  };
}

function ptyDataIdsSignature(ptyIds: string[] | null): string | null {
  return ptyIds ? ptyIds.join("\0") : null;
}

function normalizeRuntimeEventsSubscribeResult(
  value: unknown,
  fallbackCursor: number | undefined,
): RemoteRuntimeStreamEventsResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {
      events: [],
      nextCursor: clampCursor(fallbackCursor),
      hasMore: false,
    };
  }
  const record = value as Record<string, unknown>;
  const eventEpoch =
    typeof record.eventEpoch === "string" && record.eventEpoch.trim()
      ? record.eventEpoch.trim()
      : null;
  return {
    events: [],
    nextCursor:
      typeof record.nextCursor === "number" &&
      Number.isFinite(record.nextCursor)
        ? Math.max(0, Math.floor(record.nextCursor))
        : clampCursor(fallbackCursor),
    hasMore: record.hasMore === true,
    ...(eventEpoch ? { eventEpoch } : {}),
    ...(record.gap === true ? { gap: true } : {}),
    ...(typeof record.oldestCursor === "number" && Number.isFinite(record.oldestCursor)
      ? { oldestCursor: Math.max(0, Math.floor(record.oldestCursor)) }
      : {}),
  };
}

function readSubscriptionId(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(
      `${BRAND.NAME} service event subscription did not return a subscription id.`,
    );
  }
  const id = (value as Record<string, unknown>).subscriptionId;
  if (typeof id !== "string" || !id.trim()) {
    throw new Error(
      `${BRAND.NAME} service event subscription did not return a subscription id.`,
    );
  }
  return id.trim();
}

function normalizeRuntimeEventNotification(
  value: unknown,
): RuntimeEventNotification | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const subscriptionId =
    typeof record.subscriptionId === "string" && record.subscriptionId.trim()
      ? record.subscriptionId.trim()
      : null;
  const projectId =
    typeof record.projectId === "string" ? record.projectId : "";
  const event = normalizeBufferedEvent(record.event);
  const eventEpoch =
    typeof record.eventEpoch === "string" && record.eventEpoch.trim()
      ? record.eventEpoch.trim()
      : null;
  if (subscriptionId == null || !projectId || !event) return null;
  return { subscriptionId, projectId, event, eventEpoch };
}
