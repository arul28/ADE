import { KEYBINDING_DEFINITIONS } from "./keybindings";
import { parseAdeThemeFile } from "./theme/validate";
import type { AdeTheme } from "./theme/types";
import type { KeybindingOverride } from "./types";

export const PORTABLE_SETTINGS_MAX_BYTES = 512 * 1024;
export const PORTABLE_SETTINGS_KIND = "daex.settings";
export const PORTABLE_SETTINGS_VERSION = 1;

export const PORTABLE_CATEGORIES = ["Appearance", "Layout", "Shortcuts", "Chat", "Notifications"] as const;
export type PortableCategory = typeof PORTABLE_CATEGORIES[number];
export type PortableClient = "desktop" | "web" | "ios" | "cli";

export type PortableValues = {
  "appearance.colorScheme": "system" | "light" | "dark";
  "appearance.theme": AdeTheme;
  "appearance.sansFont": "geist" | "system" | "geist-mono";
  "appearance.monoFont": "jetbrains" | "system" | "geist-mono";
  "appearance.reduceMotion": boolean;
  "layout.focusGridMaxChats": number | null;
  "shortcuts.overrides": KeybindingOverride[];
  "chat.fontSizePx": number;
  "chat.transcriptDensity": "compact" | "comfortable" | "spacious";
  "chat.minimapEnabled": boolean;
  "notifications.completionSound": "off" | "chime" | "ping" | "bell";
  "notifications.completionVolume": number;
  "notifications.quietWhenFocused": boolean;
};
export type PortableKey = keyof PortableValues;
export type PortableSettings = Partial<PortableValues>;

export const PORTABLE_EXCLUSIONS = [
  "Credentials, tokens, vault contents, and sign-ins",
  "Account plans, machine identities, marketplace trust, and approval grants",
  "Project paths, integrations, provider accounts, launcher profiles, and device notification permissions",
] as const;

function choices<T extends string>(...allowed: T[]) {
  return (value: unknown): T | undefined => typeof value === "string" && (allowed as string[]).includes(value) ? value as T : undefined;
}

function boolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function inRange(min: number, max: number, integer = false) {
  return (value: unknown): number | undefined => typeof value === "number" && Number.isFinite(value) &&
    value >= min && value <= max && (!integer || Number.isInteger(value)) ? value : undefined;
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function theme(value: unknown): AdeTheme | undefined {
  const parsed = parseAdeThemeFile(value);
  return parsed.ok ? parsed.theme : undefined;
}

function shortcuts(value: unknown): KeybindingOverride[] | undefined {
  if (!Array.isArray(value) || value.length > 200) return undefined;
  const seen = new Set<string>();
  const result: KeybindingOverride[] = [];
  for (const entry of value) {
    const row = object(entry);
    if (typeof row?.id !== "string" || typeof row.binding !== "string" || seen.has(row.id) ||
      !KEYBINDING_DEFINITIONS.some(({ id }) => id === row.id) || !row.binding || row.binding.length > 120 ||
      /[\x00-\x1f\x7f]/.test(row.binding)) return undefined;
    seen.add(row.id);
    result.push({ id: row.id, binding: row.binding });
  }
  return result;
}

type Field<Key extends PortableKey> = {
  label: string;
  category: PortableCategory;
  clients: readonly PortableClient[];
  accountKey?: string;
  parse: (value: unknown) => PortableValues[Key] | undefined;
};
const RENDERER = ["desktop", "web"] as const;
const ACCOUNT = ["desktop", "web", "cli"] as const;

export const PORTABLE_FIELDS: { [Key in PortableKey]: Field<Key> } = {
  "appearance.colorScheme": { label: "Color scheme", category: "Appearance", clients: [...RENDERER, "ios"], parse: choices("system", "light", "dark") },
  "appearance.theme": { label: "Theme", category: "Appearance", clients: RENDERER, parse: theme },
  "appearance.sansFont": { label: "Interface font", category: "Appearance", clients: RENDERER, parse: choices("geist", "system", "geist-mono") },
  "appearance.monoFont": { label: "Code font", category: "Appearance", clients: RENDERER, parse: choices("jetbrains", "system", "geist-mono") },
  "appearance.reduceMotion": { label: "Reduce motion", category: "Appearance", clients: RENDERER, parse: boolean },
  "layout.focusGridMaxChats": { label: "Chats per Focus grid", category: "Layout", clients: RENDERER, parse: (value) => value === null ? null : inRange(1, 6, true)(value) },
  "shortcuts.overrides": { label: "Keyboard overrides", category: "Shortcuts", clients: RENDERER, parse: shortcuts },
  "chat.fontSizePx": { label: "Chat font size", category: "Chat", clients: ACCOUNT, accountKey: "chatFontSizePx", parse: inRange(12, 24, true) },
  "chat.transcriptDensity": { label: "Transcript density", category: "Chat", clients: ACCOUNT, accountKey: "chatTranscriptDensity", parse: choices("compact", "comfortable", "spacious") },
  "chat.minimapEnabled": { label: "Chat minimap", category: "Chat", clients: ACCOUNT, accountKey: "chatUserMinimapEnabled", parse: boolean },
  "notifications.completionSound": { label: "Turn completion sound", category: "Notifications", clients: ACCOUNT, accountKey: "agentTurnCompletionSound", parse: choices("off", "chime", "ping", "bell") },
  "notifications.completionVolume": { label: "Turn completion volume", category: "Notifications", clients: ACCOUNT, accountKey: "agentTurnCompletionSoundVolume", parse: inRange(0, 1) },
  "notifications.quietWhenFocused": { label: "Quiet while focused", category: "Notifications", clients: ACCOUNT, accountKey: "agentTurnCompletionSoundQuietWhenFocused", parse: boolean },
};

export const PORTABLE_KEYS = Object.keys(PORTABLE_FIELDS) as PortableKey[];

export function setPortableField<Key extends PortableKey>(target: PortableSettings, key: Key, raw: unknown): boolean {
  const value = PORTABLE_FIELDS[key].parse(raw);
  if (value === undefined) return false;
  target[key] = value;
  return true;
}

export function parsePortableSettings(text: string, client: PortableClient) {
  if (new TextEncoder().encode(text).byteLength > PORTABLE_SETTINGS_MAX_BYTES) throw new Error("This settings file is too large.");
  let envelope: Record<string, unknown> | null;
  try {
    envelope = object(JSON.parse(text));
  } catch {
    throw new Error("This settings file is not valid JSON.");
  }
  if (envelope?.kind !== PORTABLE_SETTINGS_KIND || envelope.version !== PORTABLE_SETTINGS_VERSION) throw new Error("Unsupported settings file format or version.");
  const settings = object(envelope.settings);
  if (!settings) throw new Error("This file does not contain a settings object.");
  const values: PortableSettings = {};
  const unsupported: string[] = [];
  const invalid: PortableKey[] = [];
  for (const [rawKey, value] of Object.entries(settings)) {
    const key = rawKey as PortableKey;
    if (!Object.hasOwn(PORTABLE_FIELDS, key) || !PORTABLE_FIELDS[key].clients.includes(client)) unsupported.push(rawKey);
    else if (!setPortableField(values, key, value)) invalid.push(key);
  }
  return { values, unsupported, invalid };
}

export function serializePortableSettings(values: PortableSettings, client: PortableClient, keys: readonly PortableKey[] = PORTABLE_KEYS): string {
  const settings: PortableSettings = {};
  for (const key of keys) {
    if (PORTABLE_FIELDS[key].clients.includes(client)) setPortableField(settings, key, values[key]);
  }
  const serialized = `${JSON.stringify({ kind: PORTABLE_SETTINGS_KIND, version: PORTABLE_SETTINGS_VERSION, settings }, null, 2)}\n`;
  if (new TextEncoder().encode(serialized).byteLength > PORTABLE_SETTINGS_MAX_BYTES) throw new Error("The selected settings are too large to export.");
  return serialized;
}
