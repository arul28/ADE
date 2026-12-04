/**
 * Settings only the desktop app on a computer holds. The brain reads and
 * changes them over the desktop bridge, so `daex settings` reaches them too.
 *
 * Never add one that decides what agents may do in the browser: those are the
 * person's alone, and this socket answers any process that runs as them.
 */
export const DESKTOP_APP_SETTINGS = [
  "browser.tabLimit",
  "browser.downloadDir",
  "browser.searchEngine",
  "updates.automatic",
  "updates.onlyWhenIdle",
  "quit.ask",
  "quickPrompt.enabled",
  "quickPrompt.key",
  "notch.peeks",
  "notch.needsYou",
  "notch.done",
  "notch.failed",
  "notch.settled",
  "notch.seconds",
  "notch.sound",
  "notch.quickPrompt",
] as const;
export type DesktopAppSetting = (typeof DESKTOP_APP_SETTINGS)[number];
export type DesktopAppSettingValue = string | number | boolean | null;

export function isDesktopAppSetting(value: unknown): value is DesktopAppSetting {
  return (DESKTOP_APP_SETTINGS as readonly unknown[]).includes(value);
}

export type DesktopAppSettingsPort = {
  get(setting: DesktopAppSetting): Promise<DesktopAppSettingValue>;
  /** `undefined` puts the default back. */
  set(setting: DesktopAppSetting, value: DesktopAppSettingValue | undefined): Promise<void>;
};
