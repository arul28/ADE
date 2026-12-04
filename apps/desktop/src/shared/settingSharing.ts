import { accountDeviceSettingKey } from "./accountSettingsScope";

/**
 * Settings each computer keeps its own copy of, which a person can share.
 *
 * The account row `share.<group>` lists the sets of computers that share a
 * group. A person's change on one is also written to its set's other own rows
 * (`device.<id>.<key>`), which their apps already follow. It starts with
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

/**
 * The sets of computers in a `share.<group>` row, each sharing on its own: two
 * Macs and two PCs can each have their own shortcuts. A computer is in one set
 * at most, and anything that can't be a computer's id is left out.
 */
export function readSharingSets(value: unknown): string[][] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap((set: unknown) => {
    if (!Array.isArray(set)) return [];
    const ids = set
      .filter((id): id is string => typeof id === "string" && accountDeviceSettingKey(id, "x") !== null)
      .map((id) => id.trim())
      .filter((id) => !seen.has(id) && Boolean(seen.add(id)));
    return ids.length > 1 ? [ids.sort()] : [];
  });
}

/** The other computers a change on `deviceId` also goes to. */
export function computersSharingWith(value: unknown, deviceId: string | null): string[] {
  const set = readSharingSets(value).find((ids) => deviceId !== null && ids.includes(deviceId));
  return set?.filter((id) => id !== deviceId) ?? [];
}

/**
 * The row after `id` joins or leaves the set `here` is in. A computer that was
 * in another set moves; the ones it leaves keep sharing with each other.
 */
export function changeSharing(value: unknown, here: string, id: string, share: boolean): string[][] {
  const mine = [here, ...computersSharingWith(value, here)].filter((entry) => entry !== id);
  const others = readSharingSets(value).filter((set) => !set.includes(here)).map((set) => share ? set.filter((entry) => entry !== id) : set);
  return readSharingSets([share ? [...mine, id] : mine, ...others]);
}
