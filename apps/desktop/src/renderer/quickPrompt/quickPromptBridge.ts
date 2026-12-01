import type {
  QuickPromptBoxResult,
  QuickPromptContext,
  QuickPromptFile,
  QuickPromptOpenRef,
  QuickPromptSubmit,
} from "../../shared/quickPrompt";

/** What `preload/quickPromptPreload.ts` gives the box. The box has no `window.ade`. */
export type QuickPromptBridge = {
  platform: string;
  getContext: () => Promise<QuickPromptContext>;
  submit: (submit: QuickPromptSubmit) => Promise<{ requestId: string }>;
  onResult: (cb: (result: QuickPromptBoxResult) => void) => () => void;
  open: (ref: QuickPromptOpenRef) => Promise<{ ok: boolean }>;
  pickFiles: () => Promise<{ files: QuickPromptFile[]; refused: string | null }>;
  hide: () => void;
  fit: (height: number) => void;
  onShown: (cb: () => void) => () => void;
};

declare global {
  interface Window {
    adeQuickPrompt?: QuickPromptBridge;
  }
}

export function quickPromptBridge(): QuickPromptBridge | null {
  return typeof window !== "undefined" ? window.adeQuickPrompt ?? null : null;
}
