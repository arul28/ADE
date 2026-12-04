import type { DesktopAppSettingsPort } from "../../../shared/desktopAppSettings";
import { defaultNotchSettings, type NotchEventKind, type NotchSettings, type NotchSettingsPatch, type NotchStatus } from "../../../shared/notch";
import type { QuickPromptSettings, QuickPromptSettingsPatch, QuickPromptStatus } from "../../../shared/quickPrompt";
import { DEFAULT_AUTO_UPDATE_PREFERENCES, type AutoUpdatePreferences } from "../../../shared/types";
import {
  BUILT_IN_BROWSER_SETTINGS_DEFAULTS,
  type BuiltInBrowserSettings,
  type BuiltInBrowserSettingsPatch,
} from "../../../shared/types/builtInBrowser";

const NOTCH_EVENT: Readonly<Record<string, NotchEventKind>> = {
  "notch.needsYou": "needs_you",
  "notch.done": "done",
  "notch.failed": "failed",
  "notch.settled": "settled",
};

/** The settings this app holds itself, each through the service Settings uses. */
export function createDesktopAppSettings(deps: {
  browser: {
    getBrowserSettings(): BuiltInBrowserSettings;
    updateBrowserSettings(patch: BuiltInBrowserSettingsPatch): Promise<BuiltInBrowserSettings>;
  };
  /** Built after the bridge starts, so each is read per call. */
  updates(): { getPreferences(): AutoUpdatePreferences; setPreferences(next: unknown): AutoUpdatePreferences } | null;
  quit(): { asksBeforeQuit(): boolean; setAskBeforeQuit(ask: boolean): boolean } | null;
  notch(): { settings(): NotchSettings; setSettings(patch: NotchSettingsPatch): NotchStatus } | null;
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
        case "notch.peeks": return ready(deps.notch()).settings().peeks;
        case "notch.needsYou":
        case "notch.done":
        case "notch.failed":
        case "notch.settled": return ready(deps.notch()).settings().events[NOTCH_EVENT[setting]!];
        case "notch.seconds": return ready(deps.notch()).settings().seconds;
        case "notch.sound": return ready(deps.notch()).settings().sound;
        case "notch.quickPrompt": return ready(deps.notch()).settings().quickPrompt;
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
        case "notch.peeks":
          ready(deps.notch()).setSettings({ peeks: on(true) });
          return;
        case "notch.needsYou":
        case "notch.done":
        case "notch.failed":
        case "notch.settled":
          ready(deps.notch()).setSettings({ events: { [NOTCH_EVENT[setting]!]: on(true) } });
          return;
        case "notch.seconds":
          ready(deps.notch()).setSettings({ seconds: typeof value === "number" ? value : defaultNotchSettings(true).seconds });
          return;
        case "notch.sound":
          ready(deps.notch()).setSettings({ sound: on(false) });
          return;
        case "notch.quickPrompt":
          ready(deps.notch()).setSettings({ quickPrompt: on(true) });
          return;
      }
    },
  };
}
