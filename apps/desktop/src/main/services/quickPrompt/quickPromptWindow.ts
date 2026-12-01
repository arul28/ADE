import { app, BrowserWindow, type BrowserWindowConstructorOptions } from "electron";
import { BRAND } from "../../../shared/brand";
import { setPtyDataSubscriptionsForSender } from "../pty/ptyDataSubscriptions";
import type { QuickPromptBoxEvents, QuickPromptBoxHandle, QuickPromptBounds } from "./quickPromptWindowController";
import { QUICK_PROMPT_BOX_WIDTH } from "../../../shared/quickPrompt";
import { ADE_WINDOW_BACKGROUND_COLOR } from "../../windowAppearance";

/**
 * The quick prompt's floating window. Never a project window
 * (`projectWindows.ts`): main never picks it to show, focus or target, and
 * leaves it out of `adeWindows()`, the last-focused window and broadcasts. It
 * gets no terminal output.
 */
const quickPromptWindows = new WeakSet<BrowserWindow>();

export function isQuickPromptWindow(win: BrowserWindow): boolean {
  return quickPromptWindows.has(win);
}

type Logger = {
  info: (event: string, fields?: Record<string, unknown>) => void;
  warn: (event: string, fields?: Record<string, unknown>) => void;
};

/**
 * Everything that differs by platform, in one place.
 *
 * - macOS: a non-activating panel over every Space, full-screen ones too, so
 *   the app in use stays the active app. If the panel activates DAEX anyway
 *   (another DAEX window has the keyboard after the box hides), DAEX hides
 *   itself so focus returns to the app the person was in, but only for a hide
 *   that may return focus (`returnFocus`: Escape, the key again, the "Sent"
 *   row's timeout) and only when DAEX was not in front at the press. A click
 *   into a DAEX window, "Open in DAEX" and a closing box never hide DAEX.
 *   `skipTransformProcessType` keeps the Dock icon steady.
 * - Windows: a tool window (no taskbar button, not in Alt+Tab). Windows lets
 *   the app that received a registered hotkey take the foreground.
 * - Linux (X11): a plain always-on-top window.
 */
function quickPromptWindowPlatform(platform: NodeJS.Platform) {
  if (platform === "darwin") {
    return {
      options: { type: "panel", hiddenInMissionControl: true } satisfies Partial<BrowserWindowConstructorOptions>,
      afterCreate(win: BrowserWindow): void {
        win.setAlwaysOnTop(true, "floating");
        win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      },
      afterHide(context: { daexWasActive: boolean; returnFocus: boolean }): void {
        if (!context.returnFocus || context.daexWasActive) return;
        setTimeout(() => {
          const focused = BrowserWindow.getFocusedWindow();
          if (focused && !isQuickPromptWindow(focused)) app.hide();
        }, 0);
      },
    };
  }
  if (platform === "win32") {
    return {
      options: { type: "toolbar" } satisfies Partial<BrowserWindowConstructorOptions>,
      afterCreate(win: BrowserWindow): void {
        win.setAlwaysOnTop(true, "floating");
      },
      afterHide(): void {},
    };
  }
  return {
    options: {} satisfies Partial<BrowserWindowConstructorOptions>,
    afterCreate(win: BrowserWindow): void {
      win.setAlwaysOnTop(true);
    },
    afterHide(): void {},
  };
}

export function createQuickPromptBoxWindow(args: {
  preloadPath: string;
  url: string;
  height: number;
  logger: Logger;
  events: QuickPromptBoxEvents;
}): QuickPromptBoxHandle {
  const platform = quickPromptWindowPlatform(process.platform);
  const win = new BrowserWindow({
    width: QUICK_PROMPT_BOX_WIDTH,
    height: args.height,
    useContentSize: true,
    show: false,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: true,
    title: `${BRAND.NAME} quick prompt`,
    backgroundColor: ADE_WINDOW_BACKGROUND_COLOR,
    ...platform.options,
    webPreferences: {
      preload: args.preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: true,
    },
  });
  quickPromptWindows.add(win);
  const webContentsId = win.webContents.id;
  // A window that never shows a terminal asks for no terminal output.
  setPtyDataSubscriptionsForSender(win.webContents, new Set());
  platform.afterCreate(win);

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, url) => {
    if (url !== args.url) event.preventDefault();
  });
  win.webContents.on("will-attach-webview", (event) => event.preventDefault());
  win.once("ready-to-show", () => args.events.onReady());
  win.on("blur", () => args.events.onBlur());
  win.on("show", () => args.events.onShown());
  win.on("closed", () => args.events.onGone());
  win.webContents.on("render-process-gone", (_event, details) => {
    args.logger.warn("quick_prompt.box_renderer_gone", { reason: details.reason, exitCode: details.exitCode });
    if (!win.isDestroyed()) win.destroy();
    args.events.onGone();
  });
  win.webContents.once("did-finish-load", () => {
    // The box's own renderer process, so its memory can be read from outside.
    args.logger.info("quick_prompt.box_created", { rendererPid: win.webContents.getOSProcessId() });
  });
  win.loadURL(args.url).catch((error: unknown) => {
    args.logger.warn("quick_prompt.box_load_failed", { error: error instanceof Error ? error.message : String(error) });
    if (!win.isDestroyed()) win.destroy();
  });

  let daexWasActive = false;
  return {
    webContentsId,
    isDestroyed: () => win.isDestroyed(),
    show(bounds: QuickPromptBounds): void {
      if (win.isDestroyed()) return;
      const focused = BrowserWindow.getFocusedWindow();
      daexWasActive = Boolean(focused && focused !== win);
      // Placed while hidden, so a move between displays of different scale
      // never draws at the wrong size.
      win.setBounds(bounds);
      win.show();
      win.focus();
      win.webContents.focus();
    },
    hide(options): void {
      if (win.isDestroyed()) return;
      win.hide();
      platform.afterHide({ daexWasActive, returnFocus: options.returnFocus });
    },
    resize(height: number): void {
      if (win.isDestroyed()) return;
      const [width] = win.getContentSize();
      win.setContentSize(width ?? QUICK_PROMPT_BOX_WIDTH, height);
    },
    destroy(): void {
      if (!win.isDestroyed()) win.destroy();
    },
  };
}
