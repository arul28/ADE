import { desktopCapturer, nativeImage, screen, systemPreferences, type BrowserWindow } from "electron";
import type { QuickPromptScreenshot } from "../../../shared/quickPrompt";
import { LEGACY_MAX_CHAT_ATTACHMENT_BYTES } from "../../../shared/chatAttachmentLimits";
import type { Logger } from "../logging/logger";
import { fitPngToLimit } from "../capture/captureShotFit";

/** The picture's longest side: text on a full 5K screen still reads, and the encode stays quick. */
const MAX_SIDE_PX = 2_560;

/**
 * The screen the pop-up is on. The page blanks itself first (the window is
 * see-through), so the box is never in its own picture.
 *
 * On a Mac that does not let this app record the screen, the read below makes
 * macOS ask (its own one-time prompt), and the answer is `permission`: what it
 * returns then is only the wallpaper.
 */
export async function takeQuickPromptScreenshot(
  win: BrowserWindow,
  logger: Logger,
): Promise<QuickPromptScreenshot> {
  const startedAt = performance.now();
  const refused = process.platform === "darwin" && systemPreferences.getMediaAccessStatus("screen") !== "granted";
  try {
    const display = screen.getDisplayMatching(win.getBounds());
    const width = display.size.width * display.scaleFactor;
    const height = display.size.height * display.scaleFactor;
    const scale = Math.min(1, MAX_SIDE_PX / Math.max(width, height));
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: refused
        ? { width: 1, height: 1 }
        : { width: Math.round(width * scale), height: Math.round(height * scale) },
    });
    if (refused) return { ok: false, reason: "permission" };
    // Windows can leave `display_id` empty: then both lists are in the system's
    // order, and the person sees the picture before they send it.
    const displays = screen.getAllDisplays();
    const source = sources.find((entry) => entry.display_id === String(display.id))
      ?? (sources.length === displays.length && sources.every((entry) => !entry.display_id)
        ? sources[displays.findIndex((entry) => entry.id === display.id)]
        : undefined);
    const png = source && !source.thumbnail.isEmpty() ? source.thumbnail.toPNG() : null;
    const fitted = png
      ? fitPngToLimit(png, { fromBuffer: (bytes) => nativeImage.createFromBuffer(bytes) }, LEGACY_MAX_CHAT_ATTACHMENT_BYTES)
      : null;
    if (!fitted) {
      logger.warn("quick_prompt.screenshot_failed", { screens: sources.length, matched: source != null, empty: png == null });
      return { ok: false, reason: "failed" };
    }
    logger.info("quick_prompt.screenshot", { screens: sources.length, ms: Math.round(performance.now() - startedAt) });
    const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
    return { ok: true, png: fitted, filename: `screenshot-${stamp}.png` };
  } catch (error) {
    logger.warn("quick_prompt.screenshot_failed", { error: error instanceof Error ? error.message : String(error) });
    return { ok: false, reason: refused ? "permission" : "failed" };
  }
}
