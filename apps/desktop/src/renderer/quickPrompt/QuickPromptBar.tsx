import { useState } from "react";
import { Camera, CircleNotch } from "@phosphor-icons/react";
import { QUICK_PROMPT_COPY } from "../../shared/quickPrompt";
import { showToast } from "../components/app/toast/toastStore";
import { cn } from "../components/ui/cn";
import { SmartTooltip } from "../components/ui/SmartTooltip";
import { QuickPromptProjectMenu } from "./QuickPromptProjectMenu";

/** An opaque plate: the window is see-through, and what is behind it can be anything. */
const PLATE = "pointer-events-auto flex min-w-0 items-center gap-0.5 rounded-full border border-fg/[0.1] bg-card p-1 shadow-[0_10px_28px_-14px_rgba(0,0,0,0.6)]";

/** macOS shows its permission prompt after the screenshot call has answered. */
const PERMISSION_PROMPT_MS = 3_000;

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * The screen without this pop-up, as a file. The page draws nothing for the
 * moment of the picture (the window is see-through); opacity and not a hide,
 * so the window and the box keep the keyboard.
 */
async function screenshotFile(): Promise<File | null> {
  const bridge = window.ade.quickPrompt?.popup;
  if (!bridge) return null;
  const root = document.documentElement;
  // macOS's own permission prompt takes the keyboard: not a click elsewhere.
  bridge.hold(true);
  root.style.opacity = "0";
  let holdMs = 0;
  try {
    await nextFrame();
    await nextFrame();
    // The compositor shows the blank frame a moment after the page drew it.
    await new Promise((resolve) => window.setTimeout(resolve, 80));
    const shot = await bridge.screenshot();
    if (shot.ok) return new File([new Uint8Array(shot.png)], shot.filename, { type: "image/png" });
    if (shot.reason === "permission") {
      holdMs = PERMISSION_PROMPT_MS;
      showToast({
        id: "quick-prompt-screenshot",
        tone: "warning",
        title: QUICK_PROMPT_COPY.screenshotPermission,
        message: QUICK_PROMPT_COPY.screenshotPermissionHint,
        durationMs: 0,
        actions: [{
          label: QUICK_PROMPT_COPY.screenshotOpenSettings,
          onClick: () => void window.ade.app.openSystemSettingsPane("macos-screen-recording"),
        }],
      });
    } else {
      showToast({ id: "quick-prompt-screenshot", tone: "error", title: QUICK_PROMPT_COPY.screenshotFailed });
    }
    return null;
  } catch {
    showToast({ id: "quick-prompt-screenshot", tone: "error", title: QUICK_PROMPT_COPY.screenshotFailed });
    return null;
  } finally {
    root.style.opacity = "";
    window.setTimeout(() => bridge.hold(false), holdMs);
  }
}

/** The bar over the box: the project, and a picture of the screen. */
export function QuickPromptBar({
  onScreenshot,
  onMenuClosed,
  onPicking,
}: {
  /** Attaches the picture to the box it was taken for, false when that is gone; null while there is none. */
  onScreenshot: ((file: File) => boolean) | null;
  onMenuClosed: () => void;
  onPicking: (picking: boolean) => void;
}) {
  const [capturing, setCapturing] = useState(false);
  const capture = () => {
    if (capturing || !onScreenshot) return;
    setCapturing(true);
    void screenshotFile()
      .then((file) => {
        if (file && !onScreenshot(file)) showToast({ id: "quick-prompt-screenshot", tone: "error", title: QUICK_PROMPT_COPY.screenshotFailed });
      })
      .finally(() => setCapturing(false));
  };
  return (
    <div className="pointer-events-none flex shrink-0 justify-center px-6 pt-3" data-quick-prompt-bar="">
      <div className="flex w-full max-w-[680px] items-center justify-between gap-3 px-[11px]">
        <div className={PLATE} data-quick-prompt-solid="">
          <QuickPromptProjectMenu onClosed={onMenuClosed} onPicking={onPicking} />
        </div>
        <div className={cn(PLATE, "shrink-0")} data-quick-prompt-solid="">
          <SmartTooltip forceEnabled content={{ label: QUICK_PROMPT_COPY.screenshot, description: QUICK_PROMPT_COPY.screenshotHint }}>
            <button
              type="button"
              aria-label={QUICK_PROMPT_COPY.screenshot}
              disabled={capturing || !onScreenshot}
              onClick={capture}
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-muted-fg transition-colors hover:bg-fg/[0.07] hover:text-fg disabled:opacity-40"
            >
              {capturing ? <CircleNotch size={14} className="animate-spin" aria-hidden /> : <Camera size={15} aria-hidden />}
            </button>
          </SmartTooltip>
        </div>
      </div>
    </div>
  );
}
