/**
 * The DAEX Cloud Mac's screen as NoMac's own viewer page, embedded in the Mac
 * Desktop pane (`useCloudMacEmbed`, `CloudMacEmbedView`). The account server
 * signs the link (`POST /cloud/instances/:id/mac-view`); this checks it before
 * it goes in a frame and says when to ask for the next one.
 */

/** The only page the pane frames: NoMac's Mac viewer, over https, on its exact origin. */
export const NOMAC_VIEW_ORIGIN = "https://nomac.app";
const NOMAC_VIEW_PATH = "/mac/view/";

/** Ask for the next link this long before the current one ends. */
export const CLOUD_MAC_EMBED_REFRESH_LEAD_MS = 60_000;
/** Never ask again sooner than this, so a link that ends at once can't spin the account server. */
export const CLOUD_MAC_EMBED_REFRESH_MIN_MS = 15_000;

/**
 * True for `https://nomac.app/mac/view/...` alone: parsed, never matched by
 * prefix, so `https://nomac.app.evil.example/mac/view/` or a `javascript:`
 * link never reaches the frame.
 */
export function isNoMacViewUrl(url: unknown): url is string {
  if (typeof url !== "string" || !url) return false;
  try {
    const parsed = new URL(url);
    return parsed.origin === NOMAC_VIEW_ORIGIN
      && parsed.username === ""
      && parsed.password === ""
      && parsed.pathname.startsWith(NOMAC_VIEW_PATH)
      && parsed.pathname.length > NOMAC_VIEW_PATH.length;
  } catch {
    return false;
  }
}

/** How long to wait before asking for the next link: a minute before it ends, never sooner than the floor. */
export function cloudMacEmbedRefreshDelay(expiresAt: number, now: number): number {
  if (!Number.isFinite(expiresAt)) return CLOUD_MAC_EMBED_REFRESH_MIN_MS;
  return Math.max(CLOUD_MAC_EMBED_REFRESH_MIN_MS, expiresAt - now - CLOUD_MAC_EMBED_REFRESH_LEAD_MS);
}

/** The sentence for a link that came back but isn't NoMac's viewer. */
export const CLOUD_MAC_EMBED_BAD_LINK = "The Mac's screen link didn't look right, so it wasn't opened. Try again.";
