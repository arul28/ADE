import {
  DEFAULT_APPLE_AUTO_RECORD_AGENT_INPUT,
  DEFAULT_APPLE_KEY_BADGES,
  DEFAULT_APPLE_REALISTIC_BODY,
  DEFAULT_APPLE_RECORDINGS_WARN_BYTES,
  DEFAULT_APPLE_REMOTE_BITRATE_KBPS,
  DEFAULT_APPLE_TAP_RINGS,
} from "./appleDeviceSettings";
import { DEFAULT_ANDROID_DEVICE_PREFERENCES } from "./androidDevicePresentation";
import { CLOUD_DEFAULT_TIER_SETTING_KEY } from "./cloudTiers";
import { DEFAULT_CODEX_VOICE_PREFERENCES } from "./codexVoice";
import { DEFAULT_ZOOM } from "./displayZoom";
import { DEFAULT_THEME_ID } from "./theme/library";

/**
 * What a reset writes to a computer's own row (`device.<id>.<key>`). The app on
 * that computer follows rows, not missing ones: a missing row also means "never
 * saved", and that must not change how a computer looks.
 */
export const COMPUTER_SETTING_DEFAULTS: Readonly<Record<string, string | number | boolean>> = {
  "appearance.theme": DEFAULT_THEME_ID,
  "appearance.schedule": "off",
  "appearance.background": "shuffle",
  "appearance.interfaceFont": "geist",
  "appearance.codeFont": "jetbrains",
  "appearance.reduceMotion": false,
  "appearance.focusGridMaxChats": 0,
  "appearance.zoom": DEFAULT_ZOOM,
  "appearance.terminalFontSize": 13,
  "appearance.terminalLineHeight": 1.25,
  "appearance.terminalScrollback": 10_000,
  "captureGesture.enabled": true,
  "topBar.linear": true,
  "topBar.github": true,
  "topBar.jira": true,
  "apple.realisticBody": DEFAULT_APPLE_REALISTIC_BODY,
  "apple.recordingOverlays.tapRings": DEFAULT_APPLE_TAP_RINGS,
  "apple.recordingOverlays.keyBadges": DEFAULT_APPLE_KEY_BADGES,
  "apple.autoRecordAgentInput": DEFAULT_APPLE_AUTO_RECORD_AGENT_INPUT,
  "apple.remoteBitrateKbpsCap": DEFAULT_APPLE_REMOTE_BITRATE_KBPS,
  "apple.recordingsWarnBytes": DEFAULT_APPLE_RECORDINGS_WARN_BYTES,
  "android.realisticBody": DEFAULT_ANDROID_DEVICE_PREFERENCES.realisticBody,
};

/**
 * The same, for settings every computer follows (`home.in === "account"`), by
 * account key. A key that isn't here is read from the account each time it is
 * used, so a reset removes its row.
 */
export const ACCOUNT_SETTING_DEFAULTS: Readonly<Record<string, unknown>> = {
  chatFontSizePx: 14,
  chatTranscriptDensity: "comfortable",
  chatChromeTint: "colored",
  chatUserBubbleFill: "gradient",
  chatShellGeometry: "default",
  codeBlockCopyButtonPosition: "top",
  chatUserMinimapEnabled: true,
  promptStashButtonEnabled: true,
  promptClipboardCopyEnabled: false,
  voiceInputEnabled: true,
  codexVoice: DEFAULT_CODEX_VOICE_PREFERENCES,
  [CLOUD_DEFAULT_TIER_SETTING_KEY]: "small",
  agentTurnCompletionSound: "off",
};
