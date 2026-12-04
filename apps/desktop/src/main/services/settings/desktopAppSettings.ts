import type { DesktopAppSettingsPort } from "../../../shared/desktopAppSettings";
import type { QuickPromptSettings, QuickPromptSettingsPatch, QuickPromptStatus } from "../../../shared/quickPrompt";
import { DEFAULT_AUTO_UPDATE_PREFERENCES, type AutoUpdatePreferences } from "../../../shared/types";
import {
  BUILT_IN_BROWSER_SETTINGS_DEFAULTS,
  type BuiltInBrowserSettings,
  type BuiltInBrowserSettingsPatch,
} from "../../../shared/types/builtInBrowser";

/** The settings this app holds itself, each through the service Settings uses. */
export function createDesktopAppSettings(deps: {
  browser: {
    getBrowserSettings(): BuiltInBrowserSettings;
    updateBrowserSettings(patch: BuiltInBrowserSettingsPatch): Promise<BuiltInBrowserSettings>;
  };
  /** Built after the bridge starts, so each is read per call. */
  updates(): { getPreferences(): AutoUpdatePreferences; setPreferences(next: unknown): AutoUpdatePreferences } | null;
  quit(): { asksBeforeQuit(): boolean; setAskBeforeQuit(ask: boolean): boolean } | null;
  quickPrompt(): { settings(): QuickPromptSettings; setSettings(patch: QuickPromptSettingsPatch): QuickPromptStatus } | null;
}): DesktopAppSettingsPort {
  const ready = <T>(service: T | null): T => {
    if (!service) throw new Error("The app is still starting. Try again in a moment.");
    return service;
  };
  const keyTaken = (status: QuickPromptStatus): void => {
    if (status.refusedAccelerator) throw new Error(`Another app uses ${status.refusedAccelerator}. Pick a different key.`);
  };
  return {
    async get(setting) {
      switch (setting) {
        case "browser.tabLimit": return deps.browser.getBrowserSettings().tabLimit;
        case "browser.downloadDir": return deps.browser.getBrowserSettings().downloadDir;
        case "browser.searchEngine": return deps.browser.getBrowserSettings().searchEngine;
        case "updates.automatic": return ready(deps.updates()).getPreferences().automaticInstall;
        case "updates.onlyWhenIdle": return ready(deps.updates()).getPreferences().onlyWhenIdle;
        case "quit.ask": return ready(deps.quit()).asksBeforeQuit();
        case "quickPrompt.enabled": return ready(deps.quickPrompt()).settings().enabled;
        case "quickPrompt.key": return ready(deps.quickPrompt()).settings().accelerator;
      }
    },
    async set(setting, value) {
      const browser = BUILT_IN_BROWSER_SETTINGS_DEFAULTS;
      const updates = DEFAULT_AUTO_UPDATE_PREFERENCES;
      const text = typeof value === "string" ? value : null;
      const on = (fallback: boolean): boolean => typeof value === "boolean" ? value : fallback;
      switch (setting) {
        case "browser.tabLimit":
          await deps.browser.updateBrowserSettings({ tabLimit: typeof value === "number" ? value : browser.tabLimit });
          return;
        case "browser.downloadDir":
          await deps.browser.updateBrowserSettings({ downloadDir: text });
          return;
        case "browser.searchEngine":
          await deps.browser.updateBrowserSettings({ searchEngine: (text ?? browser.searchEngine) as BuiltInBrowserSettings["searchEngine"] });
          return;
        case "updates.automatic":
        case "updates.onlyWhenIdle": {
          const service = ready(deps.updates());
          const field = setting === "updates.automatic" ? "automaticInstall" : "onlyWhenIdle";
          service.setPreferences({ ...service.getPreferences(), [field]: on(updates[field]) });
          return;
        }
        case "quit.ask":
          ready(deps.quit()).setAskBeforeQuit(on(true));
          return;
        case "quickPrompt.enabled": {
          const service = ready(deps.quickPrompt());
          if (value === true && !service.settings().accelerator) throw new Error("Pick a key for the quick prompt first.");
          keyTaken(service.setSettings({ enabled: on(false) }));
          return;
        }
        case "quickPrompt.key":
          keyTaken(ready(deps.quickPrompt()).setSettings({ accelerator: text }));
          return;
      }
    },
  };
}
