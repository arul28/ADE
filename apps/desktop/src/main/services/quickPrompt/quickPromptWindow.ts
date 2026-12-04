import { app, BrowserWindow, type BrowserWindowConstructorOptions, type WebPreferences } from "electron";
import { BRAND } from "../../../shared/brand";
import type { QuickPromptBounds, QuickPromptPopupEvents, QuickPromptPopupHandle } from "./quickPromptWindowController";

/**
 * The quick prompt's pop-up window: a real DAEX window (the app's preload and
 * page, with a window session main binds to one project) that shows only the
 * Work new-chat box. Never a project window (`projectWindows.ts`): main never
 * picks it to show, focus or send to, and leaves it out of `adeWindows()`,
 * the window the person used last, the foreground project and the quit
 * prompt. It hears main's broadcasts (a sign-out drops its account caches
 * too) but no terminal output.
 */
const quickPromptWindows = new WeakSet<BrowserWindow>();

export function markQuickPromptWindow(win: BrowserWindow): void {
  quickPromptWindows.add(win);
}

export function isQuickPromptWindow(win: BrowserWindow): boolean {
  return quickPromptWindows.has(win);
}

/**
 * macOS, DAEX hidden (⌘H) at a press: ordering any DAEX window in unhides the
 * whole app, so every project window would come back with the pop-up. They
 * are ordered out first and kept here until the person brings DAEX forward
 * (`activate`, `did-become-active`) or something opens in it, even after the
 * pop-up is gone: closing the pop-up (its idle timer, ten minutes on) never
 * puts them over the app the person is in. DAEX is never hidden again by the
 * pop-up (`app.hide` would also hide windows the person brought up meanwhile).
 * The app listeners exist only while a window is kept.
 *
 * Brought forward, the window the person used last comes back with the
 * keyboard and the rest come back behind it. Brought forward while the pop-up
 * is up (a Dock click), they wait for the pop-up: hidden without an open, with
 * DAEX still the active app, it brings them back, so DAEX is never active
 * with no window.
 */
const keptHiddenWindows = new Set<BrowserWindow>();
/** The window that gets the keyboard back: the one in use at the press. */
let keptFrontWindow: BrowserWindow | null = null;
/** DAEX became the active app while the pop-up was up, and has stayed so. */
let activatedWhilePopupUp = false;

function anyQuickPromptWindowVisible(): boolean {
  return BrowserWindow.getAllWindows().some((win) => isQuickPromptWindow(win) && !win.isDestroyed() && win.isVisible());
}

function onDaexActivated(): void {
  // The pop-up showing is not the person bringing DAEX forward.
  if (anyQuickPromptWindowVisible()) {
    activatedWhilePopupUp = true;
    return;
  }
  restoreKeptHiddenWindows({ focus: true });
}

function onDaexResigned(): void {
  activatedWhilePopupUp = false;
}

function keepHidden(windows: BrowserWindow[], front: BrowserWindow | null): void {
  if (windows.length === 0) return;
  if (keptHiddenWindows.size === 0) {
    app.on("activate", onDaexActivated);
    app.on("did-become-active", onDaexActivated);
    app.on("did-resign-active", onDaexResigned);
    activatedWhilePopupUp = false;
    keptFrontWindow = front && windows.includes(front) ? front : null;
  }
  for (const win of windows) {
    keptHiddenWindows.add(win);
    win.hide();
  }
}

/** `focus`: DAEX is the active app, so the front window takes the keyboard. */
function restoreKeptHiddenWindows(options: { focus: boolean }): void {
  if (keptHiddenWindows.size === 0) return;
  const windows = [...keptHiddenWindows].filter((win) => !win.isDestroyed());
  const front = options.focus
    ? (keptFrontWindow && windows.includes(keptFrontWindow) ? keptFrontWindow : windows[0] ?? null)
    : null;
  keptHiddenWindows.clear();
  keptFrontWindow = null;
  activatedWhilePopupUp = false;
  app.removeListener("activate", onDaexActivated);
  app.removeListener("did-become-active", onDaexActivated);
  app.removeListener("did-resign-active", onDaexResigned);
  for (const win of windows) if (win !== front) win.showInactive();
  // Last, so it is on top and keyed: typing goes to it without a click.
  front?.show();
}

/**
 * Everything that differs by platform, in one place.
 *
 * - macOS: a non-activating panel over every Space, full-screen ones too, so
 *   the app in use stays the active app while the panel has the keyboard.
 *   `skipTransformProcessType` keeps the Dock icon steady.
 * - Windows: a tool window (no taskbar button, not in Alt+Tab). Windows lets
 *   the app that received a registered hotkey take the foreground.
 * - Linux: not offered (`quickPromptSupport`).
 *
 * See-through and frameless: the box draws its own surface and shadow; the
 * rest of the window lets clicks through (`setPointerThrough`) and is there so
 * the box's menus open fully inside it.
 */
export function quickPromptPopupWindowOptions(platform: NodeJS.Platform): BrowserWindowConstructorOptions {
  return {
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    title: `${BRAND.NAME} quick prompt`,
    // `enableLargerThanScreen` lets a frameless window sit where it is put,
    // over the menu bar too: from the notch, the box's first row is the band
    // beside the notch. Without it macOS moves the window below the menu bar.
    ...(platform === "darwin" ? { type: "panel", hiddenInMissionControl: true, enableLargerThanScreen: true } : {}),
    ...(platform === "win32" ? { type: "toolbar" } : {}),
  };
}

export type QuickPromptPopupWindowHandle = QuickPromptPopupHandle & {
  readonly window: BrowserWindow;
  /** Clicks pass through the window (the pointer is over its empty part). */
  setPointerThrough(through: boolean): void;
};

/**
 * Makes the pop-up window and loads its page; it shows only when the
 * controller says so. `projectWindows` names the windows a hidden DAEX keeps
 * hidden while the pop-up is up (macOS, below).
 */
export function createQuickPromptPopupWindow(args: {
  platform: NodeJS.Platform;
  url: string;
  webPreferences: WebPreferences;
  projectWindows: () => BrowserWindow[];
  /** The project window in use, or used last: it gets the keyboard back when kept windows return. */
  ownerWindow?: () => BrowserWindow | null;
  events: QuickPromptPopupEvents;
  log: (event: string, fields: Record<string, unknown>) => void;
  /** Main's own decoration for a DAEX page (the text field context menu). */
  decorate?: (win: BrowserWindow) => void;
}): QuickPromptPopupWindowHandle {
  const { platform, events, log } = args;
  const mac = platform === "darwin";
  const win = new BrowserWindow({
    ...quickPromptPopupWindowOptions(platform),
    webPreferences: {
      ...args.webPreferences,
      // It shows nothing but the box: no built-in browser, no web view.
      webviewTag: false,
      // A hidden pop-up finishes a launch it started at full speed.
      backgroundThrottling: false,
    },
  });
  markQuickPromptWindow(win);
  win.setAlwaysOnTop(true, "floating");
  if (mac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  win.setMenuBarVisibility(false);
  args.decorate?.(win);

  const webContentsId = win.webContents.id;
  // Its own page only: any other navigation, window or web view is refused.
  const ownPage = args.url.split("#")[0];
  win.webContents.on("will-navigate", (event, url) => {
    if (url.split("#")[0] === ownPage) return;
    event.preventDefault();
    log("quick_prompt.popup_navigation_refused", {});
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-attach-webview", (event) => event.preventDefault());
  win.on("blur", () => events.onBlur());
  let gone = false;
  const onGone = (): void => {
    if (gone) return;
    gone = true;
    // Gone while up (its renderer died) after DAEX came forward: no hide will
    // bring DAEX's windows back, so they come back now, the last used one with
    // the keyboard. Otherwise they stay kept, as after any hide.
    if (activatedWhilePopupUp) restoreKeptHiddenWindows({ focus: true });
    events.onGone();
  };
  win.webContents.on("render-process-gone", (_event, details) => {
    log("quick_prompt.popup_renderer_gone", { reason: details.reason });
    onGone();
    if (!win.isDestroyed()) win.destroy();
  });

  let daexWasActive = false;
  let ignoringMouse = false;
  // The windows a hidden DAEX keeps off screen stay so when it closes (above).
  win.once("closed", onGone);

  // A page that fails to load can never show: the window goes, and the next
  // press makes a new one.
  void win.loadURL(args.url).catch((error: unknown) => {
    log("quick_prompt.popup_load_failed", { error: error instanceof Error ? error.message : String(error) });
    if (!win.isDestroyed()) win.destroy();
  });

  return {
    window: win,
    webContentsId,
    isDestroyed: () => win.isDestroyed() || win.webContents.isDestroyed(),
    send(channel: string, payload?: unknown): void {
      if (win.isDestroyed() || win.webContents.isDestroyed()) return;
      win.webContents.send(channel, payload);
    },
    show(bounds: QuickPromptBounds): void {
      if (win.isDestroyed()) return;
      const focused = BrowserWindow.getFocusedWindow();
      daexWasActive = Boolean(focused && focused !== win);
      const appHidden = mac && typeof app.isHidden === "function" && app.isHidden();
      if (appHidden) {
        keepHidden(
          args.projectWindows().filter((other) => !other.isDestroyed() && !other.isMinimized()),
          args.ownerWindow?.() ?? null,
        );
      }
      // Placed while hidden, so a move between displays of different scale
      // never draws at the wrong size.
      win.setBounds(bounds);
      if (mac) {
        // A non-activating panel: it takes the keyboard and DAEX does not
        // become the active app, so no other DAEX window comes forward.
        win.showInactive();
        win.focus();
      } else {
        win.show();
        win.focus();
      }
      win.webContents.focus();
      log("quick_prompt.popup_window_shown", { daexWasActive, appHidden, keptHidden: keptHiddenWindows.size });
    },
    hide(options: { opening: boolean }): void {
      if (win.isDestroyed()) return;
      if (ignoringMouse) {
        win.setIgnoreMouseEvents(false);
        ignoringMouse = false;
      }
      win.hide();
      // Something opens in a project window: the windows a hidden DAEX kept
      // off screen come back with it (the open brings its own window
      // forward). Brought forward while the pop-up was up, DAEX gets its
      // windows back now, the last used one with the keyboard.
      if (options.opening) restoreKeptHiddenWindows({ focus: false });
      else if (activatedWhilePopupUp) restoreKeptHiddenWindows({ focus: true });
    },
    destroy(): void {
      if (!win.isDestroyed()) win.destroy();
    },
    setPointerThrough(through: boolean): void {
      if (win.isDestroyed() || through === ignoringMouse) return;
      ignoringMouse = through;
      win.setIgnoreMouseEvents(through, { forward: true });
    },
  };
}
