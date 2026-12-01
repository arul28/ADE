import type { QuickPromptBridge } from "../../shared/quickPrompt";

declare global {
  interface Window {
    /** The box's own preload (`preload/quickPromptPreload.ts`). The box has no `window.ade`. */
    adeQuickPrompt?: QuickPromptBridge;
  }
}

export function quickPromptBridge(): QuickPromptBridge | null {
  return typeof window !== "undefined" ? window.adeQuickPrompt ?? null : null;
}
