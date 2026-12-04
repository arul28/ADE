import { accountDeviceSettingKey } from "./accountSettingsScope";

/**
 * Settings each computer keeps its own copy of, which a person can share.
 *
 * The account row `share.<group>` lists the computers that share a group. A
 * person's change on one of them is also written to the others' own rows
 * (`device.<id>.<key>`), which their apps already follow. A group starts with
 * nobody in it, so nothing is shared until someone ticks a computer.
 */
export const SHARED_SETTING_GROUPS = {
  look: [
    "appearance.theme",
    "appearance.schedule",
    "appearance.background",
    "appearance.backgroundStyle",
    "appearance.interfaceFont",
    "appearance.codeFont",
    "appearance.reduceMotion",
  ],
  shortcuts: ["keyboard.shortcuts"],
  topbar: ["topBar.linear", "topBar.github", "topBar.jira"],
  capture: ["captureGesture.enabled"],
  apple: [
    "apple.realisticBody",
    "apple.recordingOverlays.tapRings",
    "apple.recordingOverlays.keyBadges",
    "apple.autoRecordAgentInput",
    "apple.remoteBitrateKbpsCap",
    "apple.recordingsWarnBytes",
  ],
} as const satisfies Record<string, readonly string[]>;

export type SharedSettingGroup = keyof typeof SHARED_SETTING_GROUPS;

/** This computer's shortcuts: the list of the ones that differ from the defaults. */
export const SHORTCUTS_SETTING_KEY = "keyboard.shortcuts";

const GROUP_BY_KEY = new Map<string, SharedSettingGroup>(
  (Object.keys(SHARED_SETTING_GROUPS) as SharedSettingGroup[]).flatMap((group) =>
    SHARED_SETTING_GROUPS[group].map((key) => [key, group] as const)),
);

export function sharedSettingGroup(key: string): SharedSettingGroup | null {
  return GROUP_BY_KEY.get(key) ?? null;
}

export function sharedSettingRowKey(group: SharedSettingGroup): string {
  return `share.${group}`;
}

/** The computers in a `share.<group>` row. Anything that can't be a computer's id is left out. */
export function readSharingComputers(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids = value.filter((id): id is string => typeof id === "string" && accountDeviceSettingKey(id, "x") !== null);
  return [...new Set(ids.map((id) => id.trim()))].sort();
}

/** The other computers a change on `deviceId` also goes to. */
export function computersSharingWith(value: unknown, deviceId: string | null): string[] {
  const computers = readSharingComputers(value);
  return deviceId && computers.includes(deviceId) ? computers.filter((id) => id !== deviceId) : [];
}
