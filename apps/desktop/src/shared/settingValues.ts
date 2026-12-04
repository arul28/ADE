/**
 * Every setting an agent or a person can read and change by name:
 * `daex settings get|set <id>`, from a DAEX chat, a terminal or an outside
 * app through DAEX MCP.
 *
 * One row per value. The row says what the value may be, where it is kept and
 * whether an agent needs the person's yes first (`ask`). A setting with no row
 * is changed only in Settings. The brain reads and writes them all through
 * this table (`main/services/settings/settingValuesService.ts`), so a setting
 * added here works everywhere at once.
 *
 * Sign-ins, keys and connections are not here: they have cards of their own
 * (`daex secrets request`, `daex integrations connect`, `daex mcp servers add`).
 */
import {
  APPLE_RECORDINGS_WARN_GIB_MAX,
  APPLE_RECORDINGS_WARN_GIB_MIN,
  APPLE_REMOTE_BITRATE_KBPS_MAX,
  APPLE_REMOTE_BITRATE_KBPS_MIN,
} from "./appleDeviceSettings";
import { BRAND } from "./brand";
import { AdeExpectedError } from "./expectedError";
import { parseScheduleText } from "./appearanceScheduleText";
import { CLOUD_DEFAULT_TIER_SETTING_KEY, CLOUD_TIER_IDS } from "./cloudTiers";
import type { DesktopAppSetting } from "./desktopAppSettings";
import { FAST_MODE_SETTING_KEY } from "./fastModePolicy";
import { KEYBINDING_DEFINITIONS, KEYBINDING_UNASSIGNED } from "./keybindings";
import { BUILTIN_THEME_IDS } from "./theme/library";
import { ATTENTION_POLICY_EVENT_KINDS } from "./types/attention";
import { KEEP_AWAKE_LEVELS } from "./types/keepAwake";
import { NOTCH_PEEK_SECONDS_MAX, NOTCH_PEEK_SECONDS_MIN } from "./notch";
import { QUICK_SLOT_COMMAND_IDS, QUICK_SLOT_COUNT } from "./quickSlots";
import { SPEND_CAP_MAX_USD } from "./spendCap";
import {
  BUILT_IN_BROWSER_SEARCH_ENGINES,
  BUILT_IN_BROWSER_TAB_LIMIT_MAX,
  BUILT_IN_BROWSER_TAB_LIMIT_MIN,
} from "./types/builtInBrowser";
import { MAX_WORK_GRID_TILES } from "./workGridLimits";

export type SettingValueKind =
  | { type: "toggle" }
  | { type: "choice"; values: readonly string[] }
  /** `scale`: what one is worth where it is kept (a GB kept as bytes). */
  | { type: "number"; min: number; max: number; step?: number; scale?: number }
  /** `none`: the word that clears it. `valid`: whether it can be read; `example` is what to say when not. */
  | { type: "text"; max: number; none?: string; example?: string; valid?: (text: string) => boolean };

export type SettingValueHome =
  /** On the account, the same on every computer. */
  | { in: "account"; key: string; field?: string }
  /** On the account, one value per computer. The app on that computer follows it. */
  | { in: "computer"; key: string }
  /** The project's settings. */
  | { in: "project"; path: readonly string[] }
  /** Kept by this computer's desktop app. */
  | { in: "app"; setting: DesktopAppSetting }
  /** Kept by a service of the brain; the adapter has the same name. */
  | { in: "service"; service: "lanes" | "notifications" | "shortcuts" | "keep-awake" | "terminal-shell" | "continue-chats" | "android" | "sessions" | "project-name" | "spend-cap" | "jira" | "quick-slots"; part: string };

/** Why an agent needs the person's yes, as the card says it. */
export const SETTING_ASK_REASONS = {
  publishing: "It decides who can see your chats.",
  money: "It can spend more of your money or usage.",
  reach: "It decides what agents may do.",
  computer: "It changes the computer itself.",
  data: "It can delete your work.",
} as const;
export type SettingAskReason = keyof typeof SETTING_ASK_REASONS;

export type SettingValueSpec = {
  id: string;
  /** Its card in Settings (`settingsManifest.ts`). */
  entryId: string;
  label: string;
  kind: SettingValueKind;
  home: SettingValueHome;
  ask?: SettingAskReason;
};

const toggle: SettingValueKind = { type: "toggle" };
const choice = (...values: string[]): SettingValueKind => ({ type: "choice", values });
const number = (min: number, max: number, step?: number): SettingValueKind => ({ type: "number", min, max, ...(step ? { step } : {}) });

function spec(id: string, label: string, kind: SettingValueKind, home: SettingValueHome, options: { entryId?: string; ask?: SettingAskReason } = {}): SettingValueSpec {
  return { id, entryId: options.entryId ?? id, label, kind, home, ...(options.ask ? { ask: options.ask } : {}) };
}
const account = (key: string, field?: string): SettingValueHome => ({ in: "account", key, ...(field ? { field } : {}) });
const computer = (key: string): SettingValueHome => ({ in: "computer", key });
const project = (...path: string[]): SettingValueHome => ({ in: "project", path });
const android = (part: string): SettingValueHome => ({ in: "service", service: "android", part });
const gigabytes: SettingValueKind = { type: "number", min: APPLE_RECORDINGS_WARN_GIB_MIN, max: APPLE_RECORDINGS_WARN_GIB_MAX, scale: 1024 ** 3 };
const app = (setting: DesktopAppSetting): SettingValueHome => ({ in: "app", setting });
const chatConfig = (field: string): SettingValueHome => project("ai", "chat", field);

const APPEARANCE: SettingValueSpec[] = [
  spec("appearance.theme", "Theme", { type: "choice", values: ["system", ...BUILTIN_THEME_IDS] }, computer("appearance.theme")),
  spec("appearance.schedule", "Theme schedule", {
    type: "text",
    max: 300,
    example: "07:00 <theme>, 19:00 <theme>, or off",
    valid: (text) => parseScheduleText(text)?.every(({ theme }) => theme === "system" || BUILTIN_THEME_IDS.includes(theme)) ?? false,
  }, computer("appearance.schedule")),
  spec("appearance.background", "Background", choice("plain", "gradient", "shuffle"), computer("appearance.background")),
  spec("appearance.interface-font", "Interface font", choice("geist", "system", "geist-mono"), computer("appearance.interfaceFont")),
  spec("appearance.code-font", "Code font", choice("jetbrains", "geist-mono", "system"), computer("appearance.codeFont")),
  spec("appearance.zoom", "Zoom", number(70, 150), computer("appearance.zoom")),
  spec("appearance.reduce-motion", "Reduce motion", toggle, computer("appearance.reduceMotion")),
  spec("appearance.terminal.size", "Terminal text size", number(10, 18, 0.5), computer("appearance.terminalFontSize"), { entryId: "appearance.terminal" }),
  spec("appearance.terminal.line-height", "Terminal line height", number(1, 1.6, 0.01), computer("appearance.terminalLineHeight"), { entryId: "appearance.terminal" }),
  spec("appearance.terminal.scrollback", "Terminal scrollback lines", number(2_000, 30_000), computer("appearance.terminalScrollback"), { entryId: "appearance.terminal" }),
  spec("apple.realistic-body", "Realistic body (Apple)", toggle, computer("apple.realisticBody"), { entryId: "appearance.apple-realistic-body" }),
  spec("apple.tap-rings", "Tap rings in recordings (Apple)", toggle, computer("apple.recordingOverlays.tapRings"), { entryId: "appearance.apple-tap-rings" }),
  spec("apple.typed-badges", "Typed text in recordings (Apple)", toggle, computer("apple.recordingOverlays.keyBadges"), { entryId: "appearance.apple-typed-badges" }),
  spec("apple.auto-record", "Record agent input (Apple)", toggle, computer("apple.autoRecordAgentInput")),
  spec("apple.remote-bitrate", "Remote viewer bitrate cap, kbit/s (Apple)", number(APPLE_REMOTE_BITRATE_KBPS_MIN, APPLE_REMOTE_BITRATE_KBPS_MAX), computer("apple.remoteBitrateKbpsCap"), { entryId: "appearance.apple-remote-bitrate" }),
  spec("apple.recordings-warn", "Recordings storage warning, GB (Apple)", gigabytes, computer("apple.recordingsWarnBytes"), { entryId: "appearance.apple-recordings-warn" }),
  spec("appearance.focus-grid-chats", "Focus grid chats per page (0 is automatic)", number(0, MAX_WORK_GRID_TILES), computer("appearance.focusGridMaxChats")),
  spec("integrations.linear-top-bar", "Linear in the top bar", toggle, computer("topBar.linear")),
  spec("integrations.github-issues-top-bar", "GitHub issues in the top bar", toggle, computer("topBar.github")),
  spec("integrations.jira-top-bar", "Jira in the top bar", toggle, computer("topBar.jira")),
  spec("android.tap-rings", "Tap rings in recordings (Android)", toggle, android("tapRings")),
  spec("android.typed-badges", "Typed text in recordings (Android)", toggle, android("keyBadges")),
  spec("android.auto-record", "Record agent input (Android)", toggle, android("autoRecordAgentInput")),
  spec("android.remote-bitrate", "Remote viewer bitrate cap, kbit/s (Android)", number(APPLE_REMOTE_BITRATE_KBPS_MIN, APPLE_REMOTE_BITRATE_KBPS_MAX), android("remoteBitrateKbpsCap")),
  spec("android.recordings-warn", "Recordings storage warning, GB (Android)", gigabytes, android("recordingsWarnBytes")),
  spec("android.realistic-body", "Realistic body (Android)", toggle, computer("android.realisticBody")),
];

const CHAT: SettingValueSpec[] = [
  spec("appearance.chat-font-size", "Chat font size", number(12, 24), account("chatFontSizePx")),
  spec("appearance.transcript-density", "Transcript density", choice("compact", "comfortable", "spacious"), account("chatTranscriptDensity")),
  spec("appearance.chat-tint", "Runtime color", choice("neutral", "colored"), account("chatChromeTint")),
  spec("appearance.chat-bubble", "Your message bubble", choice("gradient", "solid"), account("chatUserBubbleFill"), { entryId: "appearance.chat-tint" }),
  spec("appearance.chat-corners", "Chat corners", choice("soft", "default", "sharp"), account("chatShellGeometry")),
  spec("appearance.code-block-copy", "Code block copy button", choice("top", "bottom", "auto"), account("codeBlockCopyButtonPosition")),
  spec("appearance.message-minimap", "Message minimap", toggle, account("chatUserMinimapEnabled")),
  spec("appearance.drafts", "Drafts button", toggle, account("promptStashButtonEnabled")),
  spec("appearance.launch-prompt", "Copy prompts to clipboard", toggle, account("promptClipboardCopyEnabled")),
  spec("agents.dictation", "Voice input", toggle, account("voiceInputEnabled")),
  spec("chat.voice-conversations", "Voice conversations", toggle, account("codexVoice", "enabled")),
  spec("chat.fast-mode", "Fast mode", toggle, account(FAST_MODE_SETTING_KEY), { ask: "money" }),
  spec("chat.send-with-enter", "Send with Enter", toggle, chatConfig("sendOnEnter")),
  spec("chat.prompt-suggestions", "Next prompt suggestions", toggle, chatConfig("promptSuggestionsEnabled")),
  spec("chat.prompt-suggestions.codex", "Next prompt suggestions in Codex chats", toggle, chatConfig("codexPromptSuggestionsEnabled"), { entryId: "chat.prompt-suggestions" }),
  spec("chat.smart-decisions", "Smart decisions", toggle, chatConfig("smartDecisionsEnabled")),
  spec("chat.smart-chat-status", "Waiting on you", toggle, chatConfig("smartChatStatusEnabled")),
  spec("chat.smart-plain-terminals", "Also check plain terminals", toggle, chatConfig("smartPlainTerminalsEnabled")),
  spec("chat.smart-settle-nudge", "Settle finished chats", toggle, chatConfig("smartSettleNudgeEnabled")),
  spec("chat.smart-palette", "Command palette suggestions", toggle, chatConfig("smartPaletteEnabled")),
  spec("chat.smart-lane-emoji", "Lane emoji", toggle, chatConfig("smartLaneEmojiEnabled")),
  spec("chat.model-hint", "Model and effort hint", choice("model_and_effort", "effort_only", "off"), chatConfig("modelHintMode")),
  spec("chat.agent-questions", "Let agents ask you questions", toggle, chatConfig("autoAllowAskUser"), { ask: "reach" }),
  spec("chat.pi-extensions", "Use your Pi extensions", toggle, chatConfig("piExtensionsEnabled"), { ask: "reach" }),
  spec("chat.claude-mods", "Show what Claude mods draw", toggle, chatConfig("claudePluginUiEnabled")),
  spec("chat.jev-zen-credit", "Use my OpenCode Zen credit", toggle, chatConfig("jevZenCreditEnabled"), { ask: "money" }),
  spec("chat.continue-after-restart", "Continue chats after restarts", toggle, { in: "service", service: "continue-chats", part: "enabled" }),
  spec("agents.scheduled-work", "Pause all scheduled work", toggle, chatConfig("scheduledWorkPaused"), { ask: "reach" }),
];

const LANES: SettingValueSpec[] = [
  spec("lanes-git.new-lane-branch-pattern", "Branch names", { type: "text", max: 120 }, { in: "service", service: "lanes", part: "branch-names" }),
  spec("lanes-git.new-lane-start", "New lanes start from", { type: "text", max: 200 }, { in: "service", service: "lanes", part: "start" }),
  spec("lanes-git.new-lane-start.on", "New lanes start on", choice("remote", "local"), { in: "service", service: "lanes", part: "start-on" }, { entryId: "lanes-git.new-lane-start" }),
  spec("lanes-git.lane-templates", "Template for new lanes", { type: "text", max: 200, none: "none" }, { in: "service", service: "lanes", part: "template" }),
  spec("lanes-git.pr-chat-transcripts", "PR chat transcripts", toggle, project("github", "prTranscriptGists", "enabled"), { ask: "publishing" }),
  spec("lanes-git.pr-deeplink-footer", `Open in ${BRAND.NAME} links on PRs`, toggle, project("github", "prDeeplinkFooter")),
  spec("lanes-git.pr-check-interval", "Check pull requests every, seconds", number(30, 300), project("github", "prPollingIntervalSeconds")),
  spec("location.project-name", "Project name", { type: "text", max: 80, none: "default" }, { in: "service", service: "project-name", part: "name" }),
  spec("integrations.jira-projects", "Jira projects for this project", {
    type: "text",
    max: 300,
    none: "none",
    example: "project keys, like ABC, DEF",
    valid: (text) => text.split(",").every((key) => /^\s*[A-Za-z][A-Za-z0-9_]*\s*$/.test(key)),
  }, { in: "service", service: "jira", part: "projectKeys" }),
  spec("agents.budget.day", "Spend cap, dollars a day (0 is none)", number(0, SPEND_CAP_MAX_USD, 0.01), { in: "service", service: "spend-cap", part: "usd-per-day" }, { entryId: "agents.budget", ask: "money" }),
  spec("agents.budget.week", "Spend cap, dollars a week (0 is none)", number(0, SPEND_CAP_MAX_USD, 0.01), { in: "service", service: "spend-cap", part: "usd-per-week" }, { entryId: "agents.budget", ask: "money" }),
  spec("ade-cloud.sizes", `Size of a new ${BRAND.CLOUD_NAME} lane`, { type: "choice", values: CLOUD_TIER_IDS }, account(CLOUD_DEFAULT_TIER_SETTING_KEY), { ask: "money" }),
  spec("general.link-open-mode", "Open links", choice("in-app", "external"), project("browser", "linkOpenMode")),
];

const CLEANUP: SettingValueSpec[] = [
  spec("storage.lane-rules", "Archive idle lanes after days (0 is off)", number(0, 365), project("laneCleanup", "archiveIdleAfterDays"), { ask: "data" }),
  spec("storage.archived-lanes.free-after-days", "Free up archived lanes after days (0 is off)", number(0, 365), project("laneCleanup", "freeUpSpaceAfterDays"), { entryId: "storage.archived-lanes", ask: "data" }),
  spec("storage.archived-lanes.free", "Free up archived lanes", choice("ask", "auto"), project("laneCleanup", "freeUpSpaceMode"), { entryId: "storage.archived-lanes", ask: "data" }),
  spec("storage.archived-lanes.delete-after-days", "Delete archived lanes after days (0 is off)", number(0, 365), project("laneCleanup", "deleteArchivedAfterDays"), { entryId: "storage.archived-lanes", ask: "data" }),
  spec("storage.archived-lanes.delete-branch", "Also delete the local branch", toggle, project("laneCleanup", "deleteLocalBranchOnAutoDelete"), { entryId: "storage.archived-lanes", ask: "data" }),
  spec("storage.lane-build-output", "Remove build output after idle days (0 is off)", number(0, 365), project("laneCleanup", "cleanBuildOutputAfterDays"), { ask: "data" }),
];

const COMPUTER: SettingValueSpec[] = [
  spec("storage.session-lifecycle", "Settle chats when the lane's PR merges", toggle, { in: "service", service: "sessions", part: "autoSettleLaneSessionsOnPrMerge" }, { ask: "data" }),
  spec("storage.session-lifecycle.stop", "Stop a lane's servers and shells when it settles", toggle, { in: "service", service: "sessions", part: "releaseLaneResourcesOnSettle" }, { entryId: "storage.session-lifecycle", ask: "computer" }),
  spec("general.keep-awake", "Keep this computer awake", { type: "choice", values: KEEP_AWAKE_LEVELS }, { in: "service", service: "keep-awake", part: "level" }, { ask: "computer" }),
  spec("behaviour.terminal-shell", "Default terminal shell", { type: "text", max: 200, none: "automatic" }, { in: "service", service: "terminal-shell", part: "shell" }),
];

const APP: SettingValueSpec[] = [
  spec("general.browser-settings", "Browser tabs per project", number(BUILT_IN_BROWSER_TAB_LIMIT_MIN, BUILT_IN_BROWSER_TAB_LIMIT_MAX), app("browser.tabLimit")),
  spec("general.browser-settings.downloads", "Browser download folder", { type: "text", max: 1_000, none: "default" }, app("browser.downloadDir"), { entryId: "general.browser-settings", ask: "computer" }),
  spec("general.browser-settings.search", "Browser search engine", { type: "choice", values: BUILT_IN_BROWSER_SEARCH_ENGINES.map((engine) => engine.id) }, app("browser.searchEngine"), { entryId: "general.browser-settings" }),
  spec("general.auto-updates", "Install updates automatically", toggle, app("updates.automatic"), { ask: "computer" }),
  spec("general.auto-updates.idle", "Update only when no agent is working", toggle, app("updates.onlyWhenIdle"), { entryId: "general.auto-updates", ask: "computer" }),
  spec("general.quit-confirmation", "Ask before quitting", toggle, app("quit.ask"), { ask: "computer" }),
  spec("keyboard.quick-prompt", "Quick prompt", toggle, app("quickPrompt.enabled"), { ask: "computer" }),
  spec("keyboard.quick-prompt.key", "Quick prompt key", { type: "text", max: 64, example: "a key, like Alt+Space" }, app("quickPrompt.key"), { entryId: "keyboard.quick-prompt", ask: "computer" }),
  spec("notifications.notch", "Show chats in the notch", toggle, app("notch.peeks")),
  spec("notifications.notch.needs-you", "Notch: needs you", toggle, app("notch.needsYou"), { entryId: "notifications.notch" }),
  spec("notifications.notch.done", "Notch: done", toggle, app("notch.done"), { entryId: "notifications.notch" }),
  spec("notifications.notch.failed", "Notch: failed", toggle, app("notch.failed"), { entryId: "notifications.notch" }),
  spec("notifications.notch.settled", "Notch: merged", toggle, app("notch.settled"), { entryId: "notifications.notch" }),
  spec("notifications.notch.seconds", "Notch: seconds a chat stays", number(NOTCH_PEEK_SECONDS_MIN, NOTCH_PEEK_SECONDS_MAX), app("notch.seconds"), { entryId: "notifications.notch" }),
  spec("notifications.notch.sound", "Notch: sound", toggle, app("notch.sound"), { entryId: "notifications.notch" }),
  spec("notifications.notch.quick-prompt", "Quick prompt drops from the notch", toggle, app("notch.quickPrompt"), { entryId: "notifications.notch" }),
  spec("general.capture-gesture", "Capture with a key gesture", toggle, computer("captureGesture.enabled"), { ask: "computer" }),
];

const QUICK_SLOTS: SettingValueSpec[] = [
  ...Array.from({ length: QUICK_SLOT_COUNT }, (_, index) => spec(
    `keyboard.quick-slots.${index + 1}`,
    `Quick slot ${index + 1}`,
    { type: "choice", values: [...Object.values(QUICK_SLOT_COMMAND_IDS), "empty"] },
    { in: "service", service: "quick-slots", part: String(index + 1) },
    { entryId: "keyboard.quick-slots" },
  )),
  spec("keyboard.model-profiles", "Model profiles", {
    type: "text",
    max: 4_000,
    none: "none",
    example: "Fast = <model id> low; Deep = <model id> high",
    valid: (text) => text.split(";").every((part) => /^\s*[^=;]+=\s*\S+(\s+\S+)?\s*$/.test(part)),
  }, { in: "service", service: "quick-slots", part: "profiles" }),
];

const EVENT_LABELS: Partial<Record<(typeof ATTENTION_POLICY_EVENT_KINDS)[number], string>> = {
  agent_running: "Agent starts working",
  agent_needs_you: "Agent asks a question",
  agent_failed: "Agent fails",
  agent_completed: "Agent finishes",
  agent_goal: "Agent reaches its goal",
  agent_message: "Messages from agents",
  agent_usage_limit_resumed: "Chat resumes after a usage limit",
  pr_checks_failing: "CI fails",
  pr_review_requested: "Review requested",
  pr_changes_requested: "Changes requested",
  pr_merge_ready: "PR ready to merge",
  pr_merged: "PR merged",
  pr_opened: "PR opened",
  pr_closed: "PR closed",
};
const notifications = (part: string): SettingValueHome => ({ in: "service", service: "notifications", part });

const NOTIFICATIONS: SettingValueSpec[] = [
  ...ATTENTION_POLICY_EVENT_KINDS.map((kind) => spec(
    `notifications.events.${kind.replace(/_/g, "-")}`,
    EVENT_LABELS[kind] ?? `Notifications: ${kind.replace(/_/g, " ")}`,
    choice("off", "activity", "notify"),
    notifications(`event:${kind}`),
    { entryId: kind.startsWith("pr_") ? "notifications.pull-requests" : "notifications.events" },
  )),
  spec("notifications.live-activities", "Live Activities", toggle, notifications("liveActivitiesEnabled")),
  spec("notifications.focus-suppression", "Wait before notifying your phone", toggle, notifications("desktopFirstEnabled"), { entryId: "notifications.escalation" }),
  spec("notifications.quiet-hours", "Quiet hours (22:00-08:00, or off)", { type: "text", max: 20, none: "off" }, notifications("quietHours")),
  spec("notifications.completion-sound", "Completion chime", choice("off", "chime", "ping", "bell"), account("agentTurnCompletionSound")),
  spec("activity.sounds", "Activity sounds", toggle, notifications("soundsEnabled")),
  spec("activity.hide-details", "Hide previews", toggle, notifications("hideDetails")),
  spec("activity.dock-badge", "Dock badge counts", choice("local", "account"), notifications("dockBadgeScope")),
];

const SHORTCUTS: SettingValueSpec[] = KEYBINDING_DEFINITIONS.map((definition) => spec(
  `keyboard.shortcuts.${definition.id}`,
  `Shortcut: ${definition.description}`,
  { type: "text", max: 60, none: KEYBINDING_UNASSIGNED },
  { in: "service", service: "shortcuts", part: definition.id },
  { entryId: "keyboard.shortcuts" },
));

export const SETTING_VALUES: readonly SettingValueSpec[] = [
  ...LANES, ...CHAT, ...APPEARANCE, ...NOTIFICATIONS, ...CLEANUP, ...COMPUTER, ...APP, ...QUICK_SLOTS, ...SHORTCUTS,
];

const BY_ID = new Map(SETTING_VALUES.map((entry) => [entry.id.toLowerCase(), entry]));

export function settingValueSpec(id: string): SettingValueSpec | null {
  return BY_ID.get(id.trim().toLowerCase()) ?? null;
}

export function describeSettingValueKind(kind: SettingValueKind): string {
  if (kind.type === "toggle") return "on or off";
  if (kind.type === "choice") return kind.values.length > 12 ? `${kind.values.slice(0, 12).join(", ")} and ${kind.values.length - 12} more` : kind.values.join(", ");
  if (kind.type === "number") return `${kind.min} to ${kind.max}`;
  const text = kind.example ?? "text";
  return kind.none ? `${text}, or "${kind.none}"` : text;
}

/** What was typed, as the setting keeps it. Throws a sentence that says what it may be. */
export function parseSettingValue(entry: SettingValueSpec, raw: unknown): string | number | boolean | null {
  const { kind } = entry;
  const text = typeof raw === "string" ? raw.trim() : raw;
  const refuse = (): never => {
    throw new AdeExpectedError(`${entry.label} can't be "${String(raw)}". Use ${describeSettingValueKind(kind)}.`, "user");
  };
  if (kind.type === "toggle") {
    const word = typeof text === "string" ? text.toLowerCase() : text;
    if (word === true || word === "on" || word === "true" || word === "yes") return true;
    if (word === false || word === "off" || word === "false" || word === "no") return false;
    return refuse();
  }
  if (kind.type === "number") {
    const value = typeof text === "number" ? text : typeof text === "string" && text ? Number(text) : Number.NaN;
    return Number.isFinite(value) && value >= kind.min && value <= kind.max && (kind.step !== undefined || Number.isInteger(value)) ? value * (kind.scale ?? 1) : refuse();
  }
  if (typeof text !== "string" || !text) return refuse();
  if (kind.type === "choice") return kind.values.find((value) => value.toLowerCase() === text.toLowerCase()) ?? refuse();
  if (kind.none && text.toLowerCase() === kind.none) return null;
  return text.length <= kind.max && (kind.valid?.(text) ?? true) ? text : refuse();
}

export function formatSettingValue(entry: SettingValueSpec, value: unknown): string {
  if (value === undefined) return "default";
  if (entry.kind.type === "toggle") return value === true ? "on" : "off";
  if (value === null) return entry.kind.type === "text" && entry.kind.none ? entry.kind.none : "none";
  if (entry.kind.type === "number" && entry.kind.scale) return String(Math.round(Number(value) / entry.kind.scale * 10) / 10);
  return String(value);
}
