import { app, BrowserWindow, ipcMain, powerMonitor, screen } from "electron";
import fs from "node:fs";
import path from "node:path";
import { IPC } from "../../../shared/ipc";
import {
  defaultNotchSettings,
  mergeNotchSettings,
  NOTCH_COPY,
  readNotchDeskReport,
  type NotchDeskEvent,
  type NotchSettings,
  type NotchStatus,
  type NotchSupport,
} from "../../../shared/notch";
import type { QuickPromptOpenInMain } from "../../../shared/quickPrompt";
import type { OpenProjectBinding } from "../../../shared/types";
import type { AttentionDesktopAlert, AttentionPreferences } from "../../../shared/types/attention";
import { attentionQuietHoursActive, resolveAttentionScope } from "../../../shared/attention/attentionScope";
import { createTrustedIpcHandle, isTrustedAdeRendererSenderOrWarn } from "../ipc/trustedRendererSender";
import type { Logger } from "../logging/logger";
import { readGlobalStateForUpdate, writeGlobalState } from "../state/globalState";
import { notchAvatar } from "./notchAvatars";
import { createNotchHelper, resolveNotchHelperPath, type NotchCommand, type NotchHelper, type NotchInfo } from "./notchHelper";
import { createNotchPeeks, notchChatSubject, notchMergeSubject, type NotchSubject } from "./notchPeeks";

/** No key or pointer for this long: the person is away from the Mac. */
const IDLE_SECONDS = 300;
/** After a sleep or an unlock the windows catch up with what happened; it all belongs to one summary. */
const CATCH_UP_MS = 8_000;
/** A window change is a blur and then a focus; only a real leave starts the windows watching. */
const LEAVE_MS = 400;
const MEASURE_MS = 2_000;

/** The notch as the quick prompt uses it. */
export type QuickPromptNotch = {
  /** The notch to drop from; null with none, or with that setting off. */
  notch(): NotchInfo | null;
  send(command: NotchCommand): void;
  /** The quick prompt is on, so the notch may be needed for it. */
  setQuickPromptOn(on: boolean): void;
  /** The black shape behind the box went away. */
  onLost(listener: () => void): void;
};

/** What a desktop alert is about, when the notch may show the same thing. */
function alertSubject(alert: AttentionDesktopAlert): NotchSubject | null {
  const event = alert.item?.eventKind;
  if (event === "pr_merged") {
    const pr = alert.item?.destination;
    return pr?.kind === "pull_request" && pr.repoOwner && pr.repoName
      ? notchMergeSubject(`${pr.repoOwner}/${pr.repoName}`, pr.number)
      : null;
  }
  if (!alert.sessionId) return null;
  if (alert.kind === "needs_you" || alert.kind === "failed") return notchChatSubject(alert.sessionId, alert.kind);
  // A goal reached, or given up, ends the turn: the desk shows that chat as done.
  return alert.kind === "goal" || event === "agent_completed" ? notchChatSubject(alert.sessionId, "done") : null;
}

/**
 * The notch on this Mac: its settings, the helper that draws it, and what it
 * shows. The helper runs only while something may use it and the Mac has a
 * notched screen; a Mac without one starts it once to measure.
 */
export function registerNotch(args: {
  logger: Logger;
  globalStatePath: string;
  /** `notch` from the state file main read at launch. */
  savedSettings: unknown;
  /** The normal installed app: Alpha and source builds run beside it and would show every peek again. */
  mayBeOnByDefault: boolean;
  projectWindows: () => BrowserWindow[];
  /** What a window shows; its key is how an open finds the way back to it. */
  windowProject: (win: BrowserWindow) => { key: string | null; binding: OpenProjectBinding | null };
  /** A DAEX window other than the quick prompt has the keyboard. */
  daexInFront: () => boolean;
  openInWindow: (open: QuickPromptOpenInMain, projectOf: (key: string) => OpenProjectBinding | null) => void;
  /** The account's notification settings: null signed out, "loading" until a window has read them. */
  notificationPreferences: () => AttentionPreferences | "loading" | null;
  /** The ids a project's notification settings may be saved under, and this Mac's own. */
  notificationProjectIds: (project: OpenProjectBinding) => string[];
  notificationMachineKey: () => string | null;
  deviceId: () => string | null;
  /** The signed-in account; null signed out. */
  accountOwnerId: () => string | null;
  showBanner: (title: string, body: string, onClick: () => void) => void;
}) {
  const { logger } = args;
  const mac = process.platform === "darwin";
  // `1`, or the number of the display to draw it on.
  const simulated = Number(process.env.ADE_NOTCH_SIMULATE) || 0;
  const simulate = simulated > 0;
  const resources = { packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() };
  const helperPath = resolveNotchHelperPath(resources);
  const logosPath = app.isPackaged
    ? path.join(process.resourcesPath, "native", "notch-logos")
    : path.join(app.getAppPath(), "native", "ADENotchHelper", "Logos");
  /** The helper is built for macOS 14. */
  const newEnough = mac && Number.parseInt(process.getSystemVersion(), 10) >= 14;
  const available = newEnough && process.env.ADE_NOTCH !== "0" && fs.existsSync(helperPath);

  let settings: NotchSettings = mergeNotchSettings(defaultNotchSettings(args.mayBeOnByDefault || simulate), args.savedSettings);
  let helper: NotchHelper | null = null;
  /** Whether this Mac's screens have a notch now; null before the helper measured them. */
  let hasNotch: boolean | null = null;
  let measured: (() => void) | null = null;
  let quickPromptOn = false;
  let watching = false;
  let disposed = false;
  let leaveTimer: NodeJS.Timeout | null = null;
  let caughtUpAt = 0;
  const lostListeners = new Set<() => void>();
  const projects = new Map<string, OpenProjectBinding>();

  // ── The helper's life.
  const wanted = (): boolean => settings.peeks || (quickPromptOn && settings.quickPrompt);
  const hasBuiltInScreen = (): boolean => simulate || screen.getAllDisplays().some((display) => display.internal);
  const lost = (): void => {
    for (const listener of lostListeners) listener();
    peeks.lost();
  };
  const stopHelper = (): void => {
    const had = helper?.notch() != null;
    helper?.dispose();
    helper = null;
    if (had) lost();
  };
  const startHelper = (): void => {
    if (helper) return;
    helper = createNotchHelper({
      executablePath: helperPath,
      simulate: simulated > 1 ? simulated : simulate,
      logger,
      onLost: () => {
        lost();
        syncWatching();
      },
      onScreen: (notch) => {
        hasNotch = notch != null;
        if (notch) helper?.send({ type: "settings", peekSeconds: settings.seconds, sound: settings.sound });
        measured?.();
        syncHelper();
      },
      onPeek: (event) => peeks.peekEvent(event),
    });
  };
  /** Run it exactly while it has a use: a screen without a notch is asked again only when the screens change. */
  const syncHelper = (): void => {
    if (!available) return;
    if (hasBuiltInScreen() && (measured || (wanted() && hasNotch !== false))) startHelper();
    else stopHelper();
    syncWatching();
  };
  const onScreensChanged = (): void => {
    hasNotch = null;
    syncHelper();
  };

  // ── What it shows.
  const allow = (event: NotchDeskEvent): "show" | "hide-details" | "quiet" => {
    const preferences = args.notificationPreferences();
    if (preferences === null) return "show";
    // The chat may be muted; its banner waits for the answer too.
    if (preferences === "loading") return "quiet";
    if (event.sessionId && (preferences.mutedSessionIds ?? []).includes(event.sessionId)) return "quiet";
    // Settings exist for some computers, and which one this is stays unknown: its banner follows them.
    if (event.machine && !event.machineKey && Object.keys(preferences.machines ?? {}).length > 0) return "quiet";
    const { scope, scopedOff, quietHours } = resolveAttentionScope(preferences, {
      projectIds: event.projectIds,
      machineKey: event.machine ? event.machineKey : args.notificationMachineKey(),
      deviceId: args.deviceId(),
    });
    const now = Date.now();
    if (scopedOff || quietHours.some((window) => attentionQuietHoursActive(window, now))) return "quiet";
    return scope.hideDetails === true ? "hide-details" : "show";
  };
  const peeks = createNotchPeeks({
    now: () => Date.now(),
    settings: () => settings,
    daexInFront: args.daexInFront,
    away: () => Date.now() < caughtUpAt || powerMonitor.getSystemIdleState(IDLE_SECONDS) !== "active",
    account: args.accountOwnerId,
    allow,
    draw: (peek) => {
      // The lid closed, the helper stopped, or peeks were turned off meanwhile.
      if (!settings.peeks || !helper?.notch()) return false;
      helper.send({ type: "peek", ...peek });
      logger.info("notch.peek", { kind: peek.kind });
      return true;
    },
    avatar: (toolType) => notchAvatar(toolType, logosPath),
    open: (open) => args.openInWindow(open, (key) => projects.get(key) ?? null),
    summaryBanner: (detail, onClick) => args.showBanner(NOTCH_COPY.summaryTitle, detail, onClick),
  });

  // ── Project windows watch Focus only while the notch could show something.
  const support = (): NotchSupport => {
    if (!mac) return { supported: false, reason: NOTCH_COPY.notMac };
    if (!newEnough) return { supported: false, reason: NOTCH_COPY.oldMac };
    return available && hasNotch && hasBuiltInScreen() ? { supported: true } : { supported: false, reason: NOTCH_COPY.noNotch };
  };
  const status = (): NotchStatus => ({ support: support(), settings, watching });
  const sendStatus = (win: BrowserWindow): void => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(IPC.notchStatusChanged, status());
  };
  const broadcast = (): void => {
    for (const win of args.projectWindows()) sendStatus(win);
  };
  const syncWatching = (): void => {
    const next = settings.peeks && helper?.notch() != null && !args.daexInFront();
    if (next === watching) return;
    watching = next;
    broadcast();
  };
  const onFocus = (): void => {
    if (leaveTimer) clearTimeout(leaveTimer);
    leaveTimer = null;
    syncWatching();
  };
  const onBlur = (): void => {
    if (leaveTimer) clearTimeout(leaveTimer);
    leaveTimer = setTimeout(onFocus, LEAVE_MS);
    leaveTimer.unref?.();
  };
  const onWindowCreated = (_event: Electron.Event, win: BrowserWindow): void => {
    win.webContents.on("did-finish-load", () => {
      if (watching && args.projectWindows().includes(win)) sendStatus(win);
    });
  };
  const onBack = (): void => {
    caughtUpAt = Date.now() + CATCH_UP_MS;
  };
  if (available) {
    app.on("browser-window-focus", onFocus);
    app.on("browser-window-blur", onBlur);
    app.on("browser-window-created", onWindowCreated);
    screen.on("display-added", onScreensChanged);
    screen.on("display-removed", onScreensChanged);
    powerMonitor.on("resume", onBack);
    powerMonitor.on("unlock-screen", onBack);
    // Defer the initial helper spawn until after `createWindow()` so spawning
    // `ade-notch-helper` does not sit on the cold-start critical path.
    setImmediate(() => {
      if (!disposed) syncHelper();
    });
  }

  /** Settings asks whether there is a notch: with nothing on, the helper runs just long enough to say. */
  const measure = async (): Promise<void> => {
    if (!available || hasNotch !== null || !hasBuiltInScreen()) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, MEASURE_MS);
      const previous = measured;
      measured = () => {
        previous?.();
        clearTimeout(timer);
        resolve();
      };
      syncHelper();
    });
    measured = null;
    syncHelper();
  };
  const setSettings = (patch: unknown): NotchStatus => {
    // `daex settings` reaches this on every computer.
    if (!mac) throw new Error(NOTCH_COPY.notMac);
    const next = mergeNotchSettings(settings, patch);
    writeGlobalState(args.globalStatePath, { ...readGlobalStateForUpdate(args.globalStatePath), notch: next });
    settings = next;
    if (!next.peeks) helper?.send({ type: "dismiss" });
    helper?.send({ type: "settings", peekSeconds: next.seconds, sound: next.sound });
    syncHelper();
    broadcast();
    return status();
  };

  const trustedHandle = createTrustedIpcHandle(logger);
  trustedHandle(IPC.notchGetStatus, async () => {
    await measure();
    return status();
  });
  trustedHandle(IPC.notchSetSettings, (_event, patch: unknown) => setSettings(patch));
  ipcMain.on(IPC.notchReport, (event, input: unknown) => {
    if (!isTrustedAdeRendererSenderOrWarn(event as unknown as Electron.IpcMainInvokeEvent, logger, IPC.notchReport)) return;
    const win = BrowserWindow.fromWebContents(event.sender);
    const report = readNotchDeskReport(input);
    if (!watching || !report || !win || !args.projectWindows().includes(win)) return;
    // The reporting window names the project a click goes back to.
    const { key, binding } = args.windowProject(win);
    if (key && binding) projects.set(key, binding);
    const projectIds = binding && report.entered.length > 0 ? args.notificationProjectIds(binding) : [];
    peeks.report({
      ...report,
      entered: report.entered.map((entry) => ({
        ...entry,
        projectIds: [...projectIds, ...entry.projectIds],
        open: { ...entry.open, projectKey: key },
      })),
    }, win.id);
  });

  app.once("will-quit", () => {
    disposed = true;
    peeks.dispose();
    helper?.dispose();
  });

  return {
    settings: () => settings,
    setSettings,
    /** A macOS banner about to show: not for an event the notch shows. */
    banner(alert: AttentionDesktopAlert, post: () => void): void {
      const subject = alertSubject(alert);
      if (subject && (watching || peeks.tookJustNow(subject))) peeks.holdBanner(subject, post);
      else post();
    },
    quickPrompt: {
      notch: () => (settings.quickPrompt ? helper?.notch() ?? null : null),
      send: (command) => helper?.send(command),
      setQuickPromptOn(on) {
        quickPromptOn = on;
        syncHelper();
      },
      onLost: (listener) => {
        lostListeners.add(listener);
      },
    } satisfies QuickPromptNotch as QuickPromptNotch,
  };
}

export type NotchService = ReturnType<typeof registerNotch>;
