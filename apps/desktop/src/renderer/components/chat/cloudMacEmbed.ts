import type { MacDesktopDisplay } from "../../../shared/types/macDesktop";

/**
 * The DAEX Cloud Mac's screen as NoMac's own viewer page, embedded in the Mac
 * Desktop pane (`useCloudMacEmbed`, `CloudMacEmbedView`). The account server
 * signs the link (`POST /cloud/instances/:id/mac-view`); `isNoMacViewUrl`
 * (`shared/cloudMac.ts`) checks it before it goes in a frame.
 */

/** Ask for the next link this long before the current one ends. */
export const CLOUD_MAC_EMBED_REFRESH_LEAD_MS = 60_000;
/** Never ask again sooner than this, so a link that ends at once can't spin the account server. */
export const CLOUD_MAC_EMBED_REFRESH_MIN_MS = 15_000;

/**
 * NoMac streams the Mac's main screen, so its viewer shows the lane's apps only
 * when the lane's display is that screen. The main screen is the one at (0, 0)
 * on macOS's display plane. A Cloud Mac on an older DAEX keeps the lane on a
 * second display beside it, which only the pane's own video shows. (The host
 * reports `mode: "virtual"` for both.)
 */
export function isMacMainDisplay(display: Pick<MacDesktopDisplay, "origin"> | null): boolean {
  return display?.origin?.x === 0 && display.origin.y === 0;
}

/** How long to wait before asking for the next link: a minute before it ends, never sooner than the floor. */
export function cloudMacEmbedRefreshDelay(expiresAt: number, now: number): number {
  if (!Number.isFinite(expiresAt)) return CLOUD_MAC_EMBED_REFRESH_MIN_MS;
  return Math.max(CLOUD_MAC_EMBED_REFRESH_MIN_MS, expiresAt - now - CLOUD_MAC_EMBED_REFRESH_LEAD_MS);
}

/** The sentence for a link that came back but isn't NoMac's viewer. */
export const CLOUD_MAC_EMBED_BAD_LINK = "The Mac's screen link didn't look right, so it wasn't opened. Try again.";
