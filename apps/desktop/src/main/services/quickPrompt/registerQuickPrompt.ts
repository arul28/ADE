import { app, BrowserWindow, globalShortcut, ipcMain, screen, webContents, type IpcMainEvent, type IpcMainInvokeEvent, type WebPreferences } from "electron";
import { IPC } from "../../../shared/ipc";
import {
  QUICK_PROMPT_CHECK_MS,
  QUICK_PROMPT_POPUP_SIZE,
  QUICK_PROMPT_SUGGESTED_ACCELERATOR,
  keyboardPlatformOf,
  quickPromptKeyState,
  quickPromptSupport,
  readQuickPromptOpenInMain,
  readQuickPromptPopupHideReason,
  sanitizeQuickPromptSettings,
  type QuickPromptOpenInWindow,
  type QuickPromptSettings,
  type QuickPromptSettingsPatch,
  type QuickPromptStatus,
} from "../../../shared/quickPrompt";
import type { OpenProjectBinding, ProjectInfo } from "../../../shared/types";
import { acceleratorShapeRefusal } from "../../../shared/globalAccelerator";
import type { Logger } from "../logging/logger";
import { readGlobalStateForUpdate, writeGlobalState } from "../state/globalState";
import { createTrustedIpcHandle } from "../ipc/trustedRendererSender";
import { createQuickPromptHotkey } from "./quickPromptHotkey";
import { takeQuickPromptScreenshot } from "./quickPromptScreenshot";
import { createQuickPromptPopupWindow, isQuickPromptWindow, type QuickPromptPopupWindowHandle } from "./quickPromptWindow";
import {
  createQuickPromptWindowController,
  quickPromptPopupBounds,
  type QuickPromptPopupEvents,
  type QuickPromptTarget,
} from "./quickPromptWindowController";

export type QuickPromptProjectTarget = QuickPromptTarget<ProjectInfo, OpenProjectBinding>;

/**
 * The quick prompt in main: the person's setting, the key, and the pop-up
 * window. Off until the person turns it on: no key is registered, no window
 * exists, nothing is pushed to any window and no file is read for it (the
 * setting comes from main's launch read and is kept in memory; a change
 * writes through).
 *
 * The pop-up is a DAEX page with its own window session (`bindPopupSession`):
 * its machine calls are the Work box's own, with the pins they always take.
 * Main only shows and hides it, and hands what it opens to a project window.
 */
export function registerQuickPrompt(args: {
  logger: Logger;
  globalStatePath: string;
  /** `quickPrompt` from the state file main read at launch. */
  savedSettings: unknown;
  /** The normal installed app (Stable or Beta track): the only one whose key may be on before the person chooses. */
  mayBeOnByDefault: boolean;
  /** The pop-up's page: DAEX's renderer at the quick prompt route. */
  popupUrl: () => string;
  /** The project windows' web preferences (preload, isolation, launch arguments). */
  popupWebPreferences: () => WebPreferences;
  /** Main's own decoration for a DAEX page (the text field context menu). */
  decoratePopup?: (win: BrowserWindow) => void;
  /** DAEX's project windows, live, never the pop-up (`projectWindows.ts`). */
  projectWindows: () => BrowserWindow[];
  /** The project window a press starts its chat in: the one in front, else the one used last. */
  ownerWindow: () => BrowserWindow | null;
  /**
   * What a project window shows, keyed as main keys it (its binding's key).
   * The pop-up gets that key with each show and hands it back with an open,
   * so only this function ever makes one.
   */
  windowTarget: (win: BrowserWindow | null) => QuickPromptProjectTarget;
  /** The pop-up's window session becomes a copy of the target's (its project, binding and local roots). */
  bindPopupSession: (popupWindowId: number, target: QuickPromptProjectTarget) => void;
  releasePopupSession: (popupWindowId: number) => void;
  /** Bring one project window to the front, DAEX with it. */
  bringForward: (win: BrowserWindow) => void;
  /** A press with no project window open (macOS keeps running with none): open one, as the Dock icon does. */
  openProjectWindow: () => void;
}): {
  dispose: () => void;
  /** Whether a project the pop-up asked for may still take it: not once a later press showed it again. */
  popupMayPick: (popupWindowId: number) => boolean;
  /** The pop-up's own "open project" call bound its window session to another project. */
  popupProjectPicked: (popupWindowId: number) => void;
  settings: () => QuickPromptSettings;
  setSettings: (patch: QuickPromptSettingsPatch) => QuickPromptStatus;
} {
  const { logger } = args;
  const platform = keyboardPlatformOf(process.platform);
  const support = quickPromptSupport({
    platform: process.platform,
    sessionType: process.env.XDG_SESSION_TYPE ?? null,
    waylandDisplay: process.env.WAYLAND_DISPLAY ?? null,
  });

  let settings: QuickPromptSettings = sanitizeQuickPromptSettings(args.savedSettings, platform, args.mayBeOnByDefault);
  const writeSettings = (next: QuickPromptSettings): void => {
    const current = readGlobalStateForUpdate(args.globalStatePath);
    writeGlobalState(args.globalStatePath, { ...current, quickPrompt: next });
  };

  // ── "Check it": one window listens for a press instead of opening the box.
  let checkMode: { webContentsId: number; until: number } | null = null;

  // Each project the pop-up's box was on, by its key: an open for one no
  // window shows takes it along, so the window opens that project first.
  const popupProjects = new Map<string, OpenProjectBinding>();
  const rememberPopupProject = (target: QuickPromptProjectTarget): void => {
    if (target.key && target.binding) popupProjects.set(target.key, target.binding);
  };

  /** A project picked in the pop-up is opening (another machine's can take seconds). */
  let pickPending = false;

  // ── The pop-up window. Another DAEX window taking the keyboard hides it;
  // that listener exists only while a pop-up does.
  let popupWindow: QuickPromptPopupWindowHandle | null = null;
  let popupEvents: QuickPromptPopupEvents | null = null;
  const onOtherWindowFocus = (_event: Electron.Event, win: BrowserWindow): void => {
    if (!isQuickPromptWindow(win)) controller.otherWindowFocused();
  };
  const log = (event: string, fields: Record<string, unknown>): void => logger.info(event, fields);

  const controller = createQuickPromptWindowController<ProjectInfo, OpenProjectBinding>({
    create: (target, events) => {
      const handle = createQuickPromptPopupWindow({
        platform: process.platform,
        url: args.popupUrl(),
        webPreferences: args.popupWebPreferences(),
        projectWindows: args.projectWindows,
        ownerWindow: args.ownerWindow,
        decorate: args.decoratePopup,
        log,
        events: {
          ...events,
          onGone: () => {
            args.releasePopupSession(windowId);
            app.removeListener("browser-window-focus", onOtherWindowFocus);
            if (popupWindow === handle) {
              popupWindow = null;
              popupEvents = null;
            }
            events.onGone();
          },
        },
      });
      const windowId = handle.window.id;
      popupWindow = handle;
      popupEvents = events;
      args.bindPopupSession(windowId, target);
      rememberPopupProject(target);
      app.on("browser-window-focus", onOtherWindowFocus);
      return handle;
    },
    bind: (handle, target) => {
      if (popupWindow && popupWindow === handle && !popupWindow.isDestroyed()) {
        args.bindPopupSession(popupWindow.window.id, target);
        rememberPopupProject(target);
      }
    },
    sendShow: (handle, show) => {
      pickPending = false;
      handle.send(IPC.quickPromptPopupShow, show);
    },
    sendHidden: (handle) => handle.send(IPC.quickPromptPopupHidden),
    target: () => args.windowTarget(args.ownerWindow()),
    placement: (zoomFactor) => {
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      return quickPromptPopupBounds(display.workArea, QUICK_PROMPT_POPUP_SIZE, zoomFactor);
    },
    projectWindowCount: () => args.projectWindows().length,
    setTimer: (callback, ms) => {
      const timer = setTimeout(callback, ms);
      timer.unref?.();
      return timer;
    },
    clearTimer: (timer) => clearTimeout(timer as NodeJS.Timeout),
    now: () => performance.now(),
    log,
  });

  const onPress = (): void => {
    if (checkMode && checkMode.until > Date.now()) {
      const contents = webContents.fromId(checkMode.webContentsId);
      if (contents && !contents.isDestroyed()) {
        contents.send(IPC.quickPromptCheckPressed);
        return;
      }
    }
    checkMode = null;
    if (controller.press() === "no-window") args.openProjectWindow();
  };

  /** The project window an open goes to: the one showing the press's project, else the one in use. */
  const windowForOpen = (projectKey: string | null): BrowserWindow | null => {
    const owner = args.ownerWindow();
    if (!projectKey) return owner;
    if (owner && args.windowTarget(owner).key === projectKey) return owner;
    return args.projectWindows().find((win) => args.windowTarget(win).key === projectKey) ?? owner;
  };

  const hotkey = createQuickPromptHotkey({
    register: (accelerator, handler) => globalShortcut.register(accelerator, handler),
    unregister: (accelerator) => globalShortcut.unregister(accelerator),
    onPress,
    log: (event, fields) => logger.warn(event, fields),
  });

  const status = (): QuickPromptStatus => {
    const held = hotkey.state();
    return {
      platform,
      support,
      settings,
      suggestedAccelerator: QUICK_PROMPT_SUGGESTED_ACCELERATOR[platform] ?? null,
      keyState: quickPromptKeyState({ supported: support.supported, settings, registered: held.registered, refused: held.refused }),
      activeAccelerator: held.registered,
      refusedAccelerator: held.refused,
    };
  };

  const sendStatus = (win: BrowserWindow, next: QuickPromptStatus): void => {
    try {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(IPC.quickPromptStatusChanged, next);
    } catch {
      // A closing window has nothing to show it in.
    }
  };
  const broadcastStatus = (next: QuickPromptStatus): void => {
    for (const win of args.projectWindows()) sendStatus(win, next);
  };

  // ── Project windows, watched only while the quick prompt is on: the pop-up
  // goes with the last one, and each page learns the key's state when it
  // loads (the preload keeps the last push, so the banner asks nothing).
  const watchedWindows = new WeakSet<BrowserWindow>();
  const watchProjectWindow = (win: BrowserWindow): void => {
    if (watchedWindows.has(win) || win.isDestroyed()) return;
    watchedWindows.add(win);
    win.once("closed", () => setImmediate(() => controller.projectWindowsChanged()));
    win.webContents.on("did-finish-load", () => {
      if (settings.enabled) sendStatus(win, status());
    });
  };
  const onWindowCreated = (_event: Electron.Event, win: BrowserWindow): void => {
    if (!settings.enabled) return;
    // Main marks a project window right after it is made, so look once the
    // current task is done.
    setImmediate(() => {
      if (args.projectWindows().includes(win)) watchProjectWindow(win);
    });
  };
  app.on("browser-window-created", onWindowCreated);

  // Register at launch only when it is on (the person's choice, else the default).
  if (settings.enabled && support.supported) {
    hotkey.apply(settings);
    for (const win of args.projectWindows()) watchProjectWindow(win);
    // Windows already loaded hear it now; one still loading hears it on load.
    broadcastStatus(status());
  }

  // ── IPC: Settings and the banner (DAEX's own windows).
  const trustedHandle = createTrustedIpcHandle(logger);
  trustedHandle(IPC.quickPromptGetStatus, () => status());
  const setSettings = (input: unknown): QuickPromptStatus => {
    const patch = input && typeof input === "object" ? input as { enabled?: unknown; accelerator?: unknown } : {};
    let accelerator = settings.accelerator;
    if (typeof patch.accelerator === "string") {
      const trimmed = patch.accelerator.trim();
      // Main holds the key to the same shape rules the recorder does.
      const refusal = acceleratorShapeRefusal(trimmed, platform);
      if (refusal) throw new Error(refusal);
      accelerator = trimmed;
    } else if (patch.accelerator === null) {
      accelerator = null;
    }
    const enabled = typeof patch.enabled === "boolean" ? patch.enabled : settings.enabled;
    const next: QuickPromptSettings = { enabled: enabled && accelerator != null, accelerator };
    const previous = settings;
    const held = support.supported ? hotkey.apply(next) : hotkey.state();
    // Saved only once the OS took the key: after a refusal the old key stays
    // the saved one, so it still works after a restart.
    const taken = !support.supported || !next.enabled || held.registered === next.accelerator;
    if (taken) {
      try {
        writeSettings(next);
      } catch (error) {
        if (support.supported) hotkey.apply(previous);
        throw error;
      }
      settings = next;
    }
    if (!settings.enabled) controller.dispose();
    else for (const win of args.projectWindows()) watchProjectWindow(win);
    const result = status();
    broadcastStatus(result);
    return result;
  };
  trustedHandle(IPC.quickPromptSetSettings, (_event, input: unknown) => setSettings(input));
  trustedHandle(IPC.quickPromptSetCheckMode, (event, input: unknown) => {
    const on = Boolean(input && typeof input === "object" && (input as { on?: unknown }).on === true);
    checkMode = on ? { webContentsId: event.sender.id, until: Date.now() + QUICK_PROMPT_CHECK_MS } : null;
    return { listening: on };
  });

  // ── IPC: the pop-up's own page, and nothing else.
  const fromPopup = (event: Pick<IpcMainInvokeEvent | IpcMainEvent, "sender">, channel: string): boolean => {
    if (controller.ownsWebContents(event.sender.id)) return true;
    logger.warn("ipc.untrusted_sender", { channel });
    return false;
  };
  const popupOn = (channel: string, listener: (event: IpcMainEvent, input: unknown) => void): void => {
    ipcMain.on(channel, (event, input: unknown) => {
      if (fromPopup(event, channel)) listener(event, input);
    });
  };

  popupOn(IPC.quickPromptPopupListening, (event) => {
    if (popupWindow && popupWindow.webContentsId === event.sender.id) popupEvents?.onLoaded();
  });
  popupOn(IPC.quickPromptPopupReady, (event, input) => {
    const record = input && typeof input === "object" ? input as { seq?: unknown; zoomFactor?: unknown } : {};
    if (typeof record.seq !== "number") return;
    const zoomFactor = typeof record.zoomFactor === "number" ? record.zoomFactor : Number.NaN;
    controller.ready(event.sender.id, record.seq, zoomFactor);
  });
  popupOn(IPC.quickPromptPopupHide, (_event, input) => {
    const reason = readQuickPromptPopupHideReason(input);
    if (reason) controller.hide(reason);
  });
  popupOn(IPC.quickPromptPopupBusy, (event, busy) => controller.setBusy(event.sender.id, busy === true));
  popupOn(IPC.quickPromptPopupHold, (event, on) => controller.holdOpen(event.sender.id, on === true));
  popupOn(IPC.quickPromptPopupPointer, (event, through) => {
    if (popupWindow && popupWindow.webContentsId === event.sender.id) popupWindow.setPointerThrough(through === true);
  });
  popupOn(IPC.quickPromptPopupPicking, (event) => {
    if (popupWindow && popupWindow.webContentsId === event.sender.id) pickPending = true;
  });
  ipcMain.handle(IPC.quickPromptPopupOpenInMain, (event, input: unknown) => {
    if (!fromPopup(event, IPC.quickPromptPopupOpenInMain)) throw new Error("Only the quick prompt may ask.");
    const open = readQuickPromptOpenInMain(input);
    if (!open) return { ok: false };
    const target = windowForOpen(open.projectKey);
    const project = open.projectKey && args.windowTarget(target).key !== open.projectKey
      ? popupProjects.get(open.projectKey) ?? null
      : null;
    // Checked before the hide: with no window to take it, the pop-up stays
    // on screen to say so, and the windows a Mac hid for it stay as they are.
    if (!target || target.isDestroyed() || target.webContents.isDestroyed()) {
      logger.warn("quick_prompt.open_no_window", { kind: open.kind });
      return { ok: false };
    }
    controller.hide("open");
    args.bringForward(target);
    target.webContents.send(IPC.quickPromptOpenInWindow, { ...open, project } satisfies QuickPromptOpenInWindow);
    logger.info("quick_prompt.open_in_window", { kind: open.kind, pinned: open.kind === "chat" && open.pin != null, opensProject: project != null });
    return { ok: true };
  });
  ipcMain.handle(IPC.quickPromptPopupScreenshot, async (event) => {
    if (!fromPopup(event, IPC.quickPromptPopupScreenshot) || !popupWindow) throw new Error("Only the quick prompt may ask.");
    return await takeQuickPromptScreenshot(popupWindow.window, logger);
  });

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    app.removeListener("browser-window-created", onWindowCreated);
    app.removeListener("browser-window-focus", onOtherWindowFocus);
    hotkey.dispose();
    controller.dispose();
  };
  app.once("will-quit", dispose);
  return {
    dispose,
    settings: () => settings,
    setSettings,
    popupMayPick: (popupWindowId) => pickPending && popupWindow?.window.id === popupWindowId,
    popupProjectPicked: (popupWindowId) => {
      const handle = popupWindow;
      if (!handle || handle.isDestroyed() || handle.window.id !== popupWindowId) return;
      const target = args.windowTarget(handle.window);
      rememberPopupProject(target);
      controller.picked(handle.webContentsId, target);
    },
  };
}

