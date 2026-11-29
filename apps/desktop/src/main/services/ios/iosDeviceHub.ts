import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeLaunchArguments } from "./iosLaunchArgs";
import type {
  IosScreenSnapshot,
  IosSimulatorAppState,
  IosSimulatorAppLifecycleArgs,
  IosSimulatorRelaunchArgs,
  IosSimulatorAssertVisibleArgs,
  IosSimulatorCloseDeviceArgs,
  IosSimulatorCloseDeviceResult,
  IosSimulatorDevice,
  IosSimulatorDeviceArgs,
  IosSimulatorDeviceSession,
  IosSimulatorDeviceSettings,
  IosScreenElement,
  IosSimulatorElementActionResult,
  IosSimulatorElementMatch,
  IosSimulatorTypedCheck,
  IosSimulatorEventLogArgs,
  IosSimulatorEventLogPage,
  IosSimulatorEventPayload,
  IosSimulatorFillElementArgs,
  IosSimulatorFindElementArgs,
  IosSimulatorOpenDeviceArgs,
  IosSimulatorOpenUrlArgs,
  IosSimulatorProofBundle,
  IosSimulatorProofBundleArgs,
  IosSimulatorPushArgs,
  IosSimulatorScreenshot,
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
} from "../../../shared/types/iosSimulator";
import {
  IOS_SIMULATOR_ACTION_NOT_COMPARED_REASON,
  IOS_SIMULATOR_OUT_PATH_OUTSIDE_ROOT_CODE,
  IOS_SIMULATOR_OWNED_BY_OTHER_SESSION_CODE,
} from "../../../shared/types/iosSimulator";
import { notCheckedEffect } from "../../../shared/agentObservation";
import { isPathInside } from "../shared/pathCompare";
import { isPathEscapeError, resolvePathWithinRoot } from "../shared/utils";
import { createIosDeviceTools, type IosDeviceToolsRunCommand } from "./iosDeviceTools";
import { buildLogPredicate, createIosEventLog, type IosEventLogProcess } from "./iosEventLog";
import {
  buildElementRef,
  describeElement,
  describeMatchChoice,
  describeQuery,
  elementTapPoint,
  isInferredElement,
  isUnplacedElement,
  matchElements,
} from "./iosSemanticActions";
import { BRAND } from "../../../shared/brand";
import { resolveLaneAdeDir } from "../../../shared/adeDirNames";

/**
 * The device half of the iOS simulator surface.
 *
 * The service next door owns an APP session: a bundle id, a build root and a
 * lane. That is the right unit for "build this lane and run it", and the wrong
 * unit for everything else a human does with a simulator — open one, look at
 * what already runs there, switch it to dark mode, deny it the camera, read its
 * log. This hub owns that half, so the two never have to pretend to be one
 * thing.
 *
 * It holds no subprocess helpers of its own. Every process concern arrives
 * through `deps`, which is what lets the host service keep one companion, one
 * control queue, and one lane-safe build root.
 */

export class IosDeviceOwnedByOtherSessionError extends Error {
  readonly code = IOS_SIMULATOR_OWNED_BY_OTHER_SESSION_CODE;

  constructor(readonly ownerChatSessionId: string | null) {
    super(ownerChatSessionId
      ? `This simulator is open in another chat (${ownerChatSessionId}). Take it over to use it here.`
      : "This simulator is open in another chat. Take it over to use it here.");
    this.name = "IosDeviceOwnedByOtherSessionError";
  }
}

const DEFAULT_WAIT_TIMEOUT_MS = 5_000;
const MAX_WAIT_TIMEOUT_MS = 60_000;
const WAIT_POLL_INTERVAL_MS = 350;
const PROOF_LOG_ROW_DEFAULT = 50;
/** Time the app gets to show typed text before `fill-element` reads the field back. */
const FILL_READBACK_SETTLE_MS = 150;
/** One more read after this when the first did not see the text: a slow app, not a lost focus. */
const FILL_READBACK_RETRY_MS = 350;

function pause(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function normaliseTyped(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/** A password field: its text is never shown or read back. */
export function isSecureField(element: IosScreenElement): boolean {
  return [element.role, element.elementType, element.metadata?.role_description]
    .some((value) => typeof value === "string" && /secure/i.test(value));
}

function overlapRatio(a: IosScreenElement["frame"], b: IosScreenElement["frame"]): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  const smaller = Math.min(a.width * a.height, b.width * b.height);
  return smaller > 0 ? (width * height) / smaller : 0;
}

/** The element of a point read that is the field `target` was, or null. */
function sameElement(target: IosScreenElement, read: IosScreenElement[]): IosScreenElement | null {
  const identifier = target.identifier?.trim();
  if (identifier) {
    const byIdentifier = read.find((element) => element.identifier?.trim() === identifier);
    if (byIdentifier) return byIdentifier;
  }
  const role = (target.role ?? target.elementType ?? "").toLowerCase();
  const label = target.label?.trim().toLowerCase();
  return read.find((element) => {
    const sameRole = (element.role ?? element.elementType ?? "").toLowerCase() === role;
    if (!sameRole) return false;
    if (label && element.label?.trim().toLowerCase() === label) return true;
    return overlapRatio(element.frame, target.frame) >= 0.5;
  }) ?? null;
}

/*
 * The `effect` every element action answers with. None of them compare: a
 * tap that did compare would need a second accessibility snapshot after it,
 * which costs more than the tap. So a sent action says what to run instead,
 * and the others say why there was nothing to compare.
 */
const APPLE_ACTION_EFFECT = notCheckedEffect(IOS_SIMULATOR_ACTION_NOT_COMPARED_REASON);
const NOTHING_SENT_EFFECT = notCheckedEffect("nothing was sent");
const READ_ONLY_EFFECT = notCheckedEffect("this command reads the screen; it does not act");

export type IosDeviceHubDeps = {
  run: IosDeviceToolsRunCommand;
  /** Spawns `log stream` on a device. Injected so tests never fork a process. */
  spawnLogStream: (deviceUdid: string, predicate: string | null) => IosEventLogProcess;
  /** Opens Simulator.app in the background. */
  openSimulatorApp: () => void;
  resolveDevice: (deviceUdid?: string | null) => Promise<IosSimulatorDevice>;
  resolveControlDeviceUdid: (deviceUdid?: string | null) => Promise<string>;
  getScreenSnapshot: (args: { deviceUdid?: string | null; projectRoot?: string | null; laneId?: string | null }) => Promise<IosScreenSnapshot>;
  screenshot: (args: { deviceUdid?: string | null; projectRoot?: string | null; laneId?: string | null; outPath?: string | null }) => Promise<IosSimulatorScreenshot>;
  /** `noRecord` is the semantic action's own (`tap-element --no-record`): its input starts no recording. */
  tap: (args: { deviceUdid?: string | null; x: number; y: number; noRecord?: boolean | null }) => Promise<unknown>;
  /** A press held at one point (`tap-element --hold-ms`). */
  longPress: (args: { deviceUdid?: string | null; x: number; y: number; durationMs: number; noRecord?: boolean | null }) => Promise<unknown>;
  /** `secure`: the field is known (a password field or not), so the recording knows whether to show the text. */
  typeText: (args: { deviceUdid?: string | null; text: string; noRecord?: boolean | null; secure?: boolean }) => Promise<unknown>;
  /**
   * The element at one point and its children (device points), with no tree
   * walk: `fill-element` reads its field back with it. Null when nothing
   * answers there or the helper cannot read one point.
   */
  readElementAt: (deviceUdid: string, x: number, y: number) => Promise<IosScreenElement[] | null>;
  resolveBuildRoot: (args: { projectRoot?: string | null; laneId?: string | null }) => Promise<string>;
  /**
   * The chat holding the APP session, when there is one.
   *
   * The hub owns the device half and cannot see the app half, but a guard that
   * only knows about device sessions protects nothing in the common case: a
   * chat that ran `launch` holds an app session and usually no device session
   * at all.
   */
  getAppSessionOwner: () => string | null;
  /**
   * The device the APP session runs on, when there is one.
   *
   * The two sessions can name the same simulator and belong to different
   * chats, so releasing the device half has to know whether shutting the
   * simulator down would take another chat's app session with it.
   */
  getAppSessionDeviceUdid: () => string | null;
  emit: (payload: IosSimulatorEventPayload) => void;
  /**
   * Boot a device and wait for `bootstatus`. True only when this call booted
   * it. The service's one boot path (`simulatorPower.ts`), so a hub boot also
   * resets the helper session and drops the cached device list.
   */
  bootDevice: (device: IosSimulatorDevice) => Promise<boolean>;
  /**
   * Stop the device's recording, reset its helper session, and power it off.
   * True when it powered off, false when it was already off; throws on any
   * other `simctl` failure.
   */
  powerOffDevice: (deviceUdid: string) => Promise<boolean>;
  logger: {
    info: (event: string, data?: Record<string, unknown>) => void;
    debug: (event: string, data?: Record<string, unknown>) => void;
  };
  now?: () => Date;
  /** Filesystem seam for the proof bundle. Defaults to `node:fs`. */
  fileSystem?: {
    mkdir: (dir: string) => Promise<void>;
    writeFile: (filePath: string, contents: string) => Promise<void>;
  };
};

export function createIosDeviceHub(deps: IosDeviceHubDeps) {
  const now = deps.now ?? (() => new Date());
  const nowIso = () => now().toISOString();

  const tools = createIosDeviceTools({
    run: deps.run,
    writeTempFile: async (contents, extension) => {
      const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ade-ios-push-"));
      const filePath = path.join(dir, `payload${extension}`);
      await fs.promises.writeFile(filePath, contents, "utf8");
      return filePath;
    },
    removeFile: async (filePath) => {
      await fs.promises.rm(path.dirname(filePath), { recursive: true, force: true });
    },
    now,
  });

  const eventLog = createIosEventLog({
    spawnLogStream: deps.spawnLogStream,
    now,
    logger: deps.logger,
  });

  const fileSystem = deps.fileSystem ?? {
    mkdir: async (dir: string) => {
      await fs.promises.mkdir(dir, { recursive: true });
    },
    writeFile: async (filePath: string, contents: string) => {
      await fs.promises.writeFile(filePath, contents, "utf8");
    },
  };

  let deviceSession: IosSimulatorDeviceSession | null = null;
  /**
   * The chat that started the running event log.
   *
   * Owning "a stake in the simulator" is not enough to own the log. The device
   * session and the app session can belong to DIFFERENT chats, and there is
   * one log process per host, so a guard that accepted either owner let each
   * of them stop the other's log. The chat that started it keeps it.
   */
  let eventLogOwner: string | null = null;
  /**
   * Serializes the device-session transitions.
   *
   * `openDevice` checks ownership, then awaits a resolve and a boot before it
   * assigns the session. Two overlapping calls both pass the check while the
   * session is null, both boot a simulator, and the second assignment drops
   * the first one with no release, which leaves a booted simulator that no
   * `closeDevice` can reach. The queue makes the check, the boot, the release
   * and the assignment one step.
   */
  let deviceSessionQueue: Promise<unknown> = Promise.resolve();
  const serializeDeviceSession = <T,>(step: () => Promise<T>): Promise<T> => {
    const next = deviceSessionQueue.then(step, step);
    // The queue must survive a rejected step, so the chain keeps only the
    // settled signal and the caller keeps the error.
    deviceSessionQueue = next.then(() => undefined, () => undefined);
    return next;
  };
  /** `simctl location` is write-only, so ADE keeps its own record per device. */
  const lastLocationByDevice = new Map<string, { latitude: number; longitude: number }>();
  const statusBarOverridden = new Set<string>();

  const assertDeviceOwner = (chatSessionId: string | null | undefined, force: boolean | null | undefined) => {
    if (force === true) return;
    const owner = deviceSession?.chatSessionId ?? null;
    if (!owner) return;
    if ((chatSessionId ?? null) === owner) return;
    throw new IosDeviceOwnedByOtherSessionError(owner);
  };

  /**
   * Refuses a caller that did not start the running event log.
   *
   * Runs after `assertSimulatorOwner`, which answers "may this chat touch the
   * simulator at all". This one answers the narrower question the shared log
   * process actually poses: two chats can each hold a stake — one opened the
   * device, the other launched the app — and only one of them started the log.
   * A log nobody started is free to take.
   */
  const assertEventLogOwner = (
    chatSessionId: string | null | undefined,
    force: boolean | null | undefined,
  ) => {
    if (force === true) return;
    if (!eventLog.isRunning() || eventLogOwner === null) return;
    if ((chatSessionId ?? null) === eventLogOwner) return;
    throw new IosDeviceOwnedByOtherSessionError(eventLogOwner);
  };

  /**
   * Refuses a caller that owns neither half of the simulator.
   *
   * Used only by the operations a chat cannot undo. Either claim counts: the
   * chat that opened the device and the chat that launched the app both have a
   * stake in the app staying installed.
   */
  const assertSimulatorOwner = (chatSessionId: string | null | undefined, force: boolean | null | undefined) => {
    if (force === true) return;
    const caller = chatSessionId ?? null;
    const owners = [deviceSession?.chatSessionId ?? null, deps.getAppSessionOwner()]
      .filter((owner): owner is string => Boolean(owner));
    if (owners.length === 0) return;
    if (caller && owners.includes(caller)) return;
    // The app-session owner is the chat whose data this deletes, so it is named
    // first when both halves are claimed.
    const appOwner = deps.getAppSessionOwner();
    throw new IosDeviceOwnedByOtherSessionError(appOwner ?? owners[0] ?? null);
  };

  /**
   * Adds an `ade` row to the log and returns the value the caller produced.
   *
   * The log is what makes a device hub reviewable: a human reading it must see
   * that the dark-mode switch happened between two app log lines, not have to
   * infer it.
   */
  const recordAction = (message: string, command: string | null, deviceUdid: string | null = null) => {
    eventLog.record({ message, command, level: "action", deviceUdid });
  };

  /**
   * The installed app's executable name (`CFBundleExecutable`), the process
   * its log rows carry. Null when the app is not installed on that device,
   * or the name could not go in a predicate.
   */
  const appExecutableName = async (deviceUdid: string, bundleId: string): Promise<string | null> => {
    try {
      const { stdout } = await deps.run("xcrun", ["simctl", "get_app_container", deviceUdid, bundleId, "app"], { timeoutMs: 15_000 });
      const appPath = stdout.trim();
      if (!appPath) return null;
      const plist = await deps.run("/usr/bin/plutil", ["-extract", "CFBundleExecutable", "raw", "-o", "-", path.join(appPath, "Info.plist")], { timeoutMs: 10_000 });
      const name = plist.stdout.trim();
      if (!name) return null;
      buildLogPredicate({ process: name });
      return name;
    } catch {
      return null;
    }
  };

  const readSettings = async (deviceUdid?: string | null): Promise<IosSimulatorDeviceSettings> => {
    const udid = await deps.resolveControlDeviceUdid(deviceUdid);
    const settings = await tools.readSettings(udid);
    return {
      ...settings,
      location: lastLocationByDevice.get(udid) ?? null,
      statusBarOverridden: statusBarOverridden.has(udid),
    };
  };

  const announceSettings = async (deviceUdid: string) => {
    const settings = await readSettings(deviceUdid).catch(() => null);
    if (settings) deps.emit({ type: "device-settings-changed", settings });
  };

  const findMatch = async (
    args: IosSimulatorFindElementArgs,
    options: { labelPrefix?: boolean } = {},
  ): Promise<{ match: IosSimulatorElementMatch | null; reason: string | null; choice: string | null; snapshot: IosScreenSnapshot }> => {
    const snapshot = await deps.getScreenSnapshot({
      deviceUdid: args.deviceUdid ?? null,
      projectRoot: args.projectRoot ?? null,
      laneId: args.laneId ?? null,
    });
    const outcome = matchElements(snapshot.elements, args.query, options);
    if (!outcome.selected) return { match: null, reason: outcome.reason, choice: null, snapshot };
    return {
      match: {
        ref: buildElementRef(outcome.selected),
        element: outcome.selected,
        matchCount: outcome.matches.length,
        ...(outcome.note ? { note: outcome.note } : {}),
      },
      reason: null,
      choice: describeMatchChoice(outcome, args.query),
      snapshot,
    };
  };

  /**
   * Refuses an action on an element ADE inferred from source rather than read
   * from the screen (a SwiftUI tab placed at an equal slice of its bar): its
   * frame is a guess, and a tap there reported `ok` while nothing changed.
   * The answer names the point, so a caller who knows better can tap it.
   */
  const inferredRefusal = (
    match: IosSimulatorElementMatch,
    action: "tap" | "fill",
  ): IosSimulatorElementActionResult | null => {
    if (isUnplacedElement(match.element)) {
      return {
        ok: false,
        action,
        match,
        matchCount: match.matchCount,
        message: `${describeElement(match.element)} is in an iPadOS window that could not be placed on the screen, so its frame `
          + "is relative to that window and a tap there would land elsewhere. Nothing was sent. Run the command again "
          + "(a window still opening is placed on the next read), or `ade apple window --fill`.",
        waitedMs: null,
        effect: NOTHING_SENT_EFFECT,
      };
    }
    if (!isInferredElement(match.element)) return null;
    const point = elementTapPoint(match.element);
    const where = match.element.sourceFile
      ? ` from ${match.element.sourceFile}${match.element.sourceLine ? `:${match.element.sourceLine}` : ""}`
      : "";
    return {
      ok: false,
      action,
      match,
      matchCount: match.matchCount,
      message: `${JSON.stringify(match.element.label ?? "That element")} is not in the accessibility tree: ${BRAND.NAME} inferred it${where} `
        + "as a slice of the Tab Bar, so its place is a guess. Nothing was sent."
        + (point ? ` If the tab is drawn there, run: ade apple tap ${point.x} ${point.y}` : ""),
      waitedMs: null,
      effect: NOTHING_SENT_EFFECT,
    };
  };

  /**
   * Reads the filled field back once (one point read at its centre, not a
   * snapshot) and says whether the text is in it. A field that is gone from
   * its place, a secure field and an older helper are "unknown", never a
   * claim either way.
   */
  const checkTyped = async (
    target: IosScreenElement,
    text: string,
    deviceUdid: string,
  ): Promise<{ typed: IosSimulatorTypedCheck; detail: string }> => {
    const wanted = normaliseTyped(text);
    if (!wanted) return { typed: "unknown", detail: "Nothing printable was typed, so there is nothing to look for." };
    if (isSecureField(target)) return { typed: "unknown", detail: "A secure field hides its text, so it cannot be read back." };
    const point = elementTapPoint(target);
    if (!point) return { typed: "unknown", detail: "The field has no frame to read back." };
    const before = target.value ? normaliseTyped(target.value) : "";
    let last: { element: IosScreenElement | null; values: string[]; hit: IosScreenElement | null } | null = null;
    for (const waitMs of [FILL_READBACK_SETTLE_MS, FILL_READBACK_RETRY_MS]) {
      await pause(waitMs);
      const read = await deps.readElementAt(deviceUdid, point.x, point.y).catch(() => null);
      if (!read) return { typed: "unknown", detail: "The field could not be read back (nothing answered at its place, or this helper cannot read one point)." };
      const element = sameElement(target, read);
      const values = element
        ? read
          .filter((candidate) => candidate === element || overlapRatio(candidate.frame, element.frame) >= 0.9)
          .map((candidate) => candidate.value ?? "")
          .filter(Boolean)
        : [];
      last = { element, values, hit: read[0] ?? null };
      if (!element) continue;
      const holds = values.some((value) => normaliseTyped(value).includes(wanted));
      if (holds && !(before.includes(wanted) && normaliseTyped(element.value ?? "") === before)) {
        return { typed: "verified", detail: `The field reads ${JSON.stringify(element.value ?? values[0] ?? "")}.` };
      }
    }
    if (!last?.element) {
      return {
        typed: "unknown",
        detail: `The field is no longer at its place${last?.hit ? ` (${describeElement(last.hit)} is there now)` : ""}; the screen may have moved.`,
      };
    }
    const reads = last.element.value ?? last.values[0] ?? "";
    if (before.includes(wanted)) {
      return { typed: "unknown", detail: `The field already held that text before typing and still reads ${JSON.stringify(reads)}.` };
    }
    return {
      typed: "not-seen",
      detail: `The field reads ${JSON.stringify(reads)} after typing, without the text. It may never have taken focus, `
        + "or the app replaced the text. Check with a screenshot before you go on.",
    };
  };

  /**
   * True when a chat other than `chatSessionId` runs an app on this device.
   *
   * Shutting such a device down hands that chat a dead simulator and a session
   * that still says it is running, so every release path asks this before it
   * shuts anything down.
   */
  const appSessionHeldByAnotherChat = (
    deviceUdid: string,
    chatSessionId: string | null,
  ): boolean => {
    const appOwner = deps.getAppSessionOwner();
    return appOwner !== null
      && appOwner !== chatSessionId
      && deps.getAppSessionDeviceUdid() === deviceUdid;
  };

  /**
   * Lets go of a tracked session: shuts the simulator down when asked, stops a
   * log stream that was following it, and announces the release.
   *
   * Shared by `closeDevice`, by `openDevice` taking over a different device,
   * and by `releaseDeviceIfOwnedBy`, so every release lets go of the same
   * things.
   */
  const releaseTrackedDevice = async (
    previous: IosSimulatorDeviceSession,
    shouldShutdown: boolean,
    /**
     * The chat doing the releasing, and whether it is overriding.
     *
     * `releasedBy` is required, not defaulted: the plausible default is the
     * session's own owner, which is the chat being released rather than the
     * one releasing it, and that reading makes the guard below weaker instead
     * of stronger. A new release path has to say who is releasing.
     */
    by: { releasedBy: string | null; force: boolean },
  ): Promise<boolean> => {
    let shutdown = false;
    // Asked here rather than at each call site: `openDevice`, `closeDevice`
    // and `releaseDeviceIfOwnedBy` all shut devices down, and a guard on one
    // of them protects nothing on the other two.
    //
    // `force` passes through because this is the hub's only power-off. An
    // absolute guard would leave a simulator no hub command could shut down,
    // and `close-device --force` already tells the user it closes one anyway.
    if (
      shouldShutdown
      && !by.force
      && appSessionHeldByAnotherChat(previous.deviceUdid, by.releasedBy)
    ) {
      deps.logger.info("ios_simulator.device_shutdown_skipped_app_session", {
        deviceUdid: previous.deviceUdid,
      });
      shouldShutdown = false;
    }
    if (shouldShutdown) {
      shutdown = await deps.powerOffDevice(previous.deviceUdid).catch((error: unknown) => {
        deps.logger.debug("ios_simulator.device_shutdown_failed", {
          deviceUdid: previous.deviceUdid,
          error: error instanceof Error ? error.message : String(error),
        });
        return false;
      });
    }
    if (eventLog.activeDeviceUdid() === previous.deviceUdid) {
      eventLog.stop();
      eventLogOwner = null;
    }
    deps.emit({ type: "device-session-released", previousDeviceSession: previous });
    return shutdown;
  };

  return {
    /* ----------------------------------------------------------------- *
     * Device sessions
     * ----------------------------------------------------------------- */

    getDeviceSession(): IosSimulatorDeviceSession | null {
      return deviceSession;
    },

    /**
     * Boots a simulator and claims it, with no build and no app.
     *
     * A device that was already booted is adopted rather than re-booted, and
     * `bootedByAde` records the difference, so closing the session never shuts
     * down a simulator the user started for something else.
     */
    openDevice(args: IosSimulatorOpenDeviceArgs = {}): Promise<IosSimulatorDeviceSession> {
      return serializeDeviceSession(async () => {
        assertDeviceOwner(args.chatSessionId, args.force);
        const device = await deps.resolveDevice(args.deviceUdid ?? null);
        const bootedNow = await deps.bootDevice(device);
        // Opt-in only: once Simulator.app runs, every booted simulator (every
        // lane's) gets a window. The device is ADE's to show by default.
        if (args.openWindow === true) deps.openSimulatorApp();
        const previous = deviceSession;
        const isSameDevice = previous?.deviceUdid === device.udid;
        // Re-opening the same device keeps the original answer to "did ADE boot
        // this?". The device is booted by the second call, so reading the state
        // alone would record `false` and leave `closeDevice` with no reason to
        // shut down a simulator ADE started.
        const bootedByAde = (isSameDevice && previous?.bootedByAde === true) || bootedNow;
        if (previous && !isSameDevice) {
          // Opening another device ends the session on this one, so it is
          // released here rather than left untracked. ADE shuts it down when ADE
          // booted it, which is what `closeDevice` would have done; a simulator
          // the user started stays running.
          await releaseTrackedDevice(previous, previous.bootedByAde, {
            releasedBy: args.chatSessionId ?? null,
            // Opening another device is not a request to shut this one down,
            // so `force` here would only mean "take a device another chat is
            // using and kill its app too". It never does.
            force: false,
          });
        }
        deviceSession = {
          deviceUdid: device.udid,
          deviceName: device.name,
          chatSessionId: args.chatSessionId ?? null,
          laneId: args.laneId ?? null,
          openedAt: nowIso(),
          bootedByAde,
        };
        deps.logger.info("ios_simulator.device_session_started", {
          deviceUdid: device.udid,
          bootedByAde,
      });
      recordAction(
        `Opened ${device.name}.`,
        `ade ios-sim open-device --device ${device.udid}`,
        device.udid,
      );
      deps.emit({ type: "device-session-started", deviceSession });
      return deviceSession;
      });
    },

    /**
     * Releases the tracked device session.
     *
     * A named device that is not the tracked one is answered with a no-op
     * rather than an error. The CLI forwards `--device`, so closing the session
     * on the device the caller actually named is the only safe reading of
     * `close-device --device <udid>`, and "close a device that is not open" is
     * not a failure worth throwing over.
     */
    closeDevice(args: IosSimulatorCloseDeviceArgs = {}): Promise<IosSimulatorCloseDeviceResult> {
      return serializeDeviceSession(async () => {
        if (!deviceSession) {
          return { released: false, shutdown: false, previousDeviceSession: null };
        }
        const requested = args.deviceUdid?.trim() || null;
        if (requested && requested !== deviceSession.deviceUdid) {
          return { released: false, shutdown: false, previousDeviceSession: null };
        }
        if (args.ignoreOwnership !== true) {
          assertDeviceOwner(args.chatSessionId, args.force);
        }
        const previous = deviceSession;
        deviceSession = null;
        const shutdown = await releaseTrackedDevice(
          previous,
          args.shutdownDevice ?? previous.bootedByAde,
          {
            releasedBy: args.chatSessionId ?? null,
            // `force` only, not `ignoreOwnership`. They are different claims:
            // `--force` says "take this from another chat", while
            // `--ignore-ownership` says only "step around the device-session
            // guard in my own name" — the lane-scoped drawer's intent. Letting
            // the softer one through here would shut down a simulator another
            // chat is running an app on, which is what it never asked for.
            force: args.force === true,
          },
        );
        return { released: true, shutdown, previousDeviceSession: previous };
      });
    },

    /**
     * Drops the device session a chat owns when that chat goes away.
     *
     * The owner check runs inside the queue, not before it. Read outside, a
     * chat that ended could release a session another chat opened in the gap
     * between the check and the release.
     *
     * `keepRunning` lets go of the session only: a device ADE booted stays
     * on (a turn that ended, not a chat that went away).
     */
    releaseDeviceIfOwnedBy(chatSessionId: string, options: { keepRunning?: boolean } = {}): Promise<IosSimulatorCloseDeviceResult> {
      return serializeDeviceSession(async () => {
        const previous = deviceSession;
        if (!previous || previous.chatSessionId !== chatSessionId) {
          return { released: false, shutdown: false, previousDeviceSession: null };
        }
        deviceSession = null;
        // Cleanup after a chat that went away. Nobody asked for this, so it
        // never overrides another chat's app session.
        const shutdown = await releaseTrackedDevice(previous, previous.bootedByAde && options.keepRunning !== true, {
          releasedBy: chatSessionId,
          force: false,
        });
        return { released: true, shutdown, previousDeviceSession: previous };
      });
    },

    /* ----------------------------------------------------------------- *
     * Device tools
     * ----------------------------------------------------------------- */

    getDeviceSettings: async (args: IosSimulatorDeviceArgs = {}) => readSettings(args.deviceUdid),

    async setAppearance(args: IosSimulatorSetAppearanceArgs): Promise<IosSimulatorDeviceSettings> {
      const udid = await deps.resolveControlDeviceUdid(args.deviceUdid);
      await tools.setAppearance(udid, args.appearance);
      recordAction(
        `Set appearance to ${args.appearance}.`,
        `ade ios-sim appearance ${args.appearance} --device ${udid}`,
        udid,
      );
      void announceSettings(udid);
      return readSettings(udid);
    },

    async setContentSize(args: IosSimulatorSetContentSizeArgs): Promise<IosSimulatorDeviceSettings> {
      const udid = await deps.resolveControlDeviceUdid(args.deviceUdid);
      await tools.setContentSize(udid, args.contentSize);
      recordAction(
        `Set text size to ${args.contentSize}.`,
        `ade ios-sim content-size ${args.contentSize} --device ${udid}`,
        udid,
      );
      void announceSettings(udid);
      return readSettings(udid);
    },

    async setAccessibilityOption(args: IosSimulatorSetAccessibilityArgs): Promise<IosSimulatorDeviceSettings> {
      const udid = await deps.resolveControlDeviceUdid(args.deviceUdid);
      await tools.setAccessibilityOption(udid, args.option, args.enabled);
      recordAction(
        `${args.enabled ? "Enabled" : "Disabled"} ${args.option}.`,
        `ade ios-sim accessibility ${args.option} ${args.enabled ? "on" : "off"} --device ${udid}`,
        udid,
      );
      void announceSettings(udid);
      return readSettings(udid);
    },

    async setLocation(args: IosSimulatorSetLocationArgs): Promise<IosSimulatorDeviceSettings> {
      const udid = await deps.resolveControlDeviceUdid(args.deviceUdid);
      await tools.setLocation(udid, { latitude: args.latitude, longitude: args.longitude });
      lastLocationByDevice.set(udid, { latitude: args.latitude, longitude: args.longitude });
      recordAction(
        `Set location to ${args.latitude}, ${args.longitude}.`,
        `ade ios-sim location ${args.latitude} ${args.longitude} --device ${udid}`,
        udid,
      );
      void announceSettings(udid);
      return readSettings(udid);
    },

    async clearLocation(args: IosSimulatorDeviceArgs = {}): Promise<IosSimulatorDeviceSettings> {
      const udid = await deps.resolveControlDeviceUdid(args.deviceUdid);
      await tools.clearLocation(udid);
      lastLocationByDevice.delete(udid);
      recordAction("Cleared the simulated location.", `ade ios-sim location --clear --device ${udid}`, udid);
      void announceSettings(udid);
      return readSettings(udid);
    },

    async setPermission(args: IosSimulatorSetPermissionArgs): Promise<{ ok: true }> {
      const udid = await deps.resolveControlDeviceUdid(args.deviceUdid);
      await tools.setPermission({
        deviceUdid: udid,
        bundleId: args.bundleId ?? null,
        service: args.service,
        action: args.action,
      });
      // A `reset` takes the whole service back to its default and carries no
      // bundle id, so both the row and the command leave it out. Printing it
      // regardless gave a log row reading "for undefined" and a command nobody
      // could run.
      const bundleId = args.bundleId?.trim() || null;
      recordAction(
        bundleId
          ? `${args.action} ${args.service} for ${bundleId}.`
          : `${args.action} ${args.service}.`,
        `ade ios-sim permission ${args.action} ${args.service}`
          + (bundleId ? ` --bundle-id ${bundleId}` : "")
          + ` --device ${udid}`,
        udid,
      );
      return { ok: true };
    },

    async sendPushNotification(args: IosSimulatorPushArgs): Promise<{ ok: true }> {
      const udid = await deps.resolveControlDeviceUdid(args.deviceUdid);
      await tools.sendPush({ ...args, deviceUdid: udid });
      recordAction(
        `Sent a push notification to ${args.bundleId}.`,
        `ade ios-sim push --bundle-id ${args.bundleId} --device ${udid}`,
        udid,
      );
      return { ok: true };
    },

    async openUrl(args: IosSimulatorOpenUrlArgs): Promise<{ ok: true }> {
      const udid = await deps.resolveControlDeviceUdid(args.deviceUdid);
      await tools.openUrl(udid, args.url);
      recordAction(`Opened ${args.url}.`, `ade ios-sim open-url ${args.url} --device ${udid}`, udid);
      return { ok: true };
    },

    /**
     * Restarts the app that is already installed.
     *
     * Distinct from `launch`, which builds the lane worktree first. A human
     * asking to relaunch wants to see the same binary from its first screen,
     * and paying for a rebuild to get there is the wrong price.
     */
    async relaunchApp(args: IosSimulatorRelaunchArgs): Promise<IosSimulatorAppState> {
      const udid = await deps.resolveControlDeviceUdid(args.deviceUdid);
      // Validated before the terminate, because the catch below is deliberately
      // blind: an app that is not running must not fail a relaunch, and without
      // this an empty bundle id would be swallowed there and then handed to
      // `launch` anyway.
      if (!args.bundleId?.trim()) throw new Error("A relaunch needs a bundle id.");
      const launchArguments = normalizeLaunchArguments(args.arguments);
      await tools.terminateApp(udid, args.bundleId).catch(() => {
        // Terminating an app that is not running is not a failure; the launch
        // below is what the caller actually asked for.
      });
      await tools.launchApp(udid, args.bundleId, launchArguments);
      recordAction(
        `Relaunched ${args.bundleId}.`,
        // The arguments are not recorded: one can carry a token, and the
        // action log ends up in proof bundles.
        `ade ios-sim relaunch --bundle-id ${args.bundleId} --device ${udid}${launchArguments.length ? ` -- <${launchArguments.length} launch arguments>` : ""}`,
        udid,
      );
      return tools.getAppState(udid, args.bundleId);
    },

    async terminateApp(args: IosSimulatorAppLifecycleArgs): Promise<{ ok: true }> {
      const udid = await deps.resolveControlDeviceUdid(args.deviceUdid);
      await tools.terminateApp(udid, args.bundleId);
      recordAction(
        `Terminated ${args.bundleId}.`,
        `ade ios-sim terminate --bundle-id ${args.bundleId} --device ${udid}`,
        udid,
      );
      return { ok: true };
    },

    /**
     * Removes an app and its container.
     *
     * This is the only device tool that is guarded, and the only one a chat
     * cannot undo: an uninstall deletes the app's data, while every other tool
     * here sets a value the owner can see and set back. Input — `tap`, `type`,
     * `drag` — is deliberately unguarded for the same reason, because ADE's
     * lane-scoped surface drives whatever session its lane is running. Pass
     * `force` to take it anyway.
     */
    async uninstallApp(args: IosSimulatorUninstallAppArgs): Promise<{ ok: true }> {
      assertSimulatorOwner(args.chatSessionId, args.force);
      const udid = await deps.resolveControlDeviceUdid(args.deviceUdid);
      await tools.uninstallApp(udid, args.bundleId);
      recordAction(
        `Uninstalled ${args.bundleId}.`,
        `ade ios-sim uninstall --bundle-id ${args.bundleId} --device ${udid}`,
        udid,
      );
      return { ok: true };
    },

    async setStatusBar(args: IosSimulatorStatusBarArgs): Promise<{ ok: true }> {
      const udid = await deps.resolveControlDeviceUdid(args.deviceUdid);
      await tools.setStatusBar({ ...args, deviceUdid: udid });
      statusBarOverridden.add(udid);
      recordAction("Set a status bar override.", `ade ios-sim status-bar --device ${udid}`, udid);
      return { ok: true };
    },

    async clearStatusBar(args: IosSimulatorDeviceArgs = {}): Promise<{ ok: true }> {
      const udid = await deps.resolveControlDeviceUdid(args.deviceUdid);
      await tools.clearStatusBar(udid);
      statusBarOverridden.delete(udid);
      recordAction("Cleared the status bar override.", `ade ios-sim status-bar --clear --device ${udid}`, udid);
      return { ok: true };
    },

    async getAppState(args: IosSimulatorAppLifecycleArgs): Promise<IosSimulatorAppState> {
      const udid = await deps.resolveControlDeviceUdid(args.deviceUdid);
      return tools.getAppState(udid, args.bundleId);
    },

    /* ----------------------------------------------------------------- *
     * Event log
     * ----------------------------------------------------------------- */

    /**
     * Follows one app's `os_log` output on one device.
     *
     * Both halves of the guard matter. The bundle id is required because
     * `log stream` reads the whole device, so an unscoped run hands the caller
     * every other app's rows and the system's. The ownership check is here and
     * not only in the drawer because there is one log process per host: a
     * second chat that could start or stop it would take the first chat's log
     * away, and a control disabled in one renderer stops nothing.
     *
     * It checks BOTH halves, like `uninstallApp`. The common shape is a chat
     * that ran `launch`: it holds an app session and no device session at all,
     * so a guard that only knew about device sessions would wave through every
     * caller in exactly the case the log is most used.
     */
    async startEventLog(args: IosSimulatorStartEventLogArgs): Promise<IosSimulatorEventLogPage> {
      assertSimulatorOwner(args.chatSessionId, args.force);
      assertEventLogOwner(args.chatSessionId, args.force);
      const bundleId = (args.bundleId ?? "").trim();
      if (bundleId.length === 0) {
        throw new Error(
          "Refusing to start the event log without a bundle id: `log stream` reads the whole device, so an unscoped run returns every other app's rows and the system's.",
        );
      }
      const udid = await deps.resolveControlDeviceUdid(args.deviceUdid);
      const subsystem = args.subsystem?.trim() || null;
      // The app's own process by default, so NSLog and a Logger under any
      // subsystem arrive; a name that cannot go in a predicate is left out
      // rather than failing the start. A `--process` the caller typed is
      // checked strictly by the predicate builder.
      const processName = args.process?.trim() || await appExecutableName(udid, bundleId);
      eventLog.start({ deviceUdid: udid, bundleId, subsystem, process: processName });
      eventLogOwner = args.chatSessionId ?? null;
      return eventLog.read({ deviceUdid: udid });
    },

    stopEventLog(args: IosSimulatorStopEventLogArgs = {}): IosSimulatorEventLogPage {
      assertSimulatorOwner(args.chatSessionId, args.force);
      assertEventLogOwner(args.chatSessionId, args.force);
      eventLog.stop();
      eventLogOwner = null;
      return eventLog.read({});
    },

    /**
     * Reads new rows.
     *
     * A caller that names a device it is not reading gets an empty page rather
     * than another device's rows. The log follows one device at a time, and a
     * drawer that switched devices would otherwise keep appending the old
     * device's lines under the new device's header with no way to tell.
     */
    async getEventLog(args: IosSimulatorEventLogArgs = {}): Promise<IosSimulatorEventLogPage> {
      const requested = args.deviceUdid?.trim();
      const following = eventLog.activeDeviceUdid();
      // Check before reading, not after. `read` resets the dropped-row counter,
      // so answering a mismatched caller from a page it already consumed would
      // eat a gap the legitimate reader is owed — and a silently truncated log
      // reads as a quiet one.
      if (requested && following && following !== requested) {
        return {
          deviceUdid: following,
          running: eventLog.isRunning(),
          rows: [],
          cursor: args.sinceId ?? 0,
          dropped: 0,
          lastError: null,
        };
      }
      // A lane's log holds ADE's rows for every device it drove (its extras
      // too), so a read keeps the named device's, else the followed one's.
      return eventLog.read({ sinceId: args.sinceId ?? null, limit: args.limit ?? null, deviceUdid: requested || following });
    },

    recordAction,

    /* ----------------------------------------------------------------- *
     * Semantic actions
     * ----------------------------------------------------------------- */

    async findElement(args: IosSimulatorFindElementArgs): Promise<IosSimulatorElementActionResult> {
      const { match, reason, choice } = await findMatch(args, { labelPrefix: true });
      const inferred = match && isInferredElement(match.element)
        ? "Inferred from source, not read from the screen: its frame is a guess."
        : null;
      return {
        ok: Boolean(match),
        action: "assert",
        match,
        matchCount: match?.matchCount ?? 0,
        message: match ? [describeElement(match.element), inferred, match.note, choice].filter(Boolean).join(" ") : reason,
        waitedMs: null,
        effect: READ_ONLY_EFFECT,
      };
    },

    async tapElement(args: IosSimulatorTapElementArgs): Promise<IosSimulatorElementActionResult> {
      const holdMs = args.holdMs ?? null;
      if (holdMs !== null && (!Number.isFinite(holdMs) || holdMs <= 0)) {
        throw new Error("holdMs must be a positive number of milliseconds.");
      }
      const { match, reason, choice, snapshot } = await findMatch(args, { labelPrefix: true });
      if (!match) {
        return { ok: false, action: "tap", match: null, matchCount: 0, message: reason, waitedMs: null, effect: NOTHING_SENT_EFFECT };
      }
      const refused = inferredRefusal(match, "tap");
      if (refused) return refused;
      const point = elementTapPoint(match.element);
      if (!point) {
        return {
          ok: false,
          action: "tap",
          match,
          matchCount: match.matchCount,
          message: `${describeElement(match.element)} has no usable frame to tap.`,
          waitedMs: null,
          effect: NOTHING_SENT_EFFECT,
        };
      }
      if (holdMs !== null) {
        await deps.longPress({ deviceUdid: args.deviceUdid ?? null, x: point.x, y: point.y, durationMs: holdMs, noRecord: args.noRecord });
      } else {
        await deps.tap({ deviceUdid: args.deviceUdid ?? null, x: point.x, y: point.y, noRecord: args.noRecord });
      }
      recordAction(
        `${holdMs !== null ? `Long-pressed (${Math.round(holdMs)} ms)` : "Tapped"} ${describeElement(match.element)}.`,
        `ade ios-sim tap-element ${describeQuery(args.query)}${holdMs !== null ? ` --hold-ms ${Math.round(holdMs)}` : ""}`,
        snapshot.deviceUdid,
      );
      return {
        ok: true,
        action: "tap",
        match,
        matchCount: match.matchCount,
        message: [match.note, choice].filter(Boolean).join(" ") || null,
        waitedMs: null,
        effect: APPLE_ACTION_EFFECT,
      };
    },

    async fillElement(args: IosSimulatorFillElementArgs): Promise<IosSimulatorElementActionResult> {
      const { match, reason, choice, snapshot } = await findMatch(args, { labelPrefix: true });
      if (!match) {
        return { ok: false, action: "fill", match: null, matchCount: 0, message: reason, waitedMs: null, effect: NOTHING_SENT_EFFECT };
      }
      const refused = inferredRefusal(match, "fill");
      if (refused) return refused;
      if (args.focusFirst !== false) {
        const point = elementTapPoint(match.element);
        if (!point) {
          return {
            ok: false,
            action: "fill",
            match,
            matchCount: match.matchCount,
            message: `${describeElement(match.element)} has no usable frame to focus.`,
            waitedMs: null,
            effect: NOTHING_SENT_EFFECT,
          };
        }
        await deps.tap({ deviceUdid: args.deviceUdid ?? null, x: point.x, y: point.y, noRecord: args.noRecord });
      }
      await deps.typeText({ deviceUdid: args.deviceUdid ?? null, text: args.text, noRecord: args.noRecord, secure: isSecureField(match.element) });
      const check = await checkTyped(match.element, args.text, snapshot.deviceUdid);
      recordAction(
        `Typed into ${describeElement(match.element)} (${check.typed}).`,
        `ade ios-sim fill-element ${describeQuery(args.query)}`,
        snapshot.deviceUdid,
      );
      return {
        ok: true,
        action: "fill",
        match,
        matchCount: match.matchCount,
        message: [
          check.typed === "not-seen" ? `Warning: the text was not seen in the field. ${check.detail}` : null,
          match.note,
          choice,
        ].filter(Boolean).join(" ") || null,
        waitedMs: null,
        effect: APPLE_ACTION_EFFECT,
        typed: check.typed,
        typedDetail: check.detail,
      };
    },

    /**
     * Polls until the element appears or disappears.
     *
     * Every poll is a fresh snapshot, which is the point: an agent that sleeps a
     * fixed number of milliseconds is asserting a timing it cannot know.
     */
    async waitForElement(args: IosSimulatorWaitForElementArgs): Promise<IosSimulatorElementActionResult> {
      const wantGone = args.state === "gone";
      const timeoutMs = Math.min(
        MAX_WAIT_TIMEOUT_MS,
        Math.max(0, Math.round(Number(args.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS))),
      );
      const startedAtMs = now().getTime();
      let lastReason: string | null = null;
      for (;;) {
        const { match, reason } = await findMatch(args);
        lastReason = reason;
        const satisfied = wantGone ? !match : Boolean(match);
        const waitedMs = now().getTime() - startedAtMs;
        if (satisfied) {
          return {
            ok: true,
            action: "wait",
            match: wantGone ? null : match,
            matchCount: match?.matchCount ?? 0,
            message: wantGone ? null : match?.note ?? null,
            waitedMs,
            effect: READ_ONLY_EFFECT,
          };
        }
        if (waitedMs >= timeoutMs) {
          return {
            ok: false,
            action: "wait",
            match: wantGone ? match : null,
            matchCount: match?.matchCount ?? 0,
            message: wantGone
              ? `${describeQuery(args.query)} is still on screen after ${timeoutMs}ms.`
              : lastReason ?? `${describeQuery(args.query)} did not appear within ${timeoutMs}ms.`,
            waitedMs,
            effect: READ_ONLY_EFFECT,
          };
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, WAIT_POLL_INTERVAL_MS);
          timer.unref?.();
        });
      }
    },

    async assertVisible(args: IosSimulatorAssertVisibleArgs): Promise<IosSimulatorElementActionResult> {
      const { match, reason } = await findMatch(args);
      return {
        ok: Boolean(match),
        action: "assert",
        match,
        matchCount: match?.matchCount ?? 0,
        message: match ? match.note ?? null : reason,
        waitedMs: null,
        effect: READ_ONLY_EFFECT,
      };
    },

    /* ----------------------------------------------------------------- *
     * Proof
     * ----------------------------------------------------------------- */

    /**
     * Writes a screenshot plus everything a reviewer needs to believe it.
     *
     * A bare PNG does not say which machine, which simulator, which build root,
     * or what the agent had just done. Those are the first four questions a
     * reviewer asks, so the bundle answers them next to the image.
     */
    async captureProofBundle(args: IosSimulatorProofBundleArgs = {}): Promise<IosSimulatorProofBundle> {
      const buildRoot = await deps.resolveBuildRoot({
        projectRoot: args.projectRoot ?? null,
        laneId: args.laneId ?? null,
      });
      const stamp = nowIso().replace(/[:.]/g, "-");
      const requested = args.outDir?.trim();
      const dir = requested
        ? path.resolve(buildRoot, requested)
        : path.join(resolveLaneAdeDir(path.resolve(buildRoot)), "proof", `ios-sim-${stamp}`);
      // `outDir` reaches here from an agent's tool call and from `ade ios-sim
      // proof-bundle --out`, exactly as `screenshot --out` does, so it gets the
      // same containment rule: an absolute path or a `../..` tail would
      // otherwise let a capture write anywhere the ADE process can. Containment
      // is checked after resolution so both spellings fail the same way.
      // Two checks, because the lexical one cannot see a symlink: a link inside
      // the build root resolves outside it and the write lands wherever the
      // link points. `resolvePathWithinRoot` resolves both sides against the
      // real filesystem, which also keeps a lane worktree reached through a
      // symlink working — the normal case on macOS, where `/tmp` is a link.
      if (!isPathInside(dir, buildRoot)) {
        throw new Error(`${IOS_SIMULATOR_OUT_PATH_OUTSIDE_ROOT_CODE}: ${dir} is outside the build root ${buildRoot}.`);
      }
      // Only when the root is on disk. `resolvePathWithinRoot` reads the real
      // filesystem, and a root that does not exist cannot hold a symlink to
      // escape through — so refusing there would reject a caller for the
      // shape of its own build root rather than for where it writes.
      if (await fs.promises.stat(buildRoot).then(() => true).catch(() => false)) {
        try {
          resolvePathWithinRoot(buildRoot, dir, { allowMissing: true });
        } catch (error) {
          // Same rule as `screenshot --out`: only a containment failure is
          // reported as one. A dangling link or a permission error keeps its
          // own message, which is the one the caller can act on.
          if (!isPathEscapeError(error)) throw error;
          throw new Error(`${IOS_SIMULATOR_OUT_PATH_OUTSIDE_ROOT_CODE}: ${dir} is outside the build root ${buildRoot}.`);
        }
      }
      await fileSystem.mkdir(dir);

      const screenshotPath = path.join(dir, "screen.png");
      const shot = await deps.screenshot({
        deviceUdid: args.deviceUdid ?? null,
        projectRoot: args.projectRoot ?? null,
        laneId: args.laneId ?? null,
        outPath: screenshotPath,
      });

      let elementsPath: string | null = null;
      let snapshot: IosScreenSnapshot | null = null;
      if (args.includeElements !== false) {
        snapshot = await deps.getScreenSnapshot({
          deviceUdid: args.deviceUdid ?? null,
          projectRoot: args.projectRoot ?? null,
          laneId: args.laneId ?? null,
        }).catch(() => null);
        if (snapshot) {
          elementsPath = path.join(dir, "elements.json");
          await fileSystem.writeFile(elementsPath, JSON.stringify({
            screen: snapshot.screen,
            providers: snapshot.providers,
            elements: snapshot.elements.map((element) => ({
              ref: buildElementRef(element),
              ...element,
            })),
          }, null, 2));
        }
      }

      const limit = Math.max(0, Math.min(1000, Math.round(Number(args.logRowLimit ?? PROOF_LOG_ROW_DEFAULT))));
      let logPath: string | null = null;
      // The log follows one device, and a proof can name another. Rows from a
      // device the screenshot did not come from are not evidence for it, so a
      // mismatch drops the file and says so in the metadata rather than
      // pairing one device's screen with another's log. A log that follows no
      // device holds only ADE's own action rows, which belong to the proof
      // whichever device it captured.
      const logDeviceUdid = eventLog.activeDeviceUdid();
      const logFromAnotherDevice = logDeviceUdid !== null && logDeviceUdid !== shot.deviceUdid;
      if (limit > 0 && !logFromAnotherDevice) {
        // The drawer is the reader that shows the gap, so a proof capture takes
        // the rows without consuming the counter on its way past.
        const logRows = eventLog.snapshotRows(limit, shot.deviceUdid);
        if (logRows.length) {
          logPath = path.join(dir, "log.json");
          await fileSystem.writeFile(logPath, JSON.stringify(logRows, null, 2));
        }
      }

      const metadataPath = path.join(dir, "metadata.json");
      await fileSystem.writeFile(metadataPath, JSON.stringify({
        capturedAt: shot.capturedAt,
        caption: args.caption ?? null,
        deviceUdid: shot.deviceUdid,
        deviceName: deviceSession?.deviceName ?? null,
        logDeviceUdid,
        logOmittedReason: limit > 0 && logFromAnotherDevice
          ? `The event log follows ${logDeviceUdid}, not the device this proof captured.`
          : null,
        deviceSession,
        buildRoot,
        laneId: args.laneId ?? null,
        screen: snapshot?.screen ?? null,
        platform: process.platform,
        hostname: os.hostname(),
      }, null, 2));

      recordAction("Captured a proof bundle.", `ade ios-sim proof-bundle --out ${dir}`);
      return {
        dir,
        screenshotPath: shot.filePath,
        metadataPath,
        elementsPath,
        logPath,
        caption: args.caption ?? null,
        capturedAt: shot.capturedAt,
        // Carried so the service can file `screen.png` as the drawer row
        // without taking a second screenshot to learn the device and size.
        deviceUdid: shot.deviceUdid,
        width: shot.width,
        height: shot.height,
      };
    },

    dispose(): void {
      eventLog.dispose();
      deviceSession = null;
      lastLocationByDevice.clear();
      statusBarOverridden.clear();
    },
  };
}

export type IosDeviceHub = ReturnType<typeof createIosDeviceHub>;
