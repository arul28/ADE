import { BrowserWindow, Menu, type IpcMainInvokeEvent } from "electron";
import { supportsMacPasswordAutofill } from "../../../shared/macPasswordAutofill";

/**
 * The card's "From Apple Passwords…": a menu with only Paste under the focused
 * password field. macOS adds AutoFill → Passwords to it, the same item DAEX's
 * right-click menu already gets. Apple's sheet, Touch ID and the fill are all
 * macOS's: DAEX never reads Apple Passwords, and filling a field sends nothing.
 *
 * This is the window the person is looking at, so it takes no pin.
 */
export function showMacPasswordAutofillMenu(event: IpcMainInvokeEvent, arg: unknown): void {
  if (!supportsMacPasswordAutofill(process.platform, process.getSystemVersion())) return;
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  const contents = win.webContents;
  // Only DAEX's own page, focused, from its top frame: never a page inside it.
  if (contents !== event.sender || contents.isDestroyed() || !contents.isFocused()) return;
  if (!event.senderFrame || event.senderFrame !== contents.mainFrame) return;
  const position = arg && typeof arg === "object" ? arg as Record<string, unknown> : {};
  const x = typeof position.x === "number" && Number.isFinite(position.x) ? position.x : null;
  const y = typeof position.y === "number" && Number.isFinite(position.y) ? position.y : null;
  // The page measures in CSS pixels; the menu is placed in window points.
  const zoom = contents.getZoomFactor();
  Menu.buildFromTemplate([{ role: "paste" }]).popup({
    window: win,
    frame: contents.mainFrame,
    ...(x !== null && y !== null ? { x: Math.round(x * zoom), y: Math.round(y * zoom) } : {}),
  });
}
