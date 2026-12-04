import { ACCOUNT_SCOPE_ALL, accountDeviceSettingKey } from "./accountSettingsScope";

/** One row of the account settings store. */
export type SettingPlace = { scope: string; key: string };

/**
 * Where one setting may be saved for a project on a computer. The first place
 * that holds a value wins: this project on this computer, this project, this
 * computer, everywhere.
 */
export function settingPlaces(key: string, at: { repoScopes: readonly string[]; deviceId: string | null }): SettingPlace[] {
  const here = accountDeviceSettingKey(at.deviceId, key);
  const keys = here ? [here, key] : [key];
  return [
    ...keys.flatMap((row) => at.repoScopes.map((scope) => ({ scope, key: row }))),
    ...keys.map((row) => ({ scope: ACCOUNT_SCOPE_ALL, key: row })),
  ];
}
