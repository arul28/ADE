/**
 * `providerMetadata` key on the card that asks before an agent changes a
 * protected setting or removes a lane template. The answer is the permission,
 * so only the person may give it (`isUserOnlyConsentCard`).
 */
export const SETTING_CHANGE_REQUEST_METADATA_KEY = "settingChangeRequest" as const;
