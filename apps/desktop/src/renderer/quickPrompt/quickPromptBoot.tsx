/**
 * The quick prompt box's own startup (`main.tsx` picks it for
 * `#/quick-prompt`). It loads none of the app: no app store, no project, no
 * runtime events. It paints the person's theme and the box, and nothing else.
 */
import { createRoot } from "react-dom/client";
import "../index.css";
import "./quickPrompt.css";
import geistVariableUrl from "../../../node_modules/geist/dist/fonts/geist-sans/Geist-Variable.woff2?url";
import { resolveTheme, resolveThemeById } from "../../shared/theme";
import {
  USER_PREFERENCES_STORAGE_KEY,
  effectiveThemeId,
  parseStoredAppearance,
  readSystemColorScheme,
} from "../state/appearanceStore";
import { applyAdeTheme } from "../theme/applyTheme";
import { installCaretRest } from "../lib/caretRest";
import { rendererPlatformAttribute } from "../lib/platform";
import { QuickPromptBox } from "./QuickPromptBox";

/** The theme the person picked, read from this computer's saved preferences. */
export function applyStoredTheme(): void {
  try {
    const raw = window.localStorage.getItem(USER_PREFERENCES_STORAGE_KEY);
    const stored = parseStoredAppearance(raw ? JSON.parse(raw) as Record<string, unknown> : {});
    const themeId = effectiveThemeId(stored.themeId, stored.themeFollowsSystem, readSystemColorScheme());
    applyAdeTheme(resolveTheme(resolveThemeById(themeId, stored.customThemes)));
  } catch {
    // An unreadable preference paints the stylesheet's default theme.
  }
}

const style = document.createElement("style");
style.textContent = `@font-face { font-family: 'Geist'; src: url('${geistVariableUrl}') format('woff2'); font-weight: 100 900; font-style: normal; font-display: swap; }`;
document.head.appendChild(style);
document.documentElement.dataset.adePlatform = rendererPlatformAttribute();
document.documentElement.dataset.quickPrompt = "";
applyStoredTheme();
// A focused text box blinks its caret; rest it when nothing is typed.
installCaretRest();

const root = document.getElementById("root");
if (root) createRoot(root).render(<QuickPromptBox onShown={applyStoredTheme} />);
