/**
 * Provider behavior DAEX sets per machine, from each provider's Settings ›
 * Providers page (the machine picked at the top of the page).
 *
 * These change how a provider DAEX launches behaves on that machine, so they
 * live on the machine (`~/.ade/provider-machine-settings.json`), are read by
 * that machine's brain at launch, and are reached from another machine by its
 * pin. They are not account-wide: a laptop and a desktop can choose apart.
 */

/** Pi's own `cacheWarming` values (`pi-coding-agent/docs/settings.md`). */
export type PiCacheWarmingMode = "off" | "streaming" | "idle";

export type ProviderMachineSettings = {
  /**
   * Claude Code deletes a session's transcript once it has been idle for
   * `cleanupPeriodDays` (30 by default). On: Claude runs DAEX starts carry a
   * retention long enough that they never delete. Default on.
   */
  claudeKeepChatHistory: boolean;
  /**
   * Off: Claude's EnterWorktree / ExitWorktree tools are taken away and an
   * Agent call asking for `isolation: "worktree"` is refused, so Claude works
   * in the DAEX lane. On: Claude's normal behavior. Default off.
   */
  claudeAllowOwnWorktrees: boolean;
  /**
   * Pi refreshes its prompt cache between messages too (`cacheWarming:
   * "idle"`), not only while a run goes. Null: never chosen in DAEX, so a
   * chat keeps what it did before (the person's own settings.json, else
   * refresh during runs only).
   */
  piCacheWarmBetweenMessages: boolean | null;
  /**
   * Copilot chats may make and edit images with Copilot's own image model
   * (`tools.imageGeneration`, on by default in Copilot's CLI). Each image
   * spends the account's AI credits. Default on.
   */
  copilotImageGeneration: boolean;
};

export const DEFAULT_PROVIDER_MACHINE_SETTINGS: ProviderMachineSettings = {
  claudeKeepChatHistory: true,
  claudeAllowOwnWorktrees: false,
  piCacheWarmBetweenMessages: null,
  copilotImageGeneration: true,
};

/** What Pi's own settings file says about cache warming, read on that machine. */
export type PiSettingsCacheWarming =
  | { state: "missing"; path: string }
  | { state: "unreadable"; path: string }
  | { state: "ok"; path: string; cacheWarming: PiCacheWarmingMode | null };

/** The page's read: DAEX's choices plus what Pi's file says, both from the page's machine. */
export type ProviderMachineSettingsSnapshot = {
  settings: ProviderMachineSettings;
  piSettingsFile: PiSettingsCacheWarming;
};

export type ProviderMachineSettingsUpdate = {
  patch: Partial<ProviderMachineSettings>;
  /**
   * Also write Pi's `cacheWarming` into the person's own settings.json, so Pi
   * terminals match. Only sent after the person confirmed it in the page.
   */
  writePiSettingsFile?: boolean;
};

export type ProviderMachineSettingsUpdateResult = ProviderMachineSettingsSnapshot & {
  /** Set when the Pi file write was asked for and did not happen; the DAEX setting still saved. */
  piSettingsFileError: string | null;
};

/** Claude's `cleanupPeriodDays` for a kept history: about a century, so nothing ages out. */
export const CLAUDE_KEEP_HISTORY_CLEANUP_DAYS = 36_500;

export function isPiCacheWarmingMode(value: unknown): value is PiCacheWarmingMode {
  return value === "off" || value === "streaming" || value === "idle";
}

/**
 * The mode a Pi chat runs with. Null leaves Pi's settings manager alone (the
 * worker's old rule then applies). Off between messages keeps a person's own
 * `"off"`: it is stricter than refresh-during-runs, never looser.
 */
export function piChatCacheWarmingMode(
  betweenMessages: boolean | null,
  fileValue: PiCacheWarmingMode | null,
): PiCacheWarmingMode | null {
  if (betweenMessages == null) return null;
  if (betweenMessages) return "idle";
  return fileValue === "off" ? "off" : "streaming";
}

/** The value written to Pi's settings.json for a choice. */
export function piSettingsFileCacheWarming(betweenMessages: boolean): PiCacheWarmingMode {
  return betweenMessages ? "idle" : "streaming";
}
