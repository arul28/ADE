// Web-client mode detection.
//
// The hosted browser web client (apps/desktop/src/renderer/webclient) reuses the
// desktop renderer's App, but only exposes the tabs whose reads and writes cross
// the sync protocol, and hides Electron/desktop-only chrome (native window
// controls, updater, onboarding tour, the tabs with no sync-protocol backing).
// The web-client bootstrap stamps `window.__adeWebClient = true` before the App
// module loads; everything desktop-only reads this flag to render cleanly on web
// instead of showing broken affordances.

declare global {
  interface Window {
    __adeWebClient?: boolean;
    __adeBrowserMock?: boolean;
  }
}

declare const __ADE_WEB_VERSION__: string | undefined;

/** The desktop version the hosted web client was built from; null outside a web-client build. */
export function webClientVersion(): string | null {
  return typeof __ADE_WEB_VERSION__ === "string" && __ADE_WEB_VERSION__ ? __ADE_WEB_VERSION__ : null;
}

/** True when the renderer is running as the hosted browser web client. */
export function isWebClientMode(): boolean {
  return typeof window !== "undefined" && window.__adeWebClient === true;
}

/**
 * True when the window is a browser surface that applies CSS zoom on <body>
 * (hosted web client, or the Vite `browserMock` preview). Electron uses
 * `h-screen` because `webFrame` shrinks the CSS viewport; these surfaces must
 * fill the inverse-sized body with `h-full` so 100vh cannot outgrow the zoom.
 */
export function isCssZoomedBrowserSurface(): boolean {
  if (typeof window === "undefined") return false;
  return window.__adeWebClient === true || window.__adeBrowserMock === true;
}

/**
 * The tab routes the web client surfaces, and the gate the project sidebar and
 * the account menu read.
 *
 * Automations stays off the list: it has no `automations.*` action registered
 * host-side, so it would render a live-looking surface whose writes go nowhere. Every route here has to stay reachable through
 * the web shell's `APP_ROUTE_ROOTS` — the CommandPalette can navigate to any of
 * them regardless of what the nav shows.
 */
export const WEB_CLIENT_TAB_PATHS = new Set([
  "/home",
  "/work",
  "/lanes",
  "/files",
  "/prs",
  "/chats",
  "/bots",
  "/cto",
  "/history",
  "/settings",
]);
