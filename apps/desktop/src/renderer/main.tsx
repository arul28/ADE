import { QUICK_PROMPT_ROUTE_HASH } from "../shared/quickPromptRoute";

// Launch timing (`ade:boot:*`, see `markBoot`): the entry chunk runs.
try { performance.mark("ade:boot:entry"); } catch { /* diagnostics only */ }

/**
 * Outside Electron (a Vite-only preview) the browser mock stubs \`window.ade\`
 * before any app module runs. Inside Electron the preload has already set it,
 * and the mock (about 300 KB) is never loaded: it used to be part of every
 * launch. The test is the mock's own: a real preload has \`sync.getStatus\`.
 */
const w = window as unknown as { ade?: { sync?: { getStatus?: unknown } }; __adeBrowserMock?: unknown; adeQuickPrompt?: unknown };
const hasElectronPreload = Boolean(w.ade && !w.__adeBrowserMock && typeof w.ade.sync?.getStatus === "function");
void (async () => {
  // The quick prompt box (its own small preload, no `window.ade`): it loads
  // the box and none of the app.
  if (window.location.hash.startsWith(QUICK_PROMPT_ROUTE_HASH) && w.adeQuickPrompt) {
    await import("./quickPrompt/quickPromptBoot");
    return;
  }
  if (!hasElectronPreload) await import("./browserMock");
  try { performance.mark("ade:boot:boot-import"); } catch { /* diagnostics only */ }
  await import("./rendererBoot");
})();

export {};
