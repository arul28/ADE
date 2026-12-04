/**
 * The notch (macOS, a built-in screen with a notch): what the windows, main
 * and Settings agree on (`docs/plans/daex-notch.md`).
 *
 * While no DAEX window is in front, each project window works out Focus's top
 * area for its own project and reports the chats that just entered it. Main
 * decides whether the notch shows them, and the notch helper draws them.
 */

import { BRAND } from "./brand";
import { readQuickPromptOpenInMain, type QuickPromptOpenInMain } from "./quickPrompt";

export const NOTCH_EVENT_KINDS = ["needs_you", "done", "failed", "settled"] as const;
export type NotchEventKind = (typeof NOTCH_EVENT_KINDS)[number];

/** How long a peek may stay, in seconds: the choices in Settings, from the shortest to the longest allowed. */
export const NOTCH_PEEK_SECONDS = [3, 5, 8, 12] as const;
export const NOTCH_PEEK_SECONDS_MIN = NOTCH_PEEK_SECONDS[0];
export const NOTCH_PEEK_SECONDS_MAX = 12;

/** What this computer keeps (main's global state file). */
export type NotchSettings = {
  /** Chats that land on your desk peek out of the notch. */
  peeks: boolean;
  events: Record<NotchEventKind, boolean>;
  seconds: number;
  sound: boolean;
  /** The quick prompt drops from the notch instead of showing in the middle of the screen. */
  quickPrompt: boolean;
};

export type NotchSettingsPatch = Partial<Omit<NotchSettings, "events">> & { events?: Partial<Record<NotchEventKind, boolean>> };

/**
 * On by default only in the normal installed app (`mayBeOnByDefault`): Alpha
 * and source builds run beside it, and each would show every peek again.
 */
export function defaultNotchSettings(mayBeOnByDefault: boolean): NotchSettings {
  return {
    peeks: mayBeOnByDefault,
    events: { needs_you: true, done: true, failed: true, settled: true },
    seconds: 5,
    sound: false,
    quickPrompt: true,
  };
}

/** `patch` over `base`, field by field; anything unreadable keeps the base's value. */
export function mergeNotchSettings(base: NotchSettings, patch: unknown): NotchSettings {
  if (!patch || typeof patch !== "object") return base;
  const record = patch as Record<string, unknown>;
  const flag = (value: unknown, fallback: boolean): boolean => (typeof value === "boolean" ? value : fallback);
  const events = (record.events && typeof record.events === "object" ? record.events : {}) as Record<string, unknown>;
  return {
    peeks: flag(record.peeks, base.peeks),
    events: {
      needs_you: flag(events.needs_you, base.events.needs_you),
      done: flag(events.done, base.events.done),
      failed: flag(events.failed, base.events.failed),
      settled: flag(events.settled, base.events.settled),
    },
    seconds: typeof record.seconds === "number" && record.seconds >= NOTCH_PEEK_SECONDS_MIN && record.seconds <= NOTCH_PEEK_SECONDS_MAX
      ? Math.round(record.seconds)
      : base.seconds,
    sound: flag(record.sound, base.sound),
    quickPrompt: flag(record.quickPrompt, base.quickPrompt),
  };
}

export type NotchSupport = { supported: true } | { supported: false; reason: string };

export type NotchStatus = {
  support: NotchSupport;
  settings: NotchSettings;
  /**
   * The notch wants to hear about chats now: peeks are on, the notched screen
   * is on, and the person is in another app. Windows watch only while it is true.
   */
  watching: boolean;
};

/** The computer a chat runs on, as the notch draws it; none for a chat on this Mac. */
export type NotchMachine = {
  name: string;
  platform: "mac" | "windows" | "linux" | "unknown";
  formFactor: "laptop" | "box" | "all-in-one" | "desktop";
  /** `#rrggbb` */
  color: string | null;
  cloud: boolean;
};

/** One chat that entered Focus's top area, or one merge that settled a lane's chats. */
export type NotchDeskEvent = {
  kind: NotchEventKind;
  /** The chat; null for a settle. */
  sessionId: string | null;
  /** Names this entry: the same one reported by two windows is one peek. */
  entry: string;
  title: string;
  detail: string;
  lane: string | null;
  laneColor: string | null;
  insertions: number | null;
  deletions: number | null;
  toolType: string | null;
  machine: NotchMachine | null;
  /** Where a click goes. A chat always carries its own machine's pin. */
  open: QuickPromptOpenInMain;
  /** The notification scopes it belongs to, when Activity knows them. */
  projectIds: string[];
  machineKey: string | null;
};

export type NotchDeskReport = {
  entered: NotchDeskEvent[];
  /** Chats that left the desk since the window's last report (answered elsewhere, settled). */
  left: string[];
};

const MAX_EVENTS_PER_REPORT = 50;

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

function color(value: unknown): string | null {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

function readMachine(value: unknown): NotchMachine | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const name = text(record.name, 80);
  if (!name) return null;
  const pick = <T extends string>(raw: unknown, allowed: readonly T[], fallback: T): T =>
    (allowed as readonly unknown[]).includes(raw) ? raw as T : fallback;
  return {
    name,
    platform: pick(record.platform, ["mac", "windows", "linux", "unknown"], "unknown"),
    formFactor: pick(record.formFactor, ["laptop", "box", "all-in-one", "desktop"], "desktop"),
    color: color(record.color),
    cloud: record.cloud === true,
  };
}

function readEvent(value: unknown): NotchDeskEvent | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const kind = NOTCH_EVENT_KINDS.find((candidate) => candidate === record.kind);
  const entry = text(record.entry, 300);
  const title = text(record.title, 200);
  // Refuses a chat with no pin: it opens on its own machine or not at all.
  const open = readQuickPromptOpenInMain(record.open);
  if (!kind || !entry || !title || !open) return null;
  const sessionId = text(record.sessionId, 200);
  if (kind !== "settled" && (open.kind !== "chat" || open.sessionId !== sessionId)) return null;
  return {
    kind,
    sessionId,
    entry,
    title,
    detail: text(record.detail, 200) ?? "",
    lane: text(record.lane, 120),
    laneColor: color(record.laneColor),
    insertions: count(record.insertions),
    deletions: count(record.deletions),
    toolType: text(record.toolType, 60),
    machine: readMachine(record.machine),
    open,
    projectIds: Array.isArray(record.projectIds)
      ? record.projectIds.flatMap((id) => text(id, 300) ?? []).slice(0, 8)
      : [],
    machineKey: text(record.machineKey, 300),
  };
}

/** A window's report, read field by field (it crosses a process); null when it is not one. */
export function readNotchDeskReport(value: unknown): NotchDeskReport | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.entered) || !Array.isArray(record.left)) return null;
  return {
    entered: record.entered.slice(0, MAX_EVENTS_PER_REPORT).flatMap((event) => readEvent(event) ?? []),
    left: record.left.slice(0, 500).flatMap((id) => text(id, 200) ?? []),
  };
}

/** "1 needs you · 4 done", most urgent first. */
export function notchSummaryDetail(kinds: readonly NotchEventKind[]): string {
  const of = (kind: NotchEventKind): number => kinds.filter((candidate) => candidate === kind).length;
  return [
    [of("needs_you"), of("needs_you") === 1 ? "needs you" : "need you"] as const,
    [of("failed"), "failed"] as const,
    [of("done"), "done"] as const,
    [of("settled"), "merged"] as const,
  ].filter(([n]) => n > 0).map(([n, word]) => `${n} ${word}`).join(" · ");
}

export const NOTCH_COPY = {
  notMac: "Only a Mac with a notch has this.",
  oldMac: "The notch needs macOS 14 or later.",
  web: `Open ${BRAND.NAME} on a Mac with a notch to use this.`,
  noNotch: "This Mac's screen has no notch, or its lid is closed. Notifications work as usual.",
  summaryTitle: "While you were away",
  /** The title while "Hide previews" is on. */
  hiddenTitle: "An agent",
} as const;
