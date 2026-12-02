import { app, BrowserWindow } from "electron";
import { liveProjectWindows } from "../../projectWindows";

import {
  ADE_DEEPLINK_HTTPS_PATH,
  deeplinkToNavigationTarget,
  isAdeDeeplinkHttpsHost,
  parseDeeplink,
} from "../../../shared/deeplinks";
import { ADE_DEEPLINK_SCHEME_SOURCE, ADE_DEEPLINK_SCHEMES, hasAdeDeeplinkScheme } from "../../../shared/deeplinkSchemes";
import { IPC } from "../../../shared/ipc";
import type {
  AppNavigationRequest,
  AppNavigationTarget,
} from "../../../shared/types";

export type DeeplinkDispatchTarget = AppNavigationTarget;

export type DeeplinkDispatcher = (
  request: AppNavigationRequest,
) => Promise<void> | void;

export function isAdeDeeplinkArg(arg: unknown): arg is string {
  if (typeof arg !== "string") return false;
  if (hasAdeDeeplinkScheme(arg)) return true;
  try {
    const url = new URL(arg);
    return url.protocol === "https:"
      && isAdeDeeplinkHttpsHost(url.hostname)
      && url.pathname === ADE_DEEPLINK_HTTPS_PATH;
  } catch {
    return false;
  }
}

/**
 * Register ADE as the OS handler for `ade://` URLs and wire up the
 * single-instance lock so a second `open ade://...` invocation reuses the
 * already-running window rather than spawning a new one.
 *
 * Must be called BEFORE `app.whenReady()` so the OS routes the cold-start URL
 * through this process.
 */
export function registerAdeProtocolHandler(options: {
  /** Called for every successfully parsed inbound deeplink. */
  dispatch: DeeplinkDispatcher;
  /** Optional structured log hook. */
  log?: (event: string, fields: Record<string, unknown>) => void;
  /**
   * Drains {@link log} to disk. Called only on the lock-lost branch, which exits
   * this process at once, where a batched write would die with it. That
   * branch's line (`deeplink.single_instance.lock_lost`) is the record of the
   * launch.
   */
  flushLog?: () => void;
  /**
   * When true, ask the OS to make this app the default `ade://` handler. When
   * false the single-instance lock and `open-url` / `second-instance`
   * listeners are still installed so the app can dispatch deeplinks delivered
   * to it (e.g. via `duti` or a manual user binding), but it won't try to
   * claim the scheme on boot. Defaults to false — callers decide based on
   * channel.
   */
  claimAsDefault?: boolean;
  /**
   * Called when this process lost the single-instance lock and has no deeplink
   * to forward, just before it exits. The dev app passes one that explains why:
   * a dev app that shares a user-data folder with another dev app would
   * otherwise exit without a word.
   */
  onLockLostWithoutForward?: () => void;
  /**
   * True while an update install is pending (`pendingInstallUpdate` in the
   * global state, written just before the install quits the app). Read only
   * for the lock-lost log line; it does not change what a lock loser does.
   */
  hasPendingInstallUpdate?: () => boolean;
}): void {
  const { dispatch } = options;
  const log = options.log ?? (() => {});
  const claimAsDefault = options.claimAsDefault === true;

  // Register URL scheme. The argv variant is required on Windows/Linux so the
  // OS spawn picks up the URL on cold-start. Beta/Alpha channels (and dev
  // builds by default) skip this so they don't fight Stable for the binding
  // on machines where multiple channels are installed.
  if (claimAsDefault) {
    if (process.defaultApp) {
      // Dev mode: we're running as `electron <flags> <app-path> <more-flags>`.
      // To make `open ade://...` re-launch the SAME dev process we must pass
      // all original argv to the OS-spawned process, not just `argv[1]` (which
      // in practice is usually a flag like `--remote-debugging-port=9222`,
      // not the app path — so passing only that gives you the bare Electron
      // splash screen instead of ADE). Strip any deeplink URLs that may
      // already be in argv (cold-start) so they don't get re-issued.
      const respawnArgs = process.argv
        .slice(1)
        .filter((arg): arg is string => typeof arg === "string" && !isAdeDeeplinkArg(arg));
      // npm exec / the dev launcher already pass an absolute path for the
      // app entry, so pass argv through unchanged — applying path.resolve to
      // non-flag args turns flag VALUES (e.g. `YES` after
      // `-ApplePersistenceIgnoreState`) into bogus paths.
      // Every scheme (`ade://` and `daex://`) goes to the same process.
      for (const scheme of ADE_DEEPLINK_SCHEMES) {
        app.setAsDefaultProtocolClient(
          scheme,
          process.execPath,
          respawnArgs,
        );
        log("deeplink.scheme_claimed", {
          scheme,
          mode: "dev",
          respawnArgs,
        });
      }
    } else {
      for (const scheme of ADE_DEEPLINK_SCHEMES) {
        app.setAsDefaultProtocolClient(scheme);
        log("deeplink.scheme_claimed", { scheme, mode: "packaged" });
      }
    }
  } else {
    for (const scheme of ADE_DEEPLINK_SCHEMES) log("deeplink.scheme_skipped", { scheme });
  }

  const coldStartDeeplinkArgs = process.argv.slice(1).filter(isAdeDeeplinkArg);

  // Single-instance lock: a second invocation routes through `second-instance`
  // instead of starting a fresh Electron process. requestSingleInstanceLock()
  // hands this launch's argv (and so any deeplink) to the holder before it
  // returns false, so a loser has nothing left to do: it exits here, before any
  // boot work. That includes an update relaunch. On Windows the installer can
  // start that relaunch before the old copy has released the lock; the lock
  // loser then exits like any other. A retry that lets it boot instead is a
  // separate change that needs a real Windows update test.
  const acquired = app.requestSingleInstanceLock();
  if (!acquired) {
    const shouldForwardToLockHolder = claimAsDefault || coldStartDeeplinkArgs.length > 0;
    log("deeplink.single_instance.lock_lost", {
      claimAsDefault,
      deeplinkArgCount: coldStartDeeplinkArgs.length,
      shouldForwardToLockHolder,
      pendingInstallUpdate: options.hasPendingInstallUpdate?.() === true,
    });
    if (!shouldForwardToLockHolder) options.onLockLostWithoutForward?.();
    // app.quit() is a request, not a stop: ADE's trace has the boot's window
    // load running in a lock loser that had called it (ADE-DESKTOP-1T).
    // app.exit() is synchronous, so nothing after this line runs and no
    // window, service or bridge starts.
    options.flushLog?.();
    app.exit(0);
    return;
  }

  // Buffer URLs received before whenReady so they aren't dropped.
  const pendingUrls: string[] = [];
  let ready = false;

  const consume = (url: string, source: string) => {
    if (!url) return;
    if (!ready) {
      pendingUrls.push(url);
      log("deeplink.buffered", { url: deeplinkForLog(url), source });
      return;
    }
    handleDeeplinkUrl(url, source, dispatch, log);
  };

  // macOS: cold-start URL arrives via `open-url`. Hot-state URLs do too.
  app.on("open-url", (event, url) => {
    event.preventDefault();
    consume(url, "open-url");
  });

  // Windows / Linux: second invocation passes argv. The OS spawn launches a
  // second process; the lock holder receives `second-instance` with that argv.
  app.on("second-instance", (_event, argv) => {
    // Focus an existing window first so the user sees the action visually: a
    // project window, else one already on screen (the startup recovery
    // screen). Never a hidden helper window (the quick prompt pop-up, a cloud
    // phone's offscreen view): showing it here would bypass its owner.
    const focusable = liveProjectWindows()[0]
      ?? BrowserWindow.getAllWindows().find((win) => !win.isDestroyed() && win.isVisible());
    if (focusable) {
      if (focusable.isMinimized()) focusable.restore();
      focusable.show();
      focusable.focus();
    }
    for (const arg of argv) {
      if (isAdeDeeplinkArg(arg)) consume(arg, "second-instance");
    }
  });

  // Pick up any URL embedded in this process's own argv (Windows cold-start).
  for (const arg of coldStartDeeplinkArgs) {
    pendingUrls.push(arg);
  }

  // Flush buffer once the app is ready. Use `whenReady()` rather than
  // `app.on('ready')` so we don't re-fire after activate.
  void app.whenReady().then(() => {
    ready = true;
    const buffered = pendingUrls.splice(0);
    for (const url of buffered) {
      handleDeeplinkUrl(url, "buffered", dispatch, log);
    }
  });
}

/**
 * A deeplink as the log may keep it. An ADE Cloud invite's code is left out
 * (`ade://invite/<redacted>`), as everywhere else ADE logs an invite.
 */
const INVITE_LINK_CODE = new RegExp(`^(\\s*${ADE_DEEPLINK_SCHEME_SOURCE}:\\/*invite\\/)[^?#]*`, "i");

function deeplinkForLog(rawUrl: string): string {
  return rawUrl.replace(INVITE_LINK_CODE, "$1<redacted>");
}

/**
 * Parse + dispatch a single URL. Exposed so callers (e.g., `ade open` CLI
 * subcommand routing through RPC) can reuse the exact mapping.
 */
export function handleDeeplinkUrl(
  rawUrl: string,
  source: string,
  dispatch: DeeplinkDispatcher,
  log: (event: string, fields: Record<string, unknown>) => void = () => {},
): void {
  const parsed = parseDeeplink(rawUrl);
  const url = deeplinkForLog(rawUrl);
  if (!parsed.ok) {
    log("deeplink.parse_failed", {
      url,
      source,
      error: parsed.error,
    });
    return;
  }
  if (parsed.target.kind === "open") {
    // An `open` link runs only when a person clicks it in a chat. From outside
    // (a web page, another app, `ade open`) it does nothing.
    log("deeplink.refused", { url, source, kind: parsed.target.kind });
    return;
  }
  const navigationTarget = deeplinkToNavigationTarget(parsed.target);
  log("deeplink.dispatch", { url, source, kind: navigationTarget.kind });
  void Promise.resolve(
    dispatch({
      target: navigationTarget,
      source: `deeplink:${source}`,
    }),
  ).catch((err: unknown) => {
    log("deeplink.dispatch_failed", {
      url,
      source,
      error: err instanceof Error ? err.message : String(err),
    });
  });
}

// Re-exported from the shared deeplinks module so both this main-process handler
// and in-app renderer callers dispatch through the same pure mapping.
export { deeplinkToNavigationTarget };

/** Reference helper: the IPC channel used to broadcast the navigation event. */
export const DEEPLINK_NAVIGATE_IPC = IPC.appNavigate;
