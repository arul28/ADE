/**
 * One private macOS screen per lane.
 *
 * The runtime half of the Mac Desktop feature: lane-to-display lifecycle,
 * window ownership, the input lease, idle release, the live stream, proof, and
 * teardown. The native `ade-desktop-driver` helper does everything that needs a
 * window server; this file decides what to ask it for and what to refuse.
 *
 * The platform gate is the same asymmetry `iosSimulatorService` uses, for the
 * same reason: `getStatus` answers everywhere, every other method rejects off
 * macOS, so a Windows desktop learns it cannot host a display by *reading*
 * rather than by catching a throw. `releaseIfOwnedBy` and `destroyForLane` are
 * the two exceptions, because a closing chat and a deleted lane must clean up
 * on any host.
 */

import fs from "node:fs";
import { markExpected } from "../../../shared/expectedError";
import path from "node:path";
import { createDemoEngineSet, type DemoEngineSet } from "../demoVideo/demoEngines";
import type { Logger } from "../logging/logger";
import {
  MAC_DESKTOP_BRAIN_CAPABILITIES,
  MAC_DESKTOP_DEFAULT_RESOLUTION,
  MAC_DESKTOP_IDLE_RELEASE_MS,
  MAC_DESKTOP_MACOS_ONLY_MESSAGE,
  LANE_SCREEN_LINUX_UNSUPPORTED_MESSAGE,
  LINUX_DESKTOP_ENCODER_REQUIREMENT,
  MAC_DESKTOP_RESOLUTION_PRESETS,
  WINDOWS_DESKTOP_HELD_CODE,
  WINDOWS_DESKTOP_LOCKED_CODE,
  WINDOWS_DESKTOP_CONSENT_REQUIRED_CODE,
  WINDOWS_DESKTOP_NOT_CONSOLE_SESSION_CODE,
  WINDOWS_DESKTOP_SETUP_REQUIRED_CODE,
  describeDesktopSeat,
  desktopProductName,
  macDesktopDisplayName,
  type MacDesktopInputResult,
  type MacDesktopMoveArgs,
  type MacDesktopAppLeftOpen,
  type MacDesktopClaimArgs,
  type MacDesktopClickArgs,
  type MacDesktopDisplay,
  type MacDesktopDisplayMode,
  type MacDesktopDragArgs,
  type MacDesktopEventPayload,
  type MacDesktopGetStatusArgs,
  type MacDesktopLeaseRequestArgs,
  type MacDesktopLeaseRequestResult,
  type MacDesktopLeaseState,
  type MacDesktopObservation,
  type MacDesktopObserveArgs,
  type MacDesktopOpenArgs,
  type MacDesktopOpenResult,
  type MacDesktopPermissions,
  type MacDesktopPressArgs,
  type MacDesktopReleaseInputArgs,
  type MacDesktopPresentArgs,
  type MacDesktopRecordStartArgs,
  type MacDesktopRecordingStatus,
  type MacDesktopRecheckPermissionsArgs,
  type MacDesktopQuitAppArgs,
  type MacDesktopQuitAppResult,
  type MacDesktopReleaseArgs,
  type MacDesktopRequestPermissionArgs,
  type MacDesktopResolutionPreset,
  type MacDesktopScreenshotArgs,
  type MacDesktopScreenshotResult,
  type MacDesktopScrollArgs,
  type MacDesktopServiceApi,
  type MacDesktopSigningState,
  type MacDesktopStartArgs,
  type MacDesktopStartStreamArgs,
  type MacDesktopStopStreamArgs,
  type MacDesktopStatus,
  type MacDesktopStopArgs,
  type MacDesktopStopResult,
  type MacDesktopStreamStatus,
  type MacDesktopTakeoverArgs,
  type MacDesktopTypeArgs,
  type MacDesktopWaitArgs,
  type MacDesktopWaitResult,
  type MacDesktopWindow,
  type MacDesktopWindowActionArgs,
  type MacDesktopWindowActionResult,
  type WindowsDesktopRequestSharedArgs,
  type WindowsDesktopSeatMode,
  type WindowsDesktopSetupArgs,
  type WindowsDesktopSetupResult,
  type DesktopSetupArgs,
  type DesktopSetupResult,
  type WindowsDesktopOperationKind,
  type WindowsDesktopStatus,
  type WindowsDesktopTakeoverArgs,
  MAC_DESKTOP_ANSWER_CODES,
  type LinuxDesktopHostFacts,
  type LinuxDesktopSetupResult,
} from "../../../shared/types/macDesktop";
import type {
  ComputerUseArtifactIngestionRequest,
  ComputerUseArtifactIngestionResult,
} from "../../../shared/types/computerUseArtifacts";
import { resolveAdeSigningState, resolveMacDesktopDriverBinary } from "../native/nativeHelperPaths";
import {
  MAC_DESKTOP_DRIVER_RETIRED_REASON,
  MacDesktopDriverError,
  type MacDesktopDriverClient,
} from "./macDesktopDriverClient";
import { createMacDesktopLeaseRegistry } from "./macDesktopLease";
import {
  WINDOWS_DESKTOP_PRIVATE_ALREADY_RUNNING_MESSAGE,
  createMacDesktopLeaseFlow,
  type MacDesktopRequestChatInput,
} from "./macDesktopLeaseFlow";
import {
  createMacDesktopOwnershipRegistry,
  MacDesktopOwnershipError,
} from "./macDesktopOwnership";
import { createMacDesktopObservations, MacDesktopObservationError } from "./macDesktopObservations";
import { createMacDesktopInput } from "./macDesktopInput";
import { createMacDesktopDriverLifecycle, type MacDesktopDriverLifecycle } from "./macDesktopDriverLifecycle";
import { createMacDesktopRecording, readCaptureBytes } from "./macDesktopRecording";
import { createMacDesktopHandoff, MAC_DESKTOP_HANDOFF_FILE } from "./macDesktopHandoff";
import {
  asAppsLeftOpen,
  asNullableString,
  asNumber,
  asRecord,
  asStringList,
  asWindows,
  createMacVirtualDisplayProvider,
  type DesktopSeatAdapter,
  type MacDesktopDriverClientFactory,
} from "./macDesktopSeatProvider";
import { createMacDesktopStreaming } from "./macDesktopStreaming";
import { isAdeCloudMac } from "../adeCloud/cloudComputerRules";
import { createMacDesktopWindows } from "./macDesktopWindows";
import { createWindowsDesktopOperations } from "../windowsDesktop/windowsDesktopOperations";
import {
  isRemoteWorkLaneId,
  onRemoteWorkCopyReleased,
  registerRemoteWorkDeviceCheck,
  withRemoteWorkLaneResolvers,
} from "../remoteWork/remoteWorkCopyService";
import { isBotId } from "../../../shared/types/bots";
import {
  installLinuxDesktopPackages,
  linuxDesktopInstallCommand,
  LINUX_DESKTOP_ENCODER_MESSAGE,
} from "../linuxDesktop/linuxDesktopSetup";
import {
  linuxScreenFailureCause,
  linuxScreenFailureDetail,
  logLinuxHostReport,
  reportLinuxScreenProblem,
  reportLinuxSetupOutcome,
} from "../linuxDesktop/linuxScreenTelemetry";
import { readLinuxLaneLaunchEnv, type LinuxLaneLaunchEnv } from "../linuxDesktop/linuxDesktopSeatProvider";
import { BRAND } from "../../../shared/brand";
import { markFeatureFound } from "../onboarding/featureFound";
import { installedDesktopAppDisplayName } from "../../../shared/packageChannel";
import { resolveProjectAdeDir } from "../../../shared/adeDirNames";

/** KV key for the lane display size. Read on every `start`. */
export const MAC_DESKTOP_RESOLUTION_SETTING_KEY = "macDesktop.resolution";

/** A work copy's screen with apps still open stops after this long unused and unwatched. */
const REMOTE_WORK_DISPLAY_IDLE_MS = 60 * 60_000;

/** How often the idle sweep runs. Cheap: it reads maps, never the driver. */
const IDLE_SWEEP_INTERVAL_MS = 30_000;

/** A status read returns before a busy helper's longer request timeout. */
const STATUS_DRIVER_READ_TIMEOUT_MS = 4_000;

type MacDesktopDisplayDestroyedReason = Extract<MacDesktopEventPayload, { type: "display-destroyed" }>["reason"];

/** Resolves to `fallback` when `promise` has not settled within `ms`. */
function withDeadline<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const deadline = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
    timer.unref?.();
  });
  return Promise.race([promise.catch(() => fallback), deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * A sweep that arrives this much later than scheduled means the machine was
 * asleep (or suspended).
 *
 * `powerMonitor` would say so directly, but it is Electron-only and this
 * service runs in the ADE runtime daemon too. A coarse wall-clock jump is the
 * honest stand-in, and the lease TTL is what actually guarantees the lease
 * cannot stick — this only makes the release immediate instead of eventual.
 */
const SLEEP_JUMP_FACTOR = 4;

export class MacDesktopError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    // `CODE: message`, the shape the unsupported-platform error already used.
    // The daemon flattens a thrown error to its message string, so the prefix
    // is the only part of the code that survives the wire — and the CLI's hint
    // table keys on exactly that. Without it every hint below the platform one
    // was unreachable. The CLI strips the prefix before printing the sentence.
    super(message.startsWith(`${code}:`) ? message : `${code}: ${message}`);
    this.name = "MacDesktopError";
    this.code = code;
    if (MAC_DESKTOP_ANSWER_CODES.has(code)) markExpected(this, "user");
  }
}

/**
 * The whole analytics payload this service may produce. A display was created,
 * an agent drove it, or a recording was filed as proof — and nothing about the
 * lane, the chat, the app, or the screen can be added here without changing
 * the type.
 */
export type MacDesktopAnalyticsProperties = {
  action: "mac_desktop";
  outcome: "started" | "agent_drove" | "recorded";
};

export type MacDesktopServiceDeps = {
  /** The engines that turn a raw recording into its demo. Defaults to this process's Swift engine. */
  demoEngines?: DemoEngineSet | null;
  projectRoot: string;
  logger: Logger;
  /**
   * Coarse usage analytics. Injected for the same reason the logger is: this
   * file owns the transitions, not the transport, and it must not be able to
   * reach the analytics service or any id directly. Optional, so a wiring
   * without analytics keeps the desktop working.
   */
  captureAnalytics?: ((properties: MacDesktopAnalyticsProperties) => void) | null;
  /** Published on the runtime event stream as a `mac_desktop_event`. */
  onEvent?: ((payload: MacDesktopEventPayload) => void) | null;
  platform?: NodeJS.Platform;
  /**
   * The host-specific adapter. Defaults to the Mac virtual display, so every
   * existing caller and test is unchanged; a Windows host passes the Windows
   * adapter and the service reuses all of its lifecycle, ownership, lease,
   * proof, and streaming code with only the host facts swapped.
   */
  seat?: DesktopSeatAdapter | null;
  /**
   * The actual ADE home this brain runs against. Windows only, and used to
   * launch the helper as `host --ade-home <dir>`; null elsewhere.
   */
  adeHome?: string | null;
  now?: () => number;
  resolveLaneWorktreePath?: ((laneId: string) => Promise<string | null> | string | null) | null;
  resolveLaneName?: ((laneId: string) => Promise<string | null> | string | null) | null;
  resolvePrimaryPrUrl?: ((laneId: string) => Promise<string | null> | string | null) | null;
  /** `computerUseArtifactBrokerService.ingest`. The one proof path. */
  ingestArtifacts?: ((request: ComputerUseArtifactIngestionRequest) => ComputerUseArtifactIngestionResult) | null;
  /**
   * The lane whose App Control session runs this process, or null. `claim`
   * refuses a window of another lane's App Control app: that app is the other
   * lane's, and parking it here would hand this lane its screen.
   */
  appControlLaneForProcess?: ((pid: number) => Promise<string | null> | string | null) | null;
  /**
   * The pending-input card. Wired to `agentChatService.requestChatInput`, the
   * same call `ade chat ask` and MCP elicitation resolve through, so the lease
   * question is one more card in the thread rather than a second channel.
   */
  requestChatInput?: MacDesktopRequestChatInput | null;
  readSetting?: (<T>(key: string) => T | null) | null;
  writeSetting?: ((key: string, value: unknown) => void) | null;
  /** True when the ADE window asking is on this Mac. Defaults to true. */
  hostIsLocal?: (() => boolean) | null;
  /** Test seam: override DAEX Cloud Mac detection (defaults to `isAdeCloudMac()`). */
  isCloudMac?: boolean | null;
  /**
   * The app name macOS puts in its permission UI. Defaults to the shown
   * name of `ADE_DESKTOP_APP_NAME`, then DAEX. Test seam only.
   */
  resolveResponsibleAppName?: (() => string) | null;
  /** How this build was signed. Defaults to the packaged marker on disk. */
  readSigningState?: (() => MacDesktopSigningState) | null;
  /** Test seam: supply a fake driver client instead of spawning the helper. */
  createDriverClient?: MacDesktopDriverClientFactory | null;
  /**
   * The brain service sets this. Its exits are restarts (an update, a service
   * restart), so the helper hands the lanes' apps to the main screen instead
   * of quitting them, and the next start of this service takes them back
   * onto their lanes. An in-app runtime leaves it off: quitting ADE there is a
   * deliberate stop of every lane. Mac only.
   */
  handOffAppsOnExit?: boolean | null;
};

type DriverDisplayReply = MacDesktopDisplay & { displayId?: number | null };

/**
 * The driver's `mode`, in the shared type's spelling. A DAEX Cloud Mac lane
 * reports `primary-display`: a real display the lane has to itself (the VM is
 * the lane's), so every policy that asks "private or shared" treats it as the
 * lane's own screen, the same as `virtual`. Status carries `cloudMac: true`
 * for surfaces that need to tell the two apart.
 */
function readDriverDisplayMode(mode: unknown): MacDesktopDisplayMode | undefined {
  if (mode == null) return undefined;
  if (mode === "primary-display") return "virtual";
  return mode as MacDesktopDisplayMode;
}

/** A CoreGraphics display id, or null when the driver reports none. */
function asNullableDisplayId(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw === 0) return null;
  return Math.floor(raw);
}

/**
 * What the runtime actually holds.
 *
 * `MacDesktopServiceApi` is the cross-process contract every surface is built
 * against; these few extras are in-process only — a subscription for the Work
 * tools mirror, the lane's process question, and the resolution setting — and
 * they are named here rather than left implicit so a caller can be typed
 * against them.
 */
export type MacDesktopRuntimeService = MacDesktopServiceApi & {
  /**
   * Stops the screen helper while no lane screen, lease or call uses it. The
   * brain calls it with no window and no other machine connected; the next
   * call that needs the helper starts it again. Host-local.
   */
  releaseIdleDriver(): boolean;
  /**
   * Stops the owner's screen now when nothing on it is in use (no window, no
   * viewer, no recording, no lease). A scout's turn ending calls it.
   */
  releaseIfUnused(laneId: string): Promise<{ released: boolean }>;
  /**
   * The lane whose display holds this process's windows, or null. App Control
   * asks before it attaches, so one lane cannot drive an app another lane
   * parked on its screen. Host-local, so it is not on the shared contract.
   */
  laneForProcess(pid: number): string | null;
  /**
   * The sync live view's stream owner. Kept off `startStream` so a subscription
   * id never lands in `viewerChatSessionIds`, which clients read as chats.
   */
  startStreamForSubscription(args: {
    laneId: string;
    subscriptionId: string;
  }): Promise<MacDesktopStreamStatus>;
  /**
   * Drops one sync-socket subscription and stops the encoder when it was the
   * lane's last asker.
   */
  releaseStreamSubscription(subscriptionId: string): Promise<void>;
  /**
   * Whether the lane has a display right now, answered from memory.
   *
   * `getDisplay` is async because it is part of the cross-process contract;
   * the two callers that need this answer on a hot path — the one-line prompt
   * directive and the lane's own display question — run inside the chat send
   * path and must not await a service call to decide to do nothing.
   */
  hasDisplaySync(laneId: string | null | undefined): boolean;
  /**
   * Whether this host can give a lane a display at all: a Mac with the driver
   * installed. The computer-use prompt asks it on the send path, so a lane that
   * has not started a display yet still learns the lane screen exists instead
   * of reaching for the user's real screen.
   */
  supportsLaneDisplaySync(): boolean;
  /**
   * The host platform of the seat (`darwin` or `win32`), so the prompt directive
   * names the right screen. Sync, like `supportsLaneDisplaySync`.
   */
  seatHostPlatform(): NodeJS.Platform;
  /**
   * The sync live view's activity hook. A viewer that keeps receiving records
   * is watching, so the encoder must not treat the lane as idle between input
   * events; the fan-out calls this on subscribe and while frames flow.
   */
  noteStreamActivity(laneId: string): void;
  /**
   * Linux only: the environment that puts a process's windows on the lane's
   * screen, for an app ADE starts in a terminal (App Control). `start` brings
   * the screen up first when it is not running; without it, a lane with no
   * screen answers null. Null on every other seat. A screen that cannot start
   * throws the screen's own error, which says what to install.
   */
  laneScreenLaunchEnv(args: { laneId: string; start: boolean }): Promise<LinuxLaneLaunchEnv | null>;
  /**
   * An app on the lane's screen was just driven some other way (App Control
   * over CDP): the screen is in use, so the idle sweep keeps it.
   */
  noteLaneScreenUse?(laneId: string): void;
  readonly resolutionSettingKey: string;
  setResolution(preset: MacDesktopResolutionPreset): void;
  getResolution(): MacDesktopResolutionPreset;
};

export function createMacDesktopService(serviceDeps: MacDesktopServiceDeps): MacDesktopRuntimeService {
  // A chat on another machine stands in for a lane with its work copy here
  // (`remote-work-…`, `ade screen … --machine`): the copy is the lane's
  // folder, and it is named for that chat's machine.
  const deps: MacDesktopServiceDeps = {
    ...serviceDeps,
    ...withRemoteWorkLaneResolvers(serviceDeps.projectRoot, serviceDeps),
  };
  const platform = deps.platform ?? process.platform;
  const now = deps.now ?? (() => Date.now());
  /**
   * The host adapter. When one is not injected this is the Mac virtual display,
   * reproduced here so every existing caller and test runs the identical path
   * it always did.
   */
  const seatAdapter: DesktopSeatAdapter = deps.seat ?? {
    id: "mac-virtual-display",
    platform: "darwin",
    unsupportedMessage: MAC_DESKTOP_MACOS_ONLY_MESSAGE,
    unsupportedTitle: "Mac Desktop needs macOS",
    driverLabel: "Mac Desktop",
    resolveExecutablePath: () => resolveMacDesktopDriverBinary({ platform, logger: deps.logger }),
    createProvider: createMacVirtualDisplayProvider,
    createDriverClient: null,
    permissionsSupported: true,
    displayName: macDesktopDisplayName,
  };
  /**
   * The seat facts, derived once.
   *
   * `seatPlatform` is the platform the adapter serves, not necessarily this
   * process's: a host can run a service for a seat it cannot itself host. The
   * two booleans are what every policy branch below asks, so a new seat or a
   * new platform edits this block instead of guessing which expression a
   * branch meant.
   */
  const seatPlatform = seatAdapter.platform;
  const isMacSeat = seatAdapter.id === "mac-virtual-display";
  const isCloudMacSeat = isMacSeat && Boolean(deps.isCloudMac ?? isAdeCloudMac());
  const isWindowsSeat = seatPlatform === "win32";
  const isLinuxSeat = seatPlatform === "linux";
  const seatSupported = platform === seatPlatform;
  const handoffPath = deps.handOffAppsOnExit && seatSupported && isMacSeat
    ? path.join(resolveProjectAdeDir(deps.projectRoot), MAC_DESKTOP_HANDOFF_FILE)
    : null;
  // A Linux host whose brain has no Linux adapter says so rather than
  // "needs macOS"; with the adapter, the adapter's own words apply.
  const linuxHost = platform === "linux" && !isLinuxSeat;
  const unsupportedMessage = linuxHost ? LANE_SCREEN_LINUX_UNSUPPORTED_MESSAGE : seatAdapter.unsupportedMessage;
  const unsupportedTitle = linuxHost ? `Update ${BRAND.NAME} for Linux lane screens` : seatAdapter.unsupportedTitle;
  const captureOutcome = (outcome: MacDesktopAnalyticsProperties["outcome"]): void => {
    deps.captureAnalytics?.({ action: "mac_desktop", outcome });
  };

  /** The app name macOS addresses in its permission UI. */
  const responsibleAppName = (): string => {
    if (deps.resolveResponsibleAppName) return deps.resolveResponsibleAppName();
    // The env names the app on disk (ADE.app); System Settings lists it as DAEX.
    const fromEnv = process.env.ADE_DESKTOP_APP_NAME?.trim();
    return installedDesktopAppDisplayName(fromEnv && fromEnv.length ? fromEnv : "ADE");
  };

  /** How the running app was signed, for the ad-hoc grant note. */
  // A "yes" never changes while this process runs; a "no" is re-checked, since
  // the driver can be installed after the brain starts.
  let laneDisplaySupportCache: { supported: boolean; checkedAt: number } | null = null;
  let signingCache: MacDesktopSigningState | null = null;
  const signingState = (): MacDesktopSigningState => {
    if (deps.readSigningState) return deps.readSigningState();
    // Resolved once: the signing identity cannot change while this process
    // runs, and `getStatus` is a hot read that must not stat the app on every
    // call.
    if (signingCache === null) {
      signingCache = resolveAdeSigningState({
        platform,
        driverBinaryPath: resolveMacDesktopDriverBinary({ platform, logger: deps.logger }),
      });
    }
    return signingCache;
  };

  const ownership = createMacDesktopOwnershipRegistry({ now });
  const leases = createMacDesktopLeaseRegistry({ now });
  const observations = createMacDesktopObservations({
    projectRoot: deps.projectRoot,
    ...(deps.resolveLaneWorktreePath ? { resolveLaneWorktreePath: deps.resolveLaneWorktreePath } : {}),
    ...(deps.ingestArtifacts ? { ingestArtifacts: deps.ingestArtifacts } : {}),
    ...(deps.resolvePrimaryPrUrl ? { resolvePrimaryPrUrl: deps.resolvePrimaryPrUrl } : {}),
  });

  let disposed = false;
  let handoffLifecycle: ReturnType<typeof createMacDesktopHandoff> | null = null;
  let driverLifecycle: MacDesktopDriverLifecycle;
  /**
   * laneId → the last display start or stop queued for the lane.
   *
   * Every start and stop of a lane's display runs through this, one after
   * another. A stop that ran beside a start destroyed nothing (the display
   * did not exist yet) and the start then stored a display nobody had asked
   * for any more. A start whose tail is a start joins it: two chats asking
   * at once get one display.
   */
  const lifecycleTails = new Map<string, { kind: "start" | "stop"; done: Promise<unknown> }>();
  /**
   * Lanes this process is tearing down right now.
   *
   * The helper emits `display-destroyed` for a `display.destroy` ADE asked for,
   * so without this the service published the event twice: once from the driver
   * with the generic reason `stopped`, and once from `destroyDisplay` with the
   * real one. The driver-originated copy is dropped while a destroy of ours is
   * in flight; a display that dies on its own still reaches clients.
   */
  const destroyingLanes = new Set<string>();
  /**
   * Linux: laneId → the environment that puts a process on the lane's screen,
   * from the helper's `display.create` reply. Written by every create, so an
   * entry is the live display's whenever `ownership` has one for the lane.
   */
  const linuxLaunchEnvs = new Map<string, LinuxLaneLaunchEnv>();
  let sweepTimer: ReturnType<typeof setInterval> | null = null;
  let lastSweepAtMs = now();

  /**
   * In-process subscribers, alongside `onEvent`.
   *
   * The Work tools mirror holds `Pick<MacDesktopServiceApi, "getStatus"> &
   * { subscribe }` so it can re-read lane state on a change without being able
   * to start a display or move a pointer.
   */
  const listeners = new Set<(payload: MacDesktopEventPayload) => void>();

  /** The last `clients/viewers` a lane's stream reported, so only a change is logged. */
  const streamAudience = new Map<string, string>();
  let lastLoggedHealthState: string | null = null;

  /**
   * The last Windows status read, and whether a long Windows op is pending.
   *
   * The Windows helper serializes requests, so a `windows.status` (or a health
   * `ping`) sent while a private `display.create` is waiting on the interactive
   * sign-in would sit behind it and trip the short status read timeout — a
   * false failure for a host that is working exactly as designed. While a long
   * op is in flight the service answers from this cache instead of sending a
   * fresh request, so a pane polling `getStatus` sees the last real state and
   * never a timeout.
   */
  let lastWindowsDesktopStatus: WindowsDesktopStatus | null = null;
  let windowsLongOperationInFlight = 0;

  /**
   * The persistent record of what happened to each lane's display.
   *
   * One place, fed by the same events every client sees, so the log cannot
   * disagree with what the pane was told. Ids, app names, sizes and reasons
   * only: no file path, no token, no window title.
   */
  const logEvent = (payload: MacDesktopEventPayload): void => {
    switch (payload.type) {
      case "display-created":
        deps.logger.info("mac_desktop.display_created", {
          laneId: payload.display.laneId,
          displayId: payload.display.displayId,
          mode: payload.display.mode,
          width: payload.display.width,
          height: payload.display.height,
        });
        return;
      case "display-destroyed":
        streamAudience.delete(payload.laneId);
        deps.logger[payload.reason === "driver_lost" ? "warn" : "info"]("mac_desktop.display_destroyed", {
          laneId: payload.laneId,
          reason: payload.reason,
          ...(payload.appsLeftOpen?.length ? { appsLeftOpen: payload.appsLeftOpen.map((app) => app.appName) } : {}),
        });
        return;
      case "stream-started":
        streamAudience.set(payload.status.laneId, `${payload.status.clients}/${payload.status.viewerChatSessionIds.length}`);
        deps.logger.info("mac_desktop.stream_started", {
          laneId: payload.status.laneId,
          fps: payload.status.fps,
          clients: payload.status.clients,
          viewers: payload.status.viewerChatSessionIds.length,
        });
        return;
      case "stream-stopped":
        streamAudience.delete(payload.status.laneId);
        deps.logger.info("mac_desktop.stream_stopped", {
          laneId: payload.status.laneId,
          lastError: payload.status.lastError,
        });
        return;
      case "stream-error":
        deps.logger.warn("mac_desktop.stream_error", {
          laneId: payload.status.laneId,
          error: payload.status.lastError,
        });
        return;
      case "stream-status": {
        const audience = `${payload.status.clients}/${payload.status.viewerChatSessionIds.length}`;
        if (streamAudience.get(payload.status.laneId) === audience) return;
        streamAudience.set(payload.status.laneId, audience);
        deps.logger.info("mac_desktop.stream_viewers_changed", {
          laneId: payload.status.laneId,
          running: payload.status.running,
          clients: payload.status.clients,
          viewers: payload.status.viewerChatSessionIds.length,
        });
        return;
      }
      case "recording-changed":
        deps.logger[payload.status.lastError ? "warn" : "info"](
          payload.status.running ? "mac_desktop.recording_started" : "mac_desktop.recording_stopped",
          {
            laneId: payload.status.laneId,
            durationMs: payload.status.durationMs,
            captioned: Boolean(payload.status.caption),
            error: payload.status.lastError ?? null,
          },
        );
        return;
      case "permission-changed":
        deps.logger.info("mac_desktop.permissions_changed", { ...payload.permissions });
        return;
      case "driver-health":
        if (payload.health.state === lastLoggedHealthState) return;
        lastLoggedHealthState = payload.health.state;
        deps.logger[payload.health.state === "running" || payload.health.state === "starting" ? "info" : "warn"](
          "mac_desktop.driver_health",
          { state: payload.health.state, version: payload.health.version },
        );
        return;
      case "observation": {
        const reason = payload.observation.truncatedReason;
        if (reason !== "timeout" && reason !== "stalled") return;
        deps.logger.warn("mac_desktop.observe_truncated", {
          laneId: payload.laneId,
          reason,
          stalledApps: payload.observation.stalledApps ?? [],
          elementCount: payload.observation.elementCount,
        });
        return;
      }
      default:
        return;
    }
  };

  const emit = (payload: MacDesktopEventPayload): void => {
    logEvent(payload);
    try {
      deps.onEvent?.(payload);
    } catch (error) {
      deps.logger.debug("mac_desktop.event_listener_failed", {
        type: payload.type,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    for (const listener of [...listeners]) {
      try {
        listener(payload);
      } catch (error) {
        deps.logger.debug("mac_desktop.subscriber_failed", {
          type: payload.type,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  // -------------------------------------------------------------------------
  // Gates
  // -------------------------------------------------------------------------

  const assertSupported = (): void => {
    if (!seatSupported) {
      throw new MacDesktopError("MAC_DESKTOP_UNSUPPORTED_PLATFORM", unsupportedMessage);
    }
  };

  const assertPermission = (which: "screenRecording" | "accessibility"): void => {
    driverLifecycle.assertPermission(which);
  };

  const requireDisplay = (laneId: string): MacDesktopDisplay => {
    const display = ownership.getDisplay(laneId);
    if (!display) {
      throw new MacDesktopError(
        "MAC_DESKTOP_NO_DISPLAY",
        `Lane ${laneId} has no ${productName} screen. Start one first.`,
      );
    }
    return display;
  };

  const toServiceError = (error: unknown): Error => {
    if (error instanceof MacDesktopError) return error;
    if (error instanceof MacDesktopOwnershipError) return new MacDesktopError(error.code, error.message);
    if (error instanceof MacDesktopObservationError) return new MacDesktopError(error.code, error.message);
    if (error instanceof MacDesktopDriverError) return new MacDesktopError(error.code, error.message);
    return error instanceof Error ? error : new Error(String(error));
  };

  const ensureProvider = async () => driverLifecycle.ensureProvider();
  const activeProvider = () => driverLifecycle.activeProvider();

  const streamingDeps: Parameters<typeof createMacDesktopStreaming>[0] = {
    onStreamNeverSent: () => driverLifecycle.sampleCaptureStall("stream_never_sent"),
    logger: deps.logger,
    now,
    isDarwin: seatSupported,
    emit,
    ensureProvider,
    activeProvider,
    requireDisplay: (laneId) => {
      requireDisplay(laneId);
    },
    assertPermission,
    touchDisplay: (laneId) => ownership.touchDisplay(laneId),
    driverUnavailable: (message) => new MacDesktopError("MAC_DESKTOP_DRIVER_UNAVAILABLE", message),
  };
  const streaming = createMacDesktopStreaming(streamingDeps);
  const streamServer = streaming.streamServer;

  const recording = createMacDesktopRecording({
    logger: deps.logger,
    ...(deps.resolveLaneName ? { resolveLaneName: deps.resolveLaneName } : {}),
    now,
    isDarwin: seatSupported,
    emit,
    observations,
    ensureProvider,
    activeProvider,
    requireDisplay: (laneId) => {
      requireDisplay(laneId);
    },
    assertPermission,
    recordingNotRunning: (laneId, partialFilePath) => new MacDesktopError(
      "MAC_DESKTOP_RECORDING_NOT_RUNNING",
      partialFilePath
        ? `Lane ${laneId} is not recording its desktop. The last recording failed to finalise; its file is at ${partialFilePath}.`
        : `Lane ${laneId} is not recording its desktop.`,
    ),
    onRecordingFiled: () => captureOutcome("recorded"),
    demoEngines: deps.demoEngines ?? createDemoEngineSet({ logger: deps.logger }),
    seatPlatform,
  });
  const recordings = recording.recordings;

  /** "Mac Desktop" / "Windows Desktop", for the sentences this file writes. */
  const productName = desktopProductName(seatPlatform);

  const leaseFlow = createMacDesktopLeaseFlow({
    logger: deps.logger,
    isDarwin: seatSupported,
    leases,
    emit,
    requireDisplay: (laneId) => {
      requireDisplay(laneId);
    },
    activeProvider,
    ...(deps.requestChatInput ? { requestChatInput: deps.requestChatInput } : {}),
    platform: seatPlatform,
    isCloudMac: isCloudMacSeat,
    seatModeOf: (laneId) => ownership.getDisplay(laneId)?.seatMode ?? null,
    serviceError: (code, message) => new MacDesktopError(code, message),
  });
  const pushLease = leaseFlow.pushLease;

  const windowsOps = createWindowsDesktopOperations({
    platform: seatPlatform,
    assertSupported,
    serviceError: (code, message) => new MacDesktopError(code, message),
    emit,
    lastStatus: () => lastWindowsDesktopStatus,
    ownership,
    leases,
    pushLease,
  });

  const input = createMacDesktopInput({
    now,
    logger: deps.logger,
    platform: seatPlatform,
    isCloudMac: isCloudMacSeat,
    takeCloudMacLease: leaseFlow.takeCloudMacLease,
    takeSharedSeatLease: windowsOps.takeSharedSeatLease,
    emit,
    ensureProvider,
    requireDisplay,
    assertPermission,
    observations,
    ownership,
    leases,
    noteStreamActivity: (laneId) => streamServer.noteActivity(laneId),
    toServiceError,
    serviceError: (code, message) => new MacDesktopError(code, message),
    onAgentActed: () => {
      captureOutcome("agent_drove");
      // An agent really used this lane's screen, not just that it opened.
      markFeatureFound("private-desktop");
    },
  });
  // The takeover fast path on the stream server goes straight to the input
  // module; bound here because input is built after streaming.
  streamingDeps.postRealInput = (args) => input.postRealInput(args);

  const windowLifecycle = createMacDesktopWindows({
    logger: deps.logger,
    isDarwin: seatSupported,
    emit,
    ensureProvider,
    activeProvider,
    requireDisplay: (laneId) => {
      requireDisplay(laneId);
    },
    assertPermission,
    ownership,
    appControlLaneForProcess: deps.appControlLaneForProcess ?? null,
  });

  // -------------------------------------------------------------------------
  // The driver
  // -------------------------------------------------------------------------

  /** A lane's display changed before its start stored the display. */
  const pendingDisplayPlacements = new Map<string, {
    origin: { x: number; y: number };
    width?: number;
    height?: number;
    scale?: number;
  }>();

  const handleDriverEvent = (event: Record<string, unknown> & { event: string }): void => {
    const laneId = asNullableString(event.laneId);
    switch (event.event) {
      case "display-moved": {
        // macOS re-arranged the displays (adding any display moves the others)
        // and the helper moved this lane's windows with its display. Clients
        // upsert on `display-created`, so the new placement goes out as that.
        if (!laneId) return;
        const origin = asRecord(event.origin);
        const placementUpdate = {
          origin: {
            x: asNumber(origin.x, 0),
            y: asNumber(origin.y, 0),
          },
          ...(typeof event.width === "number" ? { width: event.width } : {}),
          ...(typeof event.height === "number" ? { height: event.height } : {}),
          ...(typeof event.scale === "number" ? { scale: event.scale } : {}),
        };
        const stored = ownership.getDisplay(laneId);
        if (!stored) {
          // A start still in flight: the move can be read off stdout before
          // the create reply is stored, and the helper will not report it
          // again. Held for `startInternal` to apply.
          pendingDisplayPlacements.set(laneId, placementUpdate);
          return;
        }
        const updated = ownership.setDisplay({
          ...stored,
          origin: {
            x: asNumber(origin.x, stored.origin.x),
            y: asNumber(origin.y, stored.origin.y),
          },
          width: asNumber(event.width, stored.width),
          height: asNumber(event.height, stored.height),
          scale: asNumber(event.scale, stored.scale),
        });
        emit({ type: "display-created", display: updated });
        return;
      }
      case "windows-changed": {
        if (!laneId) return;
        const windows = asWindows(event.windows);
        ownership.reconcileWindows(laneId, windows);
        for (const window of windows) {
          if (window.laneId !== laneId) continue;
          try {
            ownership.claimWindow({
              laneId,
              windowId: window.id,
              pid: window.pid,
              bundleId: window.bundleId,
              appName: window.appName,
              origin: window.origin,
              singleInstance: window.singleInstance,
            });
          } catch {
            // A window the driver parked for another lane's app is reported,
            // never re-owned here; `claim` is where that refusal belongs.
          }
        }
        ownership.touchDisplay(laneId);
        emit({ type: "windows-changed", laneId, windows });
        return;
      }
      case "permissions-changed":
      case "permission-changed": {
        const next = asRecord(event.permissions) as unknown as MacDesktopPermissions;
        driverLifecycle.applyPermissions(next);
        return;
      }
      case "stream-error": {
        if (!laneId) return;
        // The Windows helper keeps capturing after an error (a locked PC
        // resumes on unlock); on macOS and Linux the capture has ended.
        streaming.recordError(laneId, asNullableString(event.message) ?? "The desktop encoder failed.", !isWindowsSeat);
        return;
      }
      case "recording-interrupted": {
        // The helper's recorder lost its encoder (ffmpeg exited: disk full, an
        // OOM kill, a codec error). The helper keeps the dead recorder until
        // `stop`, so without this the pane shows a running recording whose
        // every later frame is dropped, and only a stop reveals the loss. The
        // helper sends it once; a stop already running ignores a repeat.
        if (!laneId) return;
        const interruption = asNullableString(event.error) ?? "The lane's recording stopped unexpectedly.";
        if (isLinuxSeat) reportLinuxScreenProblem("recording_interrupted");
        recording.interruptRecording(laneId, interruption);
        return;
      }
      case "window-not-parked": {
        // The window is still on the user's own screen. Only the surface
        // watching the lane can say so, so this is forwarded rather than logged.
        if (!laneId) return;
        const windowId = asNumber(event.windowId, 0);
        if (!windowId) return;
        emit({
          type: "window-not-parked",
          laneId,
          windowId,
          reason: asNullableString(event.reason) ?? "The window could not be moved to this lane's display.",
        });
        return;
      }
      case "display-destroyed": {
        if (!laneId) return;
        // Our own `display.destroy` is echoed back as this event. `destroyDisplay`
        // publishes the real reason itself, so the echo is dropped rather than
        // publishing a second, vaguer copy of the same fact.
        if (destroyingLanes.has(laneId)) return;
        // `terminated`: the window server ended the display. To every client
        // that is the same fact as a lost driver — the screen is gone and
        // nobody asked — so it is published with that reason.
        forgetDisplay(
          laneId,
          asNullableString(event.reason) === "terminated" ? "driver_lost" : "stopped",
          asAppsLeftOpen(event.appsLeftOpen),
        );
        return;
      }
      case "windows-state-changed": {
        // Windows only. The native event carries only a hint (typically
        // `{locked}`); the authoritative shape is `windows.status`, so this
        // refreshes through the provider and republishes the normalized status.
        if (!isWindowsSeat) return;
        const provider = driverLifecycle.activeProvider();
        if (!provider?.windowsStatus) return;
        void provider.windowsStatus().then((status) => {
          lastWindowsDesktopStatus = status;
          const merged = windowsOps.withOperation(status);
          if (merged) emit({ type: "windows-desktop-changed", status: merged });
        }).catch((error: unknown) => {
          deps.logger.debug("mac_desktop.windows_state_refresh_failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        });
        return;
      }
      default:
        deps.logger.debug("mac_desktop.driver_event", { event: event.event, laneId });
    }
  };

  /**
   * Drops a lane whose display is gone without ADE asking — the helper died
   * or was restarted, or the window server ended the display — and tells every
   * client, one fact per event, so each surface lands on Off.
   *
   * `display-destroyed` alone was not enough: a surface that keeps its own
   * copy of the window list, the lease or the stream (the tool tile's "Mac
   * Desktop active · 1 window", the floating player, the phone) only updates
   * on the event for that piece, and kept showing a live desktop that no
   * longer existed. So each piece this lane held is announced as released
   * before the display itself. `destroyDisplay` is the path for a display ADE
   * asked to destroy.
   */
  const forgetDisplay = (
    laneId: string,
    reason: MacDesktopDisplayDestroyedReason,
    appsLeftOpen: MacDesktopAppLeftOpen[] = [],
  ): void => {
    const hadDisplay = ownership.hasDisplay(laneId);
    const hadWindows = ownership.windowCount(laneId) > 0;
    const wasStreaming = streamServer.isStreaming(laneId);
    const hadLease = leases.get(laneId) != null;
    const liveRecording = recordings.get(laneId);
    streaming.forgetLane(laneId);
    observations.forgetLane(laneId);
    leases.releaseLane(laneId);
    recording.forgetLane(laneId);
    ownership.removeDisplay(laneId);
    linuxLaunchEnvs.delete(laneId);
    if (wasStreaming) {
      emit({ type: "stream-stopped", status: streaming.buildStreamStatus(laneId, { redacted: true }) });
    }
    if (liveRecording?.running) {
      emit({
        type: "recording-changed",
        status: {
          ...liveRecording,
          running: false,
          lastError: `The lane's ${productName} screen was lost before the recording stopped.`,
        },
      });
    }
    if (hadLease) emit({ type: "lease-changed", laneId, lease: null });
    if (hadWindows) emit({ type: "windows-changed", laneId, windows: [] });
    if (hadDisplay) {
      emit({ type: "display-destroyed", laneId, reason, ...(appsLeftOpen.length ? { appsLeftOpen } : {}) });
    }
  };

  const onDriverLost = (reason: string): void => {
    // A Windows driver that retired itself after a wedged teardown took no
    // screen with it when no lane had one: keep the just-finished recording
    // and stream state, and say nothing to the pane.
    if (reason === MAC_DESKTOP_DRIVER_RETIRED_REASON && ownership.laneIds().length === 0) {
      deps.logger.info("mac_desktop.driver_retired_idle", {});
      return;
    }
    deps.logger.warn("mac_desktop.driver_lost", { reason, lanes: ownership.laneIds() });
    // Only a loss that took a lane's screen: an idle exit would use up the
    // once-per-process report before a real one.
    const lostLanes = ownership.laneIds().length;
    if (isLinuxSeat && lostLanes > 0) reportLinuxScreenProblem("helper_lost", { lanes: lostLanes });
    for (const laneId of ownership.laneIds()) forgetDisplay(laneId, "driver_lost");
    ownership.clear();
    linuxLaunchEnvs.clear();
    recording.clear();
    streaming.clear();
    // A helper that exited on a signal handed its lanes' apps off on the way
    // out; the replacement takes them back.
    handoffLifecycle?.schedule(1_000);
  };

  driverLifecycle = createMacDesktopDriverLifecycle({
    logger: deps.logger,
    platform,
    supportedPlatforms: [seatPlatform],
    unsupportedMessage,
    unsupportedTitle,
    driverLabel: seatAdapter.driverLabel,
    permissionsSupported: seatAdapter.permissionsSupported,
    resolveExecutablePath: seatAdapter.resolveExecutablePath,
    createProvider: seatAdapter.createProvider,
    // The Windows adapter builds its client with the host-mode launch args;
    // for the Mac adapter this stays the test seam (or null → Mac default).
    createDriverClient: seatAdapter.createDriverClient ?? deps.createDriverClient,
    driverEnv: handoffPath ? { ADE_DESKTOP_DRIVER_HANDOFF_PATH: handoffPath } : null,
    assertSupported,
    serviceError: (code, message) => new MacDesktopError(code, message),
    permissionError: (which) => new MacDesktopError(
      "MAC_DESKTOP_PERMISSION_REQUIRED",
      which === "screenRecording"
        ? `${BRAND.NAME} needs Screen Recording permission to capture this display. Grant it in System Settings › Privacy & Security › Screen Recording, then try again.`
        : `${BRAND.NAME} needs Accessibility permission to drive windows on this display. Grant it in System Settings › Privacy & Security › Accessibility, then try again.`,
    ),
    emit,
    handleDriverEvent,
    onDriverLost,
    listDisplays: () => ownership.listDisplays(),
    laneIds: () => ownership.laneIds(),
    forgetDisplay: (laneId, reason) => forgetDisplay(laneId, reason),
    isDestroyingLane: (laneId) => destroyingLanes.has(laneId),
    hostIsLocal: () => (deps.hostIsLocal ? deps.hostIsLocal() : true),
  });

  // -------------------------------------------------------------------------
  // Status
  // -------------------------------------------------------------------------

  /**
   * The Linux helper's report plus the one command that installs what is
   * missing.
   *
   * The report is parsed where it arrives (the driver lifecycle, which must not
   * depend on package management); the command is derived here, where the
   * status is built, because that is the string the status and the setup verb
   * hand to a person.
   */
  const linuxDesktopStatusFacts = (): LinuxDesktopHostFacts | null => {
    const report = driverLifecycle.linuxHostReport();
    if (!report) return null;
    logLinuxHostReport(report);
    return { ...report, installCommand: linuxDesktopInstallCommand(report.missing) };
  };

  const buildStatus = async (args: MacDesktopGetStatusArgs = {}): Promise<MacDesktopStatus> => {
    const laneId = args.laneId?.trim() || null;
    const driverHealth = driverLifecycle.driverHealth() ?? {
      state: seatSupported ? "starting" as const : "unsupported" as const,
      title: seatSupported ? `${seatAdapter.driverLabel} is starting` : unsupportedTitle,
      message: seatSupported ? `${BRAND.NAME} is preparing the native desktop driver.` : unsupportedMessage,
      recovery: seatSupported ? "retry" as const : null,
      version: null,
    };
    const supported = seatSupported && driverHealth.state !== "missing" && driverHealth.state !== "unsupported";
    const windows = laneId
      ? await withDeadline(windowLifecycle.listInternal(laneId), STATUS_DRIVER_READ_TIMEOUT_MS, [])
      : [];
    // Read after the window list, not before it: the display can be dropped
    // while that read is in flight, and a status must not report it anyway.
    const display = laneId ? ownership.getDisplay(laneId) : null;
    const streamStatus = laneId ? streaming.buildStreamStatus(laneId, { redacted: true }) : null;
    const base: MacDesktopStatus = {
      platform,
      supported,
      unsupportedReason: supported
        ? null
        : (seatSupported ? driverHealth.message : unsupportedMessage),
      driver: driverHealth,
      permissions: driverLifecycle.permissions,
      displayMode: seatSupported ? driverLifecycle.displayMode : "unavailable",
      display,
      windows,
      lease: laneId ? leases.get(laneId) : null,
      stream: streamStatus && streamStatus.running
        ? {
          running: streamStatus.running,
          idle: streamStatus.idle,
          fps: streamStatus.fps,
          bitrateKbps: streamStatus.bitrateKbps,
          lastError: streamStatus.lastError,
        }
        : null,
      recording: laneId ? recordings.get(laneId) ?? null : null,
      lanes: ownership.laneSummaries((lane) => streamServer.isStreaming(lane)),
      hostIsLocal: deps.hostIsLocal ? deps.hostIsLocal() : true,
      responsibleAppName: responsibleAppName(),
      signing: signingState(),
      windowsDesktop: windowsOps.withOperation(await readWindowsDesktopStatus()),
      ...(isLinuxSeat ? { linuxDesktop: linuxDesktopStatusFacts() } : {}),
      ...(isCloudMacSeat ? { cloudMac: true } : {}),
    };
    // `open.newInstance` is the Mac driver's alone: the Windows and Linux
    // seats would drop `--new-instance` without a word.
    const capabilities = MAC_DESKTOP_BRAIN_CAPABILITIES.filter(
      (capability) => capability !== "open.newInstance" || (isMacSeat && seatSupported),
    );
    return { ...base, seat: describeDesktopSeat(base), capabilities };
  };

  /**
   * The Windows-only status, or null on any other host.
   *
   * A read, never a probe that can throw: an older helper that answers no
   * `windows.status` degrades to null instead of failing the whole status.
   */
  const readWindowsDesktopStatus = async (): Promise<WindowsDesktopStatus | null> => {
    if (!isWindowsSeat) return null;
    // Never queue a read behind a long create: answer from the last real one.
    if (windowsLongOperationInFlight > 0) return lastWindowsDesktopStatus;
    const provider = driverLifecycle.activeProvider();
    if (!provider?.windowsStatus) return lastWindowsDesktopStatus;
    const next = await withDeadline(
      provider.windowsStatus(),
      STATUS_DRIVER_READ_TIMEOUT_MS,
      lastWindowsDesktopStatus,
    );
    if (next) lastWindowsDesktopStatus = next;
    return next;
  };

  // -------------------------------------------------------------------------
  // Display lifecycle
  // -------------------------------------------------------------------------

  const readResolution = (requested?: MacDesktopResolutionPreset | null): MacDesktopResolutionPreset => {
    if (requested && requested in MAC_DESKTOP_RESOLUTION_PRESETS) return requested;
    const stored = deps.readSetting?.<string>(MAC_DESKTOP_RESOLUTION_SETTING_KEY) ?? null;
    if (stored && stored in MAC_DESKTOP_RESOLUTION_PRESETS) return stored as MacDesktopResolutionPreset;
    // A Linux screen is drawn and encoded in software, usually on a small
    // server: 1080p unless the user picked a size.
    return isLinuxSeat ? "1080p" : MAC_DESKTOP_DEFAULT_RESOLUTION;
  };

  /**
   * `restoreSize`: the size a lane's display had before a brain restart, when
   * the restore re-creates it. It is not written as the preference the way an
   * explicit `resolution` is: the user's choice for new screens stays theirs.
   */
  const startInternal = async (
    args: MacDesktopStartArgs,
    restoreSize: { width: number; height: number } | null = null,
  ): Promise<MacDesktopStatus> => {
    const laneId = args.laneId.trim();
    if (!laneId) throw new MacDesktopError("MAC_DESKTOP_NO_DISPLAY", "start needs a laneId.");
    // An explicit resolution is a preference first: it is what the next start
    // on this host uses, whether or not a display is live right now.
    const requested = args.resolution && args.resolution in MAC_DESKTOP_RESOLUTION_PRESETS
      ? args.resolution
      : null;
    if (requested) deps.writeSetting?.(MAC_DESKTOP_RESOLUTION_SETTING_KEY, requested);
    // The backend first: bringing it up reads its health, and that read drops
    // any display the helper no longer has. Checking `existing` before it made
    // `start` answer "already running" for a screen that was gone, and every
    // command after it fail with "no display".
    await driverLifecycle.ensureProvider();
    const existing = ownership.getDisplay(laneId);
    if (existing && args.seatMode === "shared" && existing.seatMode !== "shared") {
      // Asking for the main desktop must never come back as the private screen.
      throw new MacDesktopError(WINDOWS_DESKTOP_CONSENT_REQUIRED_CODE, WINDOWS_DESKTOP_PRIVATE_ALREADY_RUNNING_MESSAGE);
    }
    if (existing) {
      const wanted = requested ? MAC_DESKTOP_RESOLUTION_PRESETS[requested] : null;
      // A DAEX Cloud Mac's screen is its primary display, whose size this can't
      // change: a new one would close the lane's apps and come back as it was.
      const sameSize = !wanted
        || isCloudMacSeat
        || (existing.width === wanted.width && existing.height === wanted.height);
      if (sameSize) {
        ownership.touchDisplay(laneId);
        return await buildStatus({ laneId });
      }
      // The driver has no resize op, so a new size is a new display. Saying
      // "ok" and leaving the old size in place — which is what returning the
      // existing display did — made `ade screen display 1080p` a no-op
      // that reported success. The same as `stop`: the apps the lane opened
      // quit, claimed windows go back to the user's screen, and the caller
      // re-opens what it still needs.
      await destroyDisplay(laneId, "stopped");
    }
    const seat = await driverLifecycle.ensureProvider();
    await driverLifecycle.reconcileDisplays(seat);
    assertPermission("screenRecording");
    // Windows: decide the seat and refuse the impossible states here, at the
    // policy boundary, rather than letting an agent's ask reach the driver.
    // The helper also enforces all of this; a pre-check keeps a held or locked
    // host from spending the private sign-in timeout before failing.
    const windows = isWindowsSeat ? await readWindowsDesktopStatus() : null;
    let seatMode: WindowsDesktopSeatMode | undefined;
    if (isLinuxSeat && args.seatMode === "shared") {
      throw new MacDesktopError(
        "MAC_DESKTOP_UNSUPPORTED_PLATFORM",
        `A Linux lane screen is always its own private display; there is no shared desktop to use. Run: ${BRAND.CLI} screen start --text`,
      );
    }
    if (isWindowsSeat) {
      seatMode = args.seatMode ?? "private";
      if (seatMode === "private") {
        // The derived reason is the one place the state becomes a refusal, so
        // the code and the message cannot disagree.
        switch (windows?.privateUnavailableReason) {
          case "not_console_session":
            throw new MacDesktopError(
              WINDOWS_DESKTOP_NOT_CONSOLE_SESSION_CODE,
              `${BRAND.NAME} is not running on this PC's desktop, so it cannot start a private screen.`,
            );
          case "setup_required":
            throw new MacDesktopError(
              WINDOWS_DESKTOP_SETUP_REQUIRED_CODE,
              "Private Windows screens are not set up on this PC yet.",
            );
          case "locked":
            throw new MacDesktopError(
              WINDOWS_DESKTOP_LOCKED_CODE,
              "This PC is locked, so the private screen cannot start.",
            );
          case "held":
            if (windows?.heldByLaneId && windows.heldByLaneId !== laneId) {
              throw new MacDesktopError(
                WINDOWS_DESKTOP_HELD_CODE,
                `${windows.heldByLaneName
                  ? `Lane ${windows.heldByLaneName} (${windows.heldByLaneId}) is using the private Windows screen.`
                  : `Lane ${windows.heldByLaneId} is using the private Windows screen.`}`,
              );
            }
            break;
          default:
            break;
        }
      } else {
        // Trusted CTO clients may approve from any device. The dedicated
        // action supplies consent; session-bound agents cannot call it.
        if (args.sharedDesktopConsent !== true) {
          throw new MacDesktopError(
            WINDOWS_DESKTOP_CONSENT_REQUIRED_CODE,
            "Using the main Windows desktop needs the user's consent first.",
          );
        }
      }
    }
    const laneName = args.laneName?.trim()
      || (await Promise.resolve(deps.resolveLaneName?.(laneId)).catch(() => null))
      || null;
    const size = restoreSize ?? MAC_DESKTOP_RESOLUTION_PRESETS[readResolution(args.resolution)];
    const createArgs = {
      laneId,
      name: seatAdapter.displayName(laneName),
      width: size.width,
      height: size.height,
      scale: seatPlatform === "darwin" ? 2 : 1,
      ...(seatMode ? { seatMode } : {}),
      ...(args.sharedDesktopConsent === true ? { sharedDesktopConsent: true } : {}),
      // A DAEX Cloud Mac is the lane's own VM, and its live viewer streams the
      // Mac's primary display. A private virtual display there would pull the
      // lane's apps off the screen the viewer shows, so the lane uses the
      // primary display itself.
      ...(isCloudMacSeat ? { usePrimaryDisplay: true } : {}),
    };
    // The private sign-in wait serializes the helper's requests; status reads
    // fall back to the cache for its duration.
    const longWindowsCreate = isWindowsSeat && seatMode === "private";
    if (longWindowsCreate) windowsLongOperationInFlight += 1;
    let reply: DriverDisplayReply;
    // Only a move reported during THIS create may be applied to its reply.
    pendingDisplayPlacements.delete(laneId);
    try {
      reply = longWindowsCreate
        ? await windowsOps.run("start_private", laneId, async () => await seat.create(createArgs) as DriverDisplayReply)
        : await seat.create(createArgs) as DriverDisplayReply;
    } finally {
      if (longWindowsCreate) windowsLongOperationInFlight -= 1;
    }
    const display: MacDesktopDisplay = {
      laneId,
      // `offscreen-region` has no CoreGraphics display, and the driver says so
      // with a missing or zero id. Both become null here so no reader has to
      // treat 0 as "none" — 0 is a valid display id on macOS. On Windows the
      // private child session reports its session id here.
      displayId: asNullableDisplayId(reply.displayId),
      name: asNullableString(reply.name) ?? seatAdapter.displayName(laneName),
      mode: readDriverDisplayMode(reply.mode) ?? driverLifecycle.displayMode,
      width: asNumber(reply.width, size.width),
      height: asNumber(reply.height, size.height),
      scale: asNumber(reply.scale, seatPlatform === "darwin" ? 2 : 1),
      origin: {
        x: asNumber(asRecord(reply.origin).x, 0),
        y: asNumber(asRecord(reply.origin).y, 0),
      },
      createdAt: asNullableString(reply.createdAt) ?? new Date(now()).toISOString(),
      windowCount: 0,
      lastActivityAt: new Date(now()).toISOString(),
      // Windows only: which seat, so every surface can say private or shared.
      ...(seatMode ? { seatMode } : {}),
    };
    driverLifecycle.setDisplayMode(display.mode);
    if (isLinuxSeat) {
      const launchEnv = readLinuxLaneLaunchEnv(reply);
      if (launchEnv) linuxLaunchEnvs.set(laneId, launchEnv);
      else linuxLaunchEnvs.delete(laneId);
    }
    const movedTo = pendingDisplayPlacements.get(laneId);
    pendingDisplayPlacements.delete(laneId);
    const stored = ownership.setDisplay(movedTo ? { ...display, ...movedTo } : display, laneName);
    emit({ type: "display-created", display: stored });
    captureOutcome("started");
    ensureSweepTimer();
    return await buildStatus({ laneId });
  };

  /** Runs `run` after every start and stop already queued for the lane. */
  const runLifecycle = <T>(laneId: string, kind: "start" | "stop", run: () => Promise<T>): Promise<T> => {
    const previous = lifecycleTails.get(laneId)?.done;
    const done = (previous ? previous.then(run, run) : run());
    const entry = { kind, done };
    lifecycleTails.set(laneId, entry);
    const clear = () => {
      if (lifecycleTails.get(laneId) === entry) lifecycleTails.delete(laneId);
    };
    done.then(clear, clear);
    return done;
  };

  handoffLifecycle = createMacDesktopHandoff({
    logger: deps.logger,
    now,
    handoffPath,
    isDisposed: () => disposed,
    ...(deps.resolveLaneWorktreePath ? { resolveLaneWorktreePath: deps.resolveLaneWorktreePath } : {}),
    hasDisplay: (laneId) => ownership.hasDisplay(laneId),
    startLane: (laneId, size) => runLifecycle(
      laneId,
      "start",
      () => startInternal({ laneId }, size),
    ),
    adopt: (app) => windowLifecycle.adopt(app),
  });
  handoffLifecycle.schedule(2_000);

  const destroyDisplay = async (
    laneId: string,
    reason: "stopped" | "idle" | "lane_removed" | "driver_lost",
  ): Promise<{
    destroyed: boolean;
    releasedWindows: number;
    quitApps: string[];
    appsLeftOpen: MacDesktopAppLeftOpen[];
  }> => {
    const had = ownership.hasDisplay(laneId);
    destroyingLanes.add(laneId);
    try {
      if (reason === "stopped" || reason === "idle") await recording.saveBeforeClose(laneId);
      streaming.forgetLane(laneId);
      recording.forgetLane(laneId);
      observations.forgetLane(laneId);
      leases.releaseLane(laneId);
      let releasedWindows = ownership.windowCount(laneId);
      // The helper quits the app instances this lane launched before the
      // display goes; an app that stays (it asked to save) moved to the main
      // screen, and is named so the person knows to look for it.
      let quitApps: string[] = [];
      let appsLeftOpen: MacDesktopAppLeftOpen[] = [];
      const seat = seatSupported ? activeProvider() : null;
      if (seat) {
        try {
          const reply = await seat.destroy({ laneId });
          releasedWindows = asNumber(reply.releasedWindows, releasedWindows);
          quitApps = asStringList(reply.quitApps);
          appsLeftOpen = asAppsLeftOpen(reply.appsLeftOpen);
          if (quitApps.length || appsLeftOpen.length) {
            deps.logger.info("mac_desktop.lane_apps_quit", {
              laneId,
              reason,
              quit: quitApps,
              leftOpen: appsLeftOpen.map((app) => app.appName),
            });
          }
        } catch (error) {
          deps.logger.warn("mac_desktop.destroy_display_failed", {
            laneId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      ownership.removeDisplay(laneId);
      linuxLaunchEnvs.delete(laneId);
      if (had) {
        emit({
          type: "display-destroyed",
          laneId,
          reason,
          ...(appsLeftOpen.length ? { appsLeftOpen } : {}),
        });
      }
      return { destroyed: had, releasedWindows, quitApps, appsLeftOpen };
    } finally {
      destroyingLanes.delete(laneId);
    }
  };

  // -------------------------------------------------------------------------
  // Idle release and the sleep stand-in
  // -------------------------------------------------------------------------

  /** True when the lane's display has sat unwatched and unused past the idle window. */
  const isIdle = (laneId: string, atMs: number): boolean => {
    const display = ownership.getDisplay(laneId);
    // A DAEX Cloud Mac's screen is the computer's own, and its provider's
    // viewers are not counted here. The computer stops by its own idle rule.
    if (!display || isCloudMacSeat) return false;
    // A screen a chat on another machine opened (its work copy's lane), or a
    // scout's own screen (owned by its id), has no person here to close what
    // it left open, so open windows only lengthen its idle window. Stopping it
    // quits only the apps that owner opened.
    const workCopy = isRemoteWorkLaneId(laneId) || isBotId(laneId);
    if (display.windowCount > 0 && !workCopy) return false;
    if (streamServer.clientCount(laneId) > 0) return false;
    if (recordings.get(laneId)?.running) return false;
    const idleMs = workCopy && display.windowCount > 0 ? REMOTE_WORK_DISPLAY_IDLE_MS : MAC_DESKTOP_IDLE_RELEASE_MS;
    const lastActivityMs = Date.parse(display.lastActivityAt);
    return !(Number.isFinite(lastActivityMs) && atMs - lastActivityMs < idleMs);
  };

  const sweep = (): void => {
    const atMs = now();
    const elapsed = atMs - lastSweepAtMs;
    lastSweepAtMs = atMs;
    if (elapsed > IDLE_SWEEP_INTERVAL_MS * SLEEP_JUMP_FACTOR) {
      const dropped = leases.releaseAll();
      for (const lease of dropped) {
        emit({ type: "lease-changed", laneId: lease.laneId, lease: null });
        // The helper has its own TTL, so this is not what makes the lease safe
        // — it is what puts the captured cursor back where a lease-less display
        // belongs. Fire-and-forget: the sweep is a timer, not a request.
        void pushLease(lease.laneId, null);
      }
      if (dropped.length) {
        deps.logger.info("mac_desktop.leases_dropped_after_clock_jump", { elapsed, dropped: dropped.length });
      }
    }
    for (const expired of leases.sweep()) {
      emit({ type: "lease-changed", laneId: expired.laneId, lease: null });
      void pushLease(expired.laneId, null);
    }
    for (const display of ownership.listDisplays()) {
      if (!isIdle(display.laneId, atMs)) continue;
      // Queued like a stop, and re-checked once its turn comes: a start that
      // ran first touched the display, and it stays.
      void runLifecycle(display.laneId, "stop", async () => {
        if (!isIdle(display.laneId, now())) return;
        await destroyDisplay(display.laneId, "idle");
      }).catch((error) => {
        deps.logger.warn("mac_desktop.idle_release_failed", {
          laneId: display.laneId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  };

  function ensureSweepTimer(): void {
    if (sweepTimer || disposed) return;
    lastSweepAtMs = now();
    sweepTimer = setInterval(sweep, IDLE_SWEEP_INTERVAL_MS);
    sweepTimer.unref?.();
  }

  // -------------------------------------------------------------------------
  // The API
  // -------------------------------------------------------------------------

  const api: MacDesktopServiceApi = {
    async getStatus(args: MacDesktopGetStatusArgs = {}): Promise<MacDesktopStatus> {
      // The one method that answers on every platform. It must never spawn,
      // probe, or throw: a Windows desktop reads this to learn the tab is not
      // available here, and a read that throws cannot say so.
      if (!seatSupported) return await buildStatus(args);
      // A long Windows op serializes the helper; do not queue a bring-up or a
      // health ping behind it. Answer from the state we already have.
      if (windowsLongOperationInFlight > 0) return await buildStatus(args);
      if (!driverLifecycle.hasDriver()) {
        // Bring the helper up on the first read so the health card is real
        // rather than a permanent "starting". A failure to start is health,
        // not an exception.
        await driverLifecycle.ensureDriver().catch((error) => {
          const message = error instanceof Error ? error.message : String(error);
          deps.logger.warn("mac_desktop.status_driver_start_failed", { error: message });
          // With the reason (its code, its message, the helper's exit and last
          // stderr lines, scrubbed): the report used to carry none.
          if (isLinuxSeat) {
            const cause = linuxScreenFailureCause(error);
            reportLinuxScreenProblem("helper_start_failed", cause, linuxScreenFailureDetail(cause));
          }
        });
      } else if (driverLifecycle.isDriverRunning()) {
        await driverLifecycle.refreshDriverHealth();
      }
      return await buildStatus(args);
    },

    async recheckPermissions(args: MacDesktopRecheckPermissionsArgs = {}): Promise<MacDesktopPermissions> {
      return await driverLifecycle.recheckPermissions(args);
    },

    async requestPermission(args: MacDesktopRequestPermissionArgs): Promise<MacDesktopPermissions> {
      return await driverLifecycle.requestPermission(args);
    },

    /**
     * The one setup verb every host answers (`ade screen setup`).
     *
     * The host's seat decides which wizard step it is, and that fact is on the
     * adapter already — deciding it here, rather than from a full `getStatus`
     * in the RPC table, keeps a status read (and its driver round trip) out of
     * setup.
     */
    async setupDesktop(args: DesktopSetupArgs): Promise<DesktopSetupResult> {
      if (isLinuxSeat) return await api.setupLinuxDesktop({ allowPrompt: args.allowPrompt });
      return await api.setupWindowsDesktop(args);
    },

    /**
     * Windows only: the wizard's first step.
     *
     * Trusted CTO clients may approve from any device. The action is CTO-only,
     * so session-bound agents cannot self-authorize a prompt. UAC and password
     * entry still happen in native dialogs on the Windows host.
     */
    async setupWindowsDesktop(args: WindowsDesktopSetupArgs): Promise<WindowsDesktopSetupResult> {
      assertSupported();
      if (!isWindowsSeat) {
        throw new MacDesktopError(
          "MAC_DESKTOP_UNSUPPORTED_PLATFORM",
          "Windows Desktop setup is only available on a Windows runtime host.",
        );
      }
      const allowPrompt = args.allowPrompt === true;
      const provider = await driverLifecycle.ensureProvider();
      if (!provider.setupWindows) {
        throw new MacDesktopError(
          "MAC_DESKTOP_DRIVER_UNAVAILABLE",
          "This Windows Desktop driver build does not answer setup.",
        );
      }
      const setupWindows = provider.setupWindows.bind(provider);
      const kind: WindowsDesktopOperationKind = args.forgetPassword === true
        ? "forget_password"
        : args.savePassword === true ? "save_password" : "setup";
      windowsLongOperationInFlight += 1;
      try {
        const result = await windowsOps.run(kind, null, async () => {
          const reply = await setupWindows({ allowPrompt, savePassword: args.savePassword === true, forgetPassword: args.forgetPassword === true });
          lastWindowsDesktopStatus = reply.status;
          return reply;
        });
        await driverLifecycle.refreshDriverHealth();
        return { ...result, status: windowsOps.withOperation(result.status) ?? result.status };
      } finally {
        windowsLongOperationInFlight -= 1;
      }
    },

    /**
     * Linux only: installs the system packages a lane screen needs. CTO-only
     * (it changes the machine), and never prompts: with no root and no
     * passwordless sudo it answers with the command for the user to run.
     * `allowPrompt` false only reports what would be installed.
     */
    async setupLinuxDesktop(args: { allowPrompt: boolean }): Promise<LinuxDesktopSetupResult> {
      assertSupported();
      if (!isLinuxSeat) {
        throw new MacDesktopError(
          "MAC_DESKTOP_UNSUPPORTED_PLATFORM",
          "Linux Desktop setup is only available on a Linux runtime host.",
        );
      }
      await driverLifecycle.ensureDriver();
      // "Unknown" is not "nothing missing": a health read that raced the
      // helper's start leaves no facts, and answering "installed" there told a
      // bare VPS it was ready when Xvfb, openbox, D-Bus and ffmpeg were absent.
      let facts = driverLifecycle.linuxHostReport();
      if (!facts) {
        await driverLifecycle.refreshDriverHealth();
        facts = driverLifecycle.linuxHostReport();
      }
      if (!facts) {
        // Two different faults, two different next steps: a helper that never
        // answered needs a retry, and a helper that answered without Linux
        // facts (an older build) needs a restart or an update. The second
        // otherwise reads as the first and `ade screen status` shows nothing.
        return {
          installed: false,
          alreadyInstalled: false,
          command: null,
          needsUser: false,
          message: driverLifecycle.linuxHostFactsUnreported()
            ? `The Linux screen helper answered but reports no Linux facts, so ${BRAND.NAME} cannot tell what this machine is missing. Restart the helper, or update ${BRAND.NAME} on that machine, then run: ${BRAND.CLI} screen status --text`
            : `Could not read what this machine is missing: the Linux screen helper did not answer. Try again, or run: ${BRAND.CLI} screen status --text`,
        };
      }
      const missing = facts.missing;
      const encoderProblem = missing.includes(LINUX_DESKTOP_ENCODER_REQUIREMENT);
      if (!missing.length) {
        return {
          installed: true,
          alreadyInstalled: true,
          command: null,
          needsUser: false,
          message: "Everything a Linux lane screen needs is installed.",
        };
      }
      if (!args.allowPrompt) {
        const installable = missing.filter((name) => name !== LINUX_DESKTOP_ENCODER_REQUIREMENT);
        if (!installable.length) {
          // Only the encoder is missing. No package install adds it, so there
          // is no command to offer and no install to run.
          return {
            installed: false,
            alreadyInstalled: false,
            command: null,
            needsUser: true,
            message: LINUX_DESKTOP_ENCODER_MESSAGE,
          };
        }
        const command = linuxDesktopInstallCommand(installable);
        return {
          installed: false,
          alreadyInstalled: false,
          command,
          needsUser: false,
          message: `Missing: ${installable.join(", ")}. Run ade screen setup --allow-prompt to install, or on this machine: ${command}${encoderProblem ? ` ${LINUX_DESKTOP_ENCODER_MESSAGE}` : ""}`,
        };
      }
      const result = await installLinuxDesktopPackages(missing);
      // The helper re-checks what is on the machine on every ping.
      await driverLifecycle.refreshDriverHealth();
      reportLinuxSetupOutcome(missing, result, driverLifecycle.linuxHostReport()?.missing ?? null);
      return result;
    },

    /**
     * Windows only: the user approved taking the private screen from whichever
     * lane holds it. Signs the old holder out (a clean slate) and starts a
     * fresh private seat for this lane.
     *
     * The CTO-only action accepts approval from a trusted client on any device;
     * session-bound agents cannot take another lane's screen.
     */
    async takeoverWindowsDesktop(args: WindowsDesktopTakeoverArgs): Promise<MacDesktopStatus> {
      assertSupported();
      if (!isWindowsSeat) {
        throw new MacDesktopError(
          "MAC_DESKTOP_UNSUPPORTED_PLATFORM",
          "Windows Desktop takeover is only available on a Windows runtime host.",
        );
      }
      const laneId = args.laneId.trim();
      if (!laneId) throw new MacDesktopError("MAC_DESKTOP_NO_DISPLAY", "takeover needs a laneId.");
      const windows = await readWindowsDesktopStatus();
      const holder = windows?.heldByLaneId ?? null;
      if (holder && holder !== laneId) {
        // Clean slate: the old holder's display is destroyed before the new one
        // is created, so nothing of the previous lane carries over.
        await runLifecycle(holder, "stop", () => destroyDisplay(holder, "stopped"));
        if (lastWindowsDesktopStatus?.heldByLaneId === holder) {
          lastWindowsDesktopStatus = {
            ...lastWindowsDesktopStatus,
            heldByLaneId: null, heldByLaneName: null, childSessionId: null,
            state: lastWindowsDesktopStatus.locked ? "locked" : "ready",
            privateAvailable: !lastWindowsDesktopStatus.locked,
            privateUnavailableReason: lastWindowsDesktopStatus.locked ? "locked" : null,
          };
        }
      }
      return await api.start({ laneId, seatMode: "private", chatSessionId: args.chatSessionId ?? null });
    },

    async start(args: MacDesktopStartArgs): Promise<MacDesktopStatus> {
      assertSupported();
      const laneId = args.laneId.trim();
      // Two chats in one lane can ask at the same moment. Serialised per lane
      // so the second caller receives the first caller's display instead of
      // creating a second one on top of it.
      // A stop queued in between is not joined over: the start after it
      // makes a new display once the stop is done.
      const tail = lifecycleTails.get(laneId);
      if (tail?.kind === "start") return await (tail.done as Promise<MacDesktopStatus>);
      return await runLifecycle(laneId, "start", () => startInternal(args));
    },

    async stop(args: MacDesktopStopArgs): Promise<MacDesktopStopResult> {
      assertSupported();
      const laneId = args.laneId.trim();
      handoffLifecycle?.cancelLane(laneId);
      const result = await runLifecycle(laneId, "stop", () => destroyDisplay(laneId, "stopped"));
      return {
        stopped: result.destroyed,
        releasedWindows: result.releasedWindows,
        quitApps: result.quitApps,
        appsLeftOpen: result.appsLeftOpen,
      };
    },

    async getDisplay(args: { laneId: string }): Promise<MacDesktopDisplay | null> {
      assertSupported();
      return ownership.getDisplay(args.laneId.trim());
    },

    async listWindows(args: { laneId?: string | null } = {}): Promise<MacDesktopWindow[]> {
      assertSupported();
      await driverLifecycle.ensureDriver();
      return await windowLifecycle.listInternal(args.laneId ?? null);
    },

    async open(args: MacDesktopOpenArgs): Promise<MacDesktopOpenResult> {
      assertSupported();
      // A launch on the shared seat takes the user's foreground.
      await input.claimSharedSeatForeground(args.laneId.trim(), args);
      return await windowLifecycle.open(args);
    },

    async claimWindow(args: MacDesktopClaimArgs): Promise<MacDesktopWindow> {
      assertSupported();
      return await windowLifecycle.claimWindow(args);
    },

    async releaseWindow(args: MacDesktopReleaseArgs): Promise<{ released: number }> {
      assertSupported();
      return await windowLifecycle.releaseWindow(args);
    },

    async quitApp(args: MacDesktopQuitAppArgs): Promise<MacDesktopQuitAppResult> {
      assertSupported();
      return await windowLifecycle.quitApp(args);
    },

    async focusWindow(args: MacDesktopWindowActionArgs): Promise<MacDesktopWindowActionResult> {
      windowsOps.assertWindowVerbsSupported("focus");
      return await windowLifecycle.windowAction(args, "focus");
    },

    async minimizeWindow(args: MacDesktopWindowActionArgs): Promise<MacDesktopWindowActionResult> {
      windowsOps.assertWindowVerbsSupported("minimize");
      return await windowLifecycle.windowAction(args, "minimize");
    },

    async closeWindow(args: MacDesktopWindowActionArgs): Promise<MacDesktopWindowActionResult> {
      windowsOps.assertWindowVerbsSupported("close");
      // Focus and minimize never activate on the shared seat (the driver
      // raises without activating); a close can put the app's save prompt in
      // front of the user, so it takes the shared seat's lease like input.
      await input.claimSharedSeatForeground(args.laneId.trim(), args);
      return await windowLifecycle.windowAction(args, "close");
    },

    /**
     * Windows: the agent's way to the shared seat. The user's answer on a card
     * in the calling chat is the consent; the agent cannot supply it.
     */
    async requestSharedDesktop(args: WindowsDesktopRequestSharedArgs): Promise<MacDesktopStatus> {
      assertSupported();
      if (!isWindowsSeat) {
        throw new MacDesktopError(
          "MAC_DESKTOP_UNSUPPORTED_PLATFORM",
          `The shared seat is a Windows Desktop feature. On a Mac, the lane screen is always private: run \`${BRAND.CLI} screen start\`.`,
        );
      }
      const laneId = args.laneId.trim();
      if (!laneId) throw new MacDesktopError("MAC_DESKTOP_NO_DISPLAY", "requestSharedDesktop needs a laneId.");
      return await leaseFlow.requestSharedSeat({
        laneId,
        chatSessionId: args.chatSessionId,
        reason: args.reason,
        startShared: (chatSessionId) => api.start({
          laneId,
          seatMode: "shared",
          sharedDesktopConsent: true,
          ...(chatSessionId ? { chatSessionId } : {}),
        }),
      });
    },

    async observe(args: MacDesktopObserveArgs): Promise<MacDesktopObservation> {
      assertSupported();
      return await input.observe(args);
    },

    async click(args: MacDesktopClickArgs): Promise<MacDesktopInputResult> {
      assertSupported();
      return await input.click(args);
    },

    async type(args: MacDesktopTypeArgs): Promise<MacDesktopInputResult> {
      assertSupported();
      return await input.type(args);
    },

    async press(args: MacDesktopPressArgs): Promise<MacDesktopInputResult> {
      assertSupported();
      return await input.press(args);
    },

    async scroll(args: MacDesktopScrollArgs): Promise<MacDesktopInputResult> {
      assertSupported();
      return await input.scroll(args);
    },

    async drag(args: MacDesktopDragArgs): Promise<MacDesktopInputResult> {
      assertSupported();
      return await input.drag(args);
    },

    async releaseInput(args: MacDesktopReleaseInputArgs): Promise<MacDesktopInputResult> {
      assertSupported();
      return await input.releaseInput(args);
    },

    async move(args: MacDesktopMoveArgs): Promise<MacDesktopInputResult> {
      assertSupported();
      return await input.move(args);
    },

    async wait(args: MacDesktopWaitArgs): Promise<MacDesktopWaitResult> {
      assertSupported();
      return await input.wait(args);
    },

    async screenshot(args: MacDesktopScreenshotArgs): Promise<MacDesktopScreenshotResult> {
      assertSupported();
      const shot = await input.screenshot(args);
      // Same rule as a recording: a caption files the picture as proof, and a
      // capture without one stays a scratch file. The pane's Save screenshot
      // sends one; the CLI's `screenshot` never does.
      const caption = args.caption?.trim();
      if (!caption) return shot;
      const filed = await observations.ingestProof({
        laneId: shot.laneId,
        chatSessionId: args.chatSessionId ?? null,
        toolName: "desktop screenshot",
        title: caption,
        caption,
        filePath: shot.filePath,
        kind: "screenshot",
        metadata: { width: shot.width, height: shot.height },
        // The driver wrote this frame just now. A still screen gives the same
        // bytes twice, and that is a real capture, not a copied proof.
        provenance: { source: "ade-capture" },
      }).catch((error: unknown) => {
        deps.logger.warn("mac_desktop.screenshot_proof_failed", {
          laneId: shot.laneId,
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      });
      return {
        ...shot,
        proofArtifactId: filed?.artifacts[0]?.id ?? null,
        bytes: await readCaptureBytes(shot.filePath),
      };
    },

    async startRecording(args: MacDesktopRecordStartArgs): Promise<MacDesktopRecordingStatus> {
      assertSupported();
      return await recording.startRecording(args);
    },

    async stopRecording(args: { laneId: string; chatSessionId?: string | null; proof?: boolean | null }): Promise<MacDesktopRecordingStatus> {
      assertSupported();
      return await recording.stopRecording(args);
    },

    async startStream(args: MacDesktopStartStreamArgs): Promise<MacDesktopStreamStatus> {
      assertSupported();
      return await streaming.startStream(args);
    },

    async stopStream(args: MacDesktopStopStreamArgs): Promise<MacDesktopStreamStatus> {
      assertSupported();
      const laneId = args.laneId.trim();
      // A desktop viewer leaving drops only itself; a phone or another chat
      // still watching keeps the capture. See `releaseViewer`.
      if (args.localViewer) return await streaming.releaseViewer(laneId, args.chatSessionId);
      return await streaming.stopStream(laneId, "stopped");
    },

    async getStreamStatus(args: { laneId: string }): Promise<MacDesktopStreamStatus> {
      assertSupported();
      // Redacted by construction: this read is on the agent action allowlist.
      return streaming.buildStreamStatus(args.laneId.trim(), { redacted: true });
    },

    async requestInputLease(args: MacDesktopLeaseRequestArgs): Promise<MacDesktopLeaseRequestResult> {
      assertSupported();
      return await leaseFlow.requestInputLease(args);
    },

    agentLeaseHolders(): string[] {
      return leases.list().filter((lease) => lease.holder === "agent").map((lease) => lease.holderId);
    },

    async takeControl(args: MacDesktopTakeoverArgs): Promise<MacDesktopLeaseState> {
      assertSupported();
      const laneId = args.laneId.trim();
      requireDisplay(laneId);
      // No takeover without both grants. Without Screen Recording the person
      // drives a picture that is not there; without Accessibility their clicks
      // go nowhere. Either way the only thing they can do from inside the lane
      // is wander into System Settings on a screen they cannot see, which is a
      // grant macOS refuses from synthetic input anyway — and a password sheet
      // there takes the keyboard, Escape included. The grant belongs on the
      // real screen, so refuse here, on the host, for every client.
      assertPermission("screenRecording");
      assertPermission("accessibility");
      const decision = leases.takeControl({
        laneId,
        controllerId: args.controllerId,
        controllerLabel: args.controllerLabel ?? null,
        ownPointer: args.ownPointer === true,
      });
      if (!decision.ok) throw new MacDesktopError(decision.code, decision.message);
      await pushLease(laneId, decision.lease);
      // A person who just took the pointer is watching; give them full rate.
      streamServer.noteActivity(laneId);
      ownership.touchDisplay(laneId);
      emit({ type: "lease-changed", laneId, lease: decision.lease });
      return decision.lease;
    },

    async returnControl(args: { laneId: string; controllerId: string }): Promise<MacDesktopLeaseState | null> {
      assertSupported();
      const laneId = args.laneId.trim();
      const result = leases.returnControl({ laneId, controllerId: args.controllerId });
      if (result.released) {
        await pushLease(laneId, null);
        emit({ type: "lease-changed", laneId, lease: null });
      }
      return result.lease;
    },

    async renewLease(args: { laneId: string; holderId: string }): Promise<MacDesktopLeaseState | null> {
      assertSupported();
      const laneId = args.laneId.trim();
      const lease = leases.renew({ laneId, holderId: args.holderId });
      if (lease) await pushLease(laneId, lease);
      else emit({ type: "lease-changed", laneId, lease: null });
      return lease;
    },

    async present(args: MacDesktopPresentArgs): Promise<{ moved: number }> {
      assertSupported();
      return await windowLifecycle.present(args);
    },

    /** Runs on every platform: a closing chat must drop its lease anywhere. */
    async releaseIfOwnedBy(chatSessionId: string | null | undefined): Promise<{ released: boolean }> {
      const trimmed = chatSessionId?.trim();
      if (!trimmed) return { released: false };
      leaseFlow.forgetChat(trimmed);
      const dropped = leases.releaseHolder(trimmed);
      for (const lease of dropped) {
        emit({ type: "lease-changed", laneId: lease.laneId, lease: null });
        await pushLease(lease.laneId, null).catch(() => {
          // The driver refusing to hear about a cleared lease must not stop the
          // chat from closing; the helper's own TTL covers it.
        });
      }
      await streaming.stopOwnedBy(trimmed);
      return { released: dropped.length > 0 };
    },

    /** Runs on every platform: the lane teardown step calls it unconditionally. */
    async destroyForLane(laneId: string): Promise<{ destroyed: boolean }> {
      const trimmed = laneId?.trim();
      if (!trimmed) return { destroyed: false };
      handoffLifecycle?.cancelLane(trimmed);
      if (!seatSupported) return { destroyed: false };
      const result = await runLifecycle(trimmed, "stop", () => destroyDisplay(trimmed, "lane_removed")).catch((error: unknown) => {
        deps.logger.debug("mac_desktop.destroy_for_lane_failed", {
          laneId: trimmed,
          error: error instanceof Error ? error.message : String(error),
        });
        return { destroyed: false, releasedWindows: 0, quitApps: [], appsLeftOpen: [] };
      });
      return { destroyed: result.destroyed };
    },

    /**
     * Subscribes to the same events `onEvent` publishes.
     *
     * The Work tools mirror holds this plus `getStatus` and nothing else, so a
     * read-only surface cannot start a display or move a pointer.
     */
    subscribe(listener: (payload: MacDesktopEventPayload) => void): () => void {
      // Counted only when the listener is actually new: the same listener added
      // twice would otherwise leave the watcher count permanently inflated,
      // because the second unsubscribe finds nothing to delete.
      if (!listeners.has(listener)) {
        listeners.add(listener);
        driverLifecycle.addPermissionWatcher();
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        if (!listeners.delete(listener)) return;
        driverLifecycle.removePermissionWatcher();
      };
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      handoffLifecycle?.dispose();
      if (sweepTimer) {
        clearInterval(sweepTimer);
        sweepTimer = null;
      }
      streaming.dispose();
      driverLifecycle.dispose();
      ownership.clear();
      linuxLaunchEnvs.clear();
      lifecycleTails.clear();
      recording.clear();
      offRemoteWorkLanes();
    },
  };

  // A chat's work copy holding this screen (a display or the input lease) is
  // in use, so the idle and low-disk cleanups keep it; a copy that goes
  // (`ade shell clean --machine`, the sweep, its chat gone) takes its screen,
  // its lease and its apps with it.
  const offRemoteWorkDeviceCheck = registerRemoteWorkDeviceCheck(deps.projectRoot, (laneId) =>
    isRemoteWorkLaneId(laneId) && seatSupported && (ownership.hasDisplay(laneId) || leases.get(laneId) != null));
  const offRemoteWorkReleased = onRemoteWorkCopyReleased(deps.projectRoot, (laneId) => {
    if (disposed) return;
    void api.destroyForLane(laneId);
  });
  function offRemoteWorkLanes(): void {
    offRemoteWorkDeviceCheck();
    offRemoteWorkReleased();
  }

  return Object.assign(api, {
    /**
     * Stops the owner's screen now when nothing on it is in use: no window
     * open, nobody watching, no recording, no input lease. A scout's turn
     * ending calls it; a screen with a window still open (a page left for the
     * person) stays, under the idle window. Queued like any stop and checked
     * again when its turn comes, so a start that ran first keeps the screen.
     */
    async releaseIfUnused(laneId: string): Promise<{ released: boolean }> {
      const trimmed = laneId?.trim();
      // A DAEX Cloud Mac's screen stays: see `isIdle`.
      if (!trimmed || !seatSupported || disposed || isCloudMacSeat) return { released: false };
      const unused = (): boolean => {
        const display = ownership.getDisplay(trimmed);
        return Boolean(display)
          && display!.windowCount === 0
          && streamServer.clientCount(trimmed) === 0
          && !recordings.get(trimmed)?.running
          && leases.get(trimmed) == null;
      };
      if (!unused()) return { released: false };
      const result = await runLifecycle(trimmed, "stop", async () => {
        if (!unused()) return { destroyed: false };
        return await destroyDisplay(trimmed, "idle");
      }).catch((error: unknown) => {
        deps.logger.debug("mac_desktop.release_if_unused_failed", {
          laneId: trimmed,
          error: error instanceof Error ? error.message : String(error),
        });
        return { destroyed: false };
      });
      return { released: result.destroyed };
    },

    /**
     * Stops the screen helper while nothing uses it: no lane screen, no input
     * lease, no screen start or stop queued, no long Windows operation, and no
     * request waiting for the helper. The brain calls this once no window and no other
     * machine is connected (`brainIdleMemory.ts`). Every call that needs the
     * helper starts it again, `getStatus` included, so a phone or a remote
     * caller that comes back gets a new one on its first read.
     */
    releaseIdleDriver(): boolean {
      if (disposed || !seatSupported) return false;
      if (ownership.laneIds().length > 0 || lifecycleTails.size > 0 || windowsLongOperationInFlight > 0) return false;
      // A lease still held would be pushed to the helper when it ends.
      if (leases.list().length > 0) return false;
      return driverLifecycle.releaseIdleDriver();
    },
    /** The sync half of `getDisplay`, for the prompt gate and the lane marker. */
    hasDisplaySync(laneId: string | null | undefined): boolean {
      const trimmed = laneId?.trim();
      if (!trimmed || !seatSupported) return false;
      return ownership.hasDisplay(trimmed);
    },
    supportsLaneDisplaySync(): boolean {
      if (!seatSupported) return false;
      const now = Date.now();
      if (laneDisplaySupportCache && (laneDisplaySupportCache.supported || now - laneDisplaySupportCache.checkedAt < 60_000)) {
        return laneDisplaySupportCache.supported;
      }
      const driverPath = seatAdapter.resolveExecutablePath();
      let supported = false;
      try {
        supported = Boolean(driverPath) && fs.statSync(driverPath as string).isFile();
        // The +x bit is a macOS/Linux concept; on Windows a real file is enough.
        if (supported && !isWindowsSeat) {
          fs.accessSync(driverPath as string, fs.constants.X_OK);
        }
      } catch {
        supported = false;
      }
      laneDisplaySupportCache = { supported, checkedAt: now };
      return supported;
    },
    /**
     * The host platform of this seat, so the one-line prompt directive knows
     * whether to name the Mac or the Windows screen. Not on the shared contract:
     * it is only the prompt's sync decision, like `supportsLaneDisplaySync`.
     */
    seatHostPlatform(): NodeJS.Platform {
      return seatPlatform;
    },
    /** A delivered sync record keeps the lane's encoder at full rate. */
    noteStreamActivity(laneId: string): void {
      const trimmed = laneId?.trim();
      if (!trimmed || !seatSupported) return;
      streamServer.noteActivity(trimmed);
    },
    async startStreamForSubscription(args: {
      laneId: string;
      subscriptionId: string;
    }): Promise<MacDesktopStreamStatus> {
      assertSupported();
      return await streaming.startStreamForSubscription({
        laneId: args.laneId.trim(),
        subscriptionId: args.subscriptionId.trim(),
      });
    },
    async releaseStreamSubscription(subscriptionId: string): Promise<void> {
      await streaming.releaseStreamSubscription(subscriptionId.trim());
    },
    async laneScreenLaunchEnv(args: { laneId: string; start: boolean }): Promise<LinuxLaneLaunchEnv | null> {
      const laneId = args.laneId?.trim();
      if (!laneId || !isLinuxSeat || !seatSupported) return null;
      if (!args.start && !ownership.hasDisplay(laneId)) return null;
      // Through `start` even for a running screen: it queues behind a stop in
      // flight, and it drops a screen the helper no longer has, then makes it.
      await api.start({ laneId });
      const launchEnv = ownership.hasDisplay(laneId) ? linuxLaunchEnvs.get(laneId) ?? null : null;
      if (!launchEnv) {
        // A helper built before `linux.env`: the machine's install, not a fault.
        throw markExpected(
          new Error(`This machine's Linux Desktop helper is older than ${BRAND.NAME} and cannot say how to open an app on the lane screen. Update ${BRAND.NAME} on this machine.`),
          "environment",
        );
      }
      return launchEnv;
    },
    noteLaneScreenUse(laneId: string): void {
      const trimmed = laneId?.trim();
      if (trimmed) ownership.touchDisplay(trimmed);
    },
    /**
     * The lane whose display holds this process's windows, or null. App
     * Control refuses to attach to it from any other lane: the app is on that
     * lane's screen. Off macOS nothing is ever parked, so this answers null.
     */
    laneForProcess(pid: number): string | null {
      return ownership.laneForProcess(pid);
    },

    /** The KV key the resolution preset is stored under. */
    resolutionSettingKey: MAC_DESKTOP_RESOLUTION_SETTING_KEY,
    setResolution(preset: MacDesktopResolutionPreset): void {
      deps.writeSetting?.(MAC_DESKTOP_RESOLUTION_SETTING_KEY, preset);
    },
    getResolution(): MacDesktopResolutionPreset {
      return readResolution(null);
    },
  });
}

export type MacDesktopService = ReturnType<typeof createMacDesktopService>;
