import { BrowserWindow } from "electron";
import { isQuickPromptWindow } from "./services/quickPrompt/quickPromptWindow";

/**
 * DAEX's project windows: the windows main's window factory makes, which show
 * DAEX's own renderer (the app shell, with its quick prompt host, toasts and
 * navigation). Never the quick prompt box, a cloud phone's offscreen view, the
 * startup recovery screen, the cloud sign-in or browser sign-in windows, or a
 * recording renderer.
 *
 * Use it wherever main picks a window to show, focus, or send something the
 * app shell must handle. A native dialog's parent is the focused window
 * unless it is the box (`focusedWindowExceptBox`), then a project window.
 * `adeWindows()` in `main.ts` is the wider set (every DAEX window that counts
 * toward "the last window").
 */
const projectWindowSet = new WeakSet<BrowserWindow>();

/** Called once by main's window factory for each window it makes. */
export function markProjectWindow(win: BrowserWindow): void {
  projectWindowSet.add(win);
}

export function isProjectWindow(win: BrowserWindow): boolean {
  return projectWindowSet.has(win) && !win.isDestroyed();
}

/** The live project windows, oldest first. */
export function liveProjectWindows(): BrowserWindow[] {
  return BrowserWindow.getAllWindows().filter(isProjectWindow);
}

/** The focused window when it is a project window; null when DAEX is behind another app or the box has the keyboard. */
export function focusedProjectWindow(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow();
  return focused && isProjectWindow(focused) ? focused : null;
}

/**
 * The focused window for a native dialog to sit on: any DAEX window the
 * person is in (a sign-in window's passkey chooser belongs on that window),
 * except the quick prompt box, which hides when it loses the keyboard.
 */
export function focusedWindowExceptBox(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow();
  return focused && !focused.isDestroyed() && !isQuickPromptWindow(focused) ? focused : null;
}
