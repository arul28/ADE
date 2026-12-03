// Canonical per-provider permission vocabulary for the composer's model chip and
// the `@` model rows.
//
// A model chip carries a thinking level and a permission value. The permission
// value is the PROVIDER'S OWN word for the mode — Claude's `bypassPermissions`,
// Codex's `full-auto` preset, Droid's `auto-high` — not ADE's generic
// `AgentChatPermissionMode`. That is what lets the chip show "Bypass" for Claude
// and "Full auto" for OpenCode, matching the composer footer exactly.
//
// Pure: values + labels only, no rendering. The desktop footer, the chip
// and iOS all read one list, so a provider that adds a mode cannot drift.
//
// The send-time token may carry either a native value or one of the legacy
// generic values (`@model:…?perm=full-auto`) written before this module existed;
// `resolveModelPermissionValue` maps both onto the provider's native vocabulary,
// and `nativePermissionToCliMode` maps a native value back to the generic word
// the `ade chat create` / `ade chat handoff` flags accept.

import { CURSOR_AVAILABLE_MODE_IDS, formatCursorModeLabel } from "./cursorModes";
import { isProfileProvider, offersAutoInOpenCodeWords, offersConfigFilePermissionMode } from "./providerCapabilities";
import {
  AGENT_CHAT_DEVIN_CHAT_PERMISSION_MODE_VALUES,
  AGENT_CHAT_DEVIN_PERMISSION_MODE_DETAILS,
  AGENT_CHAT_DROID_PERMISSION_MODE_OPTIONS,
  AGENT_CHAT_MUSE_PERMISSION_MODE_DETAILS,
  AGENT_CHAT_MUSE_PERMISSION_MODE_VALUES,
  DEFAULT_MUSE_PERMISSION_MODE,
  droidPermissionModeFromLegacyPermissionMode,
  isAgentChatDevinPermissionMode,
  legacyPermissionModeFromDroidPermissionMode,
  type AgentChatAcpPermissionMode,
  type AgentChatDevinPermissionMode,
  type AgentChatDroidPermissionMode,
  type AgentChatMusePermissionMode,
  type AgentChatPermissionMode,
} from "./types/chat";

export type ModelPermissionOption = { value: string; label: string };

const CLAUDE_OPTIONS: ModelPermissionOption[] = [
  { value: "default", label: "Manual" },
  { value: "auto", label: "Auto" },
  { value: "acceptEdits", label: "Accept edits" },
  { value: "plan", label: "Plan mode" },
  { value: "bypassPermissions", label: "Bypass" },
];

const CODEX_OPTIONS: ModelPermissionOption[] = [
  { value: "default", label: "Default" },
  { value: "auto", label: "Auto" },
  { value: "edit", label: "Edit" },
  { value: "plan", label: "Plan" },
  { value: "full-auto", label: "Full auto" },
  { value: "config-toml", label: "Config" },
];

const OPENCODE_OPTIONS: ModelPermissionOption[] = [
  { value: "plan", label: "Plan" },
  { value: "edit", label: "Edit" },
  { value: "full-auto", label: "Full auto" },
  { value: "config-toml", label: "Config" },
];
const OPENCODE_OPTIONS_WITHOUT_CONFIG = OPENCODE_OPTIONS.filter((option) => option.value !== "config-toml");
/** Qwen, Kimi, Grok and Antigravity: OpenCode's words plus their own reviewer. */
const ACP_OPTIONS: ModelPermissionOption[] = [
  { value: "plan", label: "Plan" },
  { value: "edit", label: "Edit" },
  { value: "auto", label: "Auto" },
  { value: "full-auto", label: "Full auto" },
];

/**
 * Pi's four tiers, as the generic words its backend reads from `permissionMode`
 * (`piSdkToolPolicyForPermissionMode`): Read-only, Ask first (every bash, edit
 * and write asks), Edit access, Full access. Labels and order match the iPhone.
 */
export type PiPermissionMode = "plan" | "default" | "edit" | "full-auto";

export const PI_PERMISSION_MODE_LABELS: Record<PiPermissionMode, string> = {
  plan: "Read-only",
  default: "Ask first",
  edit: "Edit access",
  "full-auto": "Full access",
};

const PI_OPTIONS: ModelPermissionOption[] = (["plan", "default", "edit", "full-auto"] as const).map((value) => ({
  value,
  label: PI_PERMISSION_MODE_LABELS[value],
}));

/**
 * A generic word as the Pi tier it runs as. Pi's backend reads `auto` and
 * `config-toml` exactly like `default` (ask first), so they read back as it.
 */
export function piPermissionModeFromGeneric(mode: string | null | undefined): PiPermissionMode | undefined {
  if (mode === "plan" || mode === "default" || mode === "edit" || mode === "full-auto") return mode;
  if (mode === "auto" || mode === "config-toml") return "default";
  return undefined;
}

const CURSOR_OPTIONS: ModelPermissionOption[] = CURSOR_AVAILABLE_MODE_IDS.map((id) => ({
  value: id,
  label: formatCursorModeLabel(id),
}));

const DROID_OPTIONS: ModelPermissionOption[] = AGENT_CHAT_DROID_PERMISSION_MODE_OPTIONS.map((option) => ({
  value: option.value,
  label: option.label,
}));

const MUSE_OPTIONS: ModelPermissionOption[] = AGENT_CHAT_MUSE_PERMISSION_MODE_VALUES.map((value) => ({
  value,
  label: AGENT_CHAT_MUSE_PERMISSION_MODE_DETAILS[value].label,
}));

/**
 * ADE's generic launch word as a Muse approval mode. Same convention as Droid:
 * `default` is the provider's own default (`onRequest`), `edit` the cautious
 * editing tier. `config-toml` has no Muse meaning.
 */
export function musePermissionModeFromLegacyPermissionMode(
  mode: AgentChatPermissionMode | string | null | undefined,
): AgentChatMusePermissionMode | undefined {
  switch (mode) {
    case "plan": return "denyUnmatched";
    case "edit": return "promptUnmatched";
    case "default":
    case "auto":
      return "onRequest";
    case "full-auto": return "allowAll";
    default: return undefined;
  }
}

/** A Muse approval mode as ADE's generic word, for the `--permissions` flags. */
export function legacyPermissionModeFromMusePermissionMode(
  mode: AgentChatMusePermissionMode | string | null | undefined,
): AgentChatPermissionMode | undefined {
  switch (mode) {
    case "denyUnmatched": return "plan";
    case "promptUnmatched": return "edit";
    case "onRequest": return "default";
    case "allowAll": return "full-auto";
    default: return undefined;
  }
}

const DEVIN_OPTIONS: ModelPermissionOption[] = AGENT_CHAT_DEVIN_CHAT_PERMISSION_MODE_VALUES.map((value) => ({
  value,
  label: AGENT_CHAT_DEVIN_PERMISSION_MODE_DETAILS[value].label,
}));

/**
 * ADE's generic word as the Devin mode it has always run as. A chat sent the
 * generic word through the ACP ladder, where `default` (and a `config-toml`
 * that had no meaning) landed on accept-edits; a terminal sent `default` as
 * `--permission-mode normal`. So `default` reads per surface.
 */
export function devinPermissionModeFromLegacyPermissionMode(
  mode: AgentChatPermissionMode | string | null | undefined,
  surface: "chat" | "cli",
): AgentChatDevinPermissionMode | undefined {
  switch (mode) {
    case "plan": return "plan";
    case "edit": return "accept-edits";
    case "auto": return "smart";
    case "full-auto": return "bypass";
    case "default": return surface === "chat" ? "accept-edits" : "normal";
    case "config-toml": return surface === "chat" ? "accept-edits" : undefined;
    default: return undefined;
  }
}

/** A Devin chat's stored ACP ladder value as the Devin mode it ran as. */
export function devinPermissionModeFromAcpPermissionMode(
  mode: AgentChatAcpPermissionMode | string | null | undefined,
): AgentChatDevinPermissionMode | undefined {
  switch (mode) {
    case "plan": return "plan";
    case "default":
    case "auto-edit":
      return "accept-edits";
    case "auto": return "smart";
    case "yolo": return "bypass";
    default: return undefined;
  }
}

/**
 * A Devin mode as ADE's generic word, for the ladder, the `--permissions`
 * flags and older readers. Ask is read-only, so it reads as plan.
 */
export function legacyPermissionModeFromDevinPermissionMode(
  mode: AgentChatDevinPermissionMode | string | null | undefined,
): AgentChatPermissionMode | undefined {
  switch (mode) {
    case "plan":
    case "ask":
      return "plan";
    case "normal": return "default";
    case "accept-edits": return "edit";
    case "smart": return "auto";
    case "bypass": return "full-auto";
    default: return undefined;
  }
}

/**
 * The mode a Devin chat sets. Its ACP session has no `normal` (ask before
 * edits), which only the terminal has, so a chat given it takes read-only Ask
 * rather than the broader Code.
 */
export function devinChatPermissionMode(mode: AgentChatDevinPermissionMode): AgentChatDevinPermissionMode {
  return mode === "normal" ? "ask" : mode;
}

/** A Devin chat's or terminal's stored permission fields. */
export type DevinPermissionFields = {
  devinPermissionMode?: string | null;
  acpPermissionMode?: string | null;
  permissionMode?: string | null;
};

/**
 * The mode a Devin chat runs, read from whichever field is set in the order
 * the runtime reads them: its own mode, then the ACP ladder value it was saved
 * with, then the generic word, then Devin's own start mode (Code). The
 * permission ladder, the agent ceiling and the lane-share lock read this, so
 * the mode judged is always the mode run.
 */
export function devinChatModeFromFields(fields: DevinPermissionFields): AgentChatDevinPermissionMode {
  const own = isAgentChatDevinPermissionMode(fields.devinPermissionMode) ? fields.devinPermissionMode : null;
  return devinChatPermissionMode(
    own
    ?? devinPermissionModeFromAcpPermissionMode(fields.acpPermissionMode)
    ?? devinPermissionModeFromLegacyPermissionMode(fields.permissionMode, "chat")
    ?? "accept-edits",
  );
}

/**
 * The Devin mode a chat update sets, or null when the update leaves it to the
 * generic word (or unchanged). Its own mode wins (a Normal stored as the Ask
 * it runs as); an ACP value sent alone, by an older client, moves it too. The
 * agent ceiling judges this same value before the update applies it.
 */
export function devinModeFromUpdate(update: DevinPermissionFields): AgentChatDevinPermissionMode | null {
  if (isAgentChatDevinPermissionMode(update.devinPermissionMode)) {
    return devinChatPermissionMode(update.devinPermissionMode);
  }
  if (update.permissionMode === undefined && update.acpPermissionMode !== undefined) {
    return devinPermissionModeFromAcpPermissionMode(update.acpPermissionMode) ?? null;
  }
  return null;
}

/**
 * The mode a Devin terminal runs: its own mode, else the generic word as the
 * mode it always ran as. Null leaves Devin on its own configured default.
 */
export function devinTerminalModeFromFields(fields: DevinPermissionFields): AgentChatDevinPermissionMode | null {
  if (isAgentChatDevinPermissionMode(fields.devinPermissionMode)) return fields.devinPermissionMode;
  return devinPermissionModeFromLegacyPermissionMode(fields.permissionMode, "cli") ?? null;
}

/**
 * The OpenCode word that matches a Devin mode, kept beside it so every reader
 * of the shared ACP control (the composer ladder, handoff, older clients)
 * agrees with the mode Devin runs.
 */
export function openCodePermissionModeFromDevinPermissionMode(mode: AgentChatDevinPermissionMode): "plan" | "edit" | "full-auto" {
  if (mode === "plan" || mode === "ask") return "plan";
  if (mode === "bypass") return "full-auto";
  return "edit";
}

function isDroidProvider(provider: string): boolean {
  return provider === "droid" || provider === "factory";
}

/** The native option list for a chat provider. Unknown providers speak OpenCode. */
export function modelPermissionOptions(provider: string | null | undefined): ModelPermissionOption[] {
  const p = String(provider ?? "").trim().toLowerCase();
  if (p === "claude") return CLAUDE_OPTIONS;
  if (p === "codex") return CODEX_OPTIONS;
  if (p === "cursor") return CURSOR_OPTIONS;
  if (isDroidProvider(p)) return DROID_OPTIONS;
  if (p === "muse") return MUSE_OPTIONS;
  if (p === "devin") return DEVIN_OPTIONS;
  if (p === "pi") return PI_OPTIONS;
  if (offersAutoInOpenCodeWords(p)) return ACP_OPTIONS;
  // "Config" only where the profile records a config-files mode.
  return !p || offersConfigFilePermissionMode(p) || !isProfileProvider(p)
    ? OPENCODE_OPTIONS
    : OPENCODE_OPTIONS_WITHOUT_CONFIG;
}

/** The mode a fresh chip starts on, matching the footer's default for the provider. */
export function defaultModelPermission(provider: string | null | undefined): string {
  const p = String(provider ?? "").trim().toLowerCase();
  if (p === "claude") return "default";
  if (p === "codex") return "default";
  if (p === "cursor") return "agent";
  if (isDroidProvider(p)) return "auto-low";
  if (p === "muse") return DEFAULT_MUSE_PERMISSION_MODE;
  if (p === "devin") return "accept-edits";
  return "edit";
}

/** True when `value` is one of the provider's own modes. */
export function isModelPermissionValue(provider: string | null | undefined, value: string | null | undefined): boolean {
  if (!value) return false;
  return modelPermissionOptions(provider).some((option) => option.value === value);
}

function labelFor(provider: string | null | undefined, value: string): string {
  return modelPermissionOptions(provider).find((option) => option.value === value)?.label ?? value;
}

/**
 * Map a legacy generic `AgentChatPermissionMode` onto a provider's native mode.
 * Mirrors `applyUnifiedPermissionToNativeControls` so an old chip lands on the
 * same option the footer would show for that mode.
 */
export function legacyPermissionToNative(provider: string | null | undefined, legacy: string): string | null {
  const p = String(provider ?? "").trim().toLowerCase();
  if (p === "claude") {
    switch (legacy) {
      case "default": return "default";
      case "auto": return "auto";
      case "plan": return "plan";
      case "edit": return "acceptEdits";
      case "full-auto": return "bypassPermissions";
      default: return null;
    }
  }
  if (p === "codex") {
    return isModelPermissionValue("codex", legacy) ? legacy : null;
  }
  if (p === "cursor") {
    switch (legacy) {
      case "plan": return "plan";
      case "full-auto": return "full-auto";
      case "default":
      case "auto":
      case "edit":
      case "config-toml":
        return "agent";
      default: return null;
    }
  }
  if (isDroidProvider(p)) {
    const native: AgentChatDroidPermissionMode | undefined =
      droidPermissionModeFromLegacyPermissionMode(legacy as Parameters<typeof droidPermissionModeFromLegacyPermissionMode>[0]);
    return native ?? null;
  }
  if (p === "muse") return musePermissionModeFromLegacyPermissionMode(legacy) ?? null;
  if (p === "devin") return devinPermissionModeFromLegacyPermissionMode(legacy, "chat") ?? null;
  if (p === "pi") return piPermissionModeFromGeneric(legacy) ?? null;
  // OpenCode / ACP tail: `default` means the cautious editing tier, whose
  // native name is `edit`. So does `auto` where there is no reviewer.
  if (legacy === "auto" && offersAutoInOpenCodeWords(p)) return "auto";
  switch (legacy) {
    case "plan": return "plan";
    case "edit": return "edit";
    case "full-auto": return "full-auto";
    case "config-toml": return "config-toml";
    case "default":
    case "auto":
      return "edit";
    default:
      return null;
  }
}

/**
 * The provider's native mode a stored chip value should render as, accepting a
 * native value or a legacy generic one. Null when the value means nothing for
 * this provider (a native value copied from a different provider's chip).
 */
export function resolveModelPermissionValue(
  provider: string | null | undefined,
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  if (isModelPermissionValue(provider, value)) return value;
  return legacyPermissionToNative(provider, value);
}

/** The label the chip/menu shows for a stored value, once resolved. */
export function modelPermissionLabel(provider: string | null | undefined, value: string | null | undefined): string {
  const native = resolveModelPermissionValue(provider, value) ?? value ?? defaultModelPermission(provider);
  return labelFor(provider, native);
}

/**
 * The generic word `--permissions` / `--permission-mode` accepts for a native
 * mode. The inverse of `legacyPermissionToNative`, and the only place a native
 * value crosses back into the CLI vocabulary.
 */
export function nativePermissionToCliMode(provider: string | null | undefined, native: string | null | undefined): string | null {
  if (!native) return null;
  const p = String(provider ?? "").trim().toLowerCase();
  if (p === "claude") {
    switch (native) {
      case "default": return "default";
      case "auto": return "auto";
      case "plan": return "plan";
      case "acceptEdits": return "edit";
      case "bypassPermissions": return "full-auto";
      default: return null;
    }
  }
  if (p === "codex") {
    return isModelPermissionValue("codex", native) ? native : null;
  }
  if (p === "cursor") {
    switch (native) {
      case "plan": return "plan";
      case "full-auto": return "full-auto";
      case "agent":
      case "ask":
      case "debug":
      default:
        return isModelPermissionValue("cursor", native) ? "default" : null;
    }
  }
  if (isDroidProvider(p)) {
    if (native === "agi") return "full-auto";
    return legacyPermissionModeFromDroidPermissionMode(native as AgentChatDroidPermissionMode) ?? null;
  }
  if (p === "muse") return legacyPermissionModeFromMusePermissionMode(native) ?? null;
  if (p === "devin") return legacyPermissionModeFromDevinPermissionMode(native) ?? null;
  return isModelPermissionValue(p, native) ? native : null;
}
