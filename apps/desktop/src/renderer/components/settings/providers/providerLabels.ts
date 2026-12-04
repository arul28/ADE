import { ACP_PROVIDER_METADATA } from "../../../../shared/acpProviderMetadata";
import { PROVIDER_DISPLAY_NAME } from "../../../../shared/providers";
import type { SettingsProviderId } from "./types";

/**
 * Lightweight provider ID -> display label lookup for Settings chrome and URL routing.
 *
 * Kept separate from `descriptors.tsx` so `SettingsPage` and `settingsTabContent`
 * do not pull `descriptors.tsx`, `ProviderLogos.tsx`, and `ModelPicker` (~440 KB)
 * onto Settings -> General before the user opens AI tools.
 */
export const SETTINGS_PROVIDER_LABELS: Readonly<Record<SettingsProviderId, string>> = {
  claude: "Claude Code",
  codex: "Codex CLI",
  cursor: "Cursor",
  droid: "Droid",
  copilot: "GitHub Copilot",
  muse: PROVIDER_DISPLAY_NAME.muse,
  pi: "Pi",
  opencode: "OpenCode",
  qwen: ACP_PROVIDER_METADATA.qwen.label,
  kimi: ACP_PROVIDER_METADATA.kimi.label,
  grok: ACP_PROVIDER_METADATA.grok.label,
  devin: ACP_PROVIDER_METADATA.devin.label,
  antigravity: ACP_PROVIDER_METADATA.antigravity.label,
};

export function isSettingsProviderId(id: string): id is SettingsProviderId {
  return Object.prototype.hasOwnProperty.call(SETTINGS_PROVIDER_LABELS, id);
}

export function settingsProviderLabel(id: string): string | null {
  return isSettingsProviderId(id) ? SETTINGS_PROVIDER_LABELS[id] : null;
}
