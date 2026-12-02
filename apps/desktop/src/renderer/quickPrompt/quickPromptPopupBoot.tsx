/**
 * The quick prompt pop-up's startup (`main.tsx` picks it for the pop-up's
 * route). The same page, preload and styles as a DAEX window, without the app
 * shell: only what the Work new-chat box needs to draw and run.
 */
import { createRoot } from "react-dom/client";
import "../index.css";
import { RendererErrorBoundary } from "../components/app/RendererErrorBoundary";
import { rendererPlatformAttribute } from "../lib/platform";
import { installCaretRest } from "../lib/caretRest";
import { injectFontFaces } from "../lib/fontFaces";
import { preferComposerMenusBelow } from "../lib/composerMenuSide";
import { QuickPromptPopupApp } from "./QuickPromptPopup";

document.documentElement.dataset.adePlatform = rendererPlatformAttribute();
// The window is see-through: only the box draws.
document.documentElement.dataset.quickPrompt = "true";
document.documentElement.style.background = "transparent";
document.body.style.background = "transparent";
// The page is the window: the box's layout fills it.
for (const el of [document.documentElement, document.body, document.getElementById("root")]) {
  if (el) el.style.height = "100%";
}
document.body.style.overflow = "hidden";
injectFontFaces();
installCaretRest();
// The box sits at the top of the window: its menus open below it.
preferComposerMenusBelow();

createRoot(document.getElementById("root")!).render(
  <RendererErrorBoundary>
    <QuickPromptPopupApp />
  </RendererErrorBoundary>,
);
