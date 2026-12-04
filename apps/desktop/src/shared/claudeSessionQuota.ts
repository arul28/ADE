import type { AdeCardPayload } from "./adeCard";
import { BRAND } from "./brand";
import { namesPlanLimitWindow } from "./usageLimitResumePresentation";

/** Sticky `ade_card` identity per ADE chat. Later ticks merge into this row. */
export const CLAUDE_SESSION_QUOTA_CARD_VARIANT = "claude_session_quota";
export const CLAUDE_SESSION_QUOTA_CARD_ACTION = "fork-local";
export const CLAUDE_SESSION_QUOTA_FORK_NOTE = "Continuing after Claude session limit";

export type ClaudeSessionQuotaSnapshot = {
  /** `billing`: Claude refused the account's billing (a payment past due, no API credits); no reset comes. */
  limitKind?: "session" | "weekly" | "billing";
  utilizationPct: number | null;
  resetsAtMs: number | null;
};

export type ClaudeRateLimitClassification =
  | { kind: "ignore" }
  | { kind: "approaching"; snapshot: ClaudeSessionQuotaSnapshot; status: string }
  | { kind: "rejected"; snapshot: ClaudeSessionQuotaSnapshot; status: string };

const SESSION_LIMIT_RE = /(?:session|weekly) limit/i;
const RESETS_RE = /\bresets\b/i;
const COST_LIMIT_RE = /cost limit|spending limit/i;
/**
 * Claude Code's reset clause: `resets 3pm`, `resets 3:40pm (America/New_York)`,
 * or, past a day, `resets Dec 1, 3pm (America/New_York)`.
 */
const CLOCK_RE = /resets\s+(?:at\s+)?(?:([A-Z][a-z]{2,8})\s+(\d{1,2}),?\s+(?:(\d{4}),?\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?:\s*\(([^)]+)\))?/i;
/** Older Claude Code: `Claude AI usage limit reached|1760000000` (epoch seconds). */
const PIPE_EPOCH_RE = /limit reached\|(\d{9,13})\b/i;
const WEEKLY_LIMIT_RE = /\b(?:weekly|opus|sonnet|fable|7-day|seven[-\s]day) limit\b/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export function claudeSessionQuotaCardId(sessionId: string): string {
  return `claude-session-quota:${sessionId}`;
}

/**
 * Claude Code refusing the account's subscription or billing, not a window
 * that resets: "Claude Code can't use your Claude subscription, usually
 * because a payment is past due · Pay or renew at
 * https://claude.ai/settings/billing …", and an API key's "Credit balance is
 * too low". Another account can take the chat; waiting does not help.
 */
const CLAUDE_BILLING_REFUSAL_RE = /can't use your Claude subscription|\bpayment (?:is )?past due\b|claude\.ai\/settings\/billing|\bcredit balance is too low\b/i;

export function isClaudeBillingRefusalText(value: string | null | undefined): boolean {
  return Boolean(value && CLAUDE_BILLING_REFUSAL_RE.test(value));
}

export function isClaudeSessionQuotaText(value: string | null | undefined): boolean {
  const text = value?.trim() ?? "";
  if (!text) return false;
  if (COST_LIMIT_RE.test(text)) return true;
  if (SESSION_LIMIT_RE.test(text) && RESETS_RE.test(text)) return true;
  if (PIPE_EPOCH_RE.test(text)) return true;
  // `You've hit your 5-hour limit · resets 3pm`, `5-hour limit reached`, …
  return namesPlanLimitWindow(text);
}

export function utilizationToPercent(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  const percent = value <= 1 ? Math.round(value * 100) : Math.round(value);
  return Math.max(0, Math.min(100, percent));
}

export function normalizeResetsAtMs(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  const ms = value > 1_000_000_000_000 ? value : value * 1000;
  return Number.isNaN(new Date(ms).getTime()) ? null : ms;
}

export function mergeClaudeSessionQuotaSnapshot(
  previous: ClaudeSessionQuotaSnapshot | null | undefined,
  incoming: ClaudeSessionQuotaSnapshot,
): ClaudeSessionQuotaSnapshot {
  // A billing refusal has no window: an earlier window's reset would arm a
  // resume into the same refusal.
  if (incoming.limitKind === "billing") return { ...incoming };
  // A window observation after a billing refusal is a window again: the
  // billing kind never carries into it.
  const previousKind = previous?.limitKind === "billing" ? undefined : previous?.limitKind;
  return {
    limitKind: incoming.limitKind ?? previousKind,
    utilizationPct: incoming.utilizationPct ?? previous?.utilizationPct ?? null,
    resetsAtMs: incoming.resetsAtMs ?? previous?.resetsAtMs ?? null,
  };
}

export function classifyClaudeRateLimitInfo(info: Record<string, unknown> | null | undefined): ClaudeRateLimitClassification {
  const status = typeof info?.status === "string" && info.status.trim()
    ? info.status.trim()
    : "updated";
  const snapshot: ClaudeSessionQuotaSnapshot = {
    utilizationPct: utilizationToPercent(info?.utilization),
    resetsAtMs: normalizeResetsAtMs(info?.resetsAt),
  };
  if (status === "allowed") return { kind: "ignore" };
  if (status === "allowed_warning") return { kind: "approaching", snapshot, status };
  return { kind: "rejected", snapshot, status };
}

/**
 * True when Claude reports that the request drew on extra usage: usage billed
 * past the plan limit. Such an event has status `allowed`, so the classifier
 * above ignores it, and Claude Code continues the turn.
 */
export function claudeRateLimitInfoUsesExtraUsage(info: Record<string, unknown> | null | undefined): boolean {
  return info?.isUsingOverage === true || info?.overageInUse === true;
}

/**
 * The quota card's numbers for a turn ADE stops for extra usage. Only the plan
 * window is a reset the owner waits for; an event about the extra-usage window
 * itself gives no resume time.
 */
export function claudeExtraUsageQuotaSnapshot(info: Record<string, unknown>): ClaudeSessionQuotaSnapshot {
  return {
    utilizationPct: null,
    resetsAtMs: info.rateLimitType === "overage" ? null : normalizeResetsAtMs(info.resetsAt),
  };
}

export const CLAUDE_EXTRA_USAGE_STOP_NOTICE =
  `${BRAND.NAME} stopped this turn because Claude started to bill extra usage. The last request can be billed. To let turns continue, change Extra usage in this account's settings.`;

export function parseClaudeSessionQuotaResetAt(
  text: string,
  nowMs: number = Date.now(),
): number | null {
  const epoch = text.match(PIPE_EPOCH_RE);
  if (epoch) return normalizeResetsAtMs(Number.parseInt(epoch[1] ?? "", 10));
  const match = text.match(CLOCK_RE);
  if (!match) return null;
  const monthName = match[1]?.slice(0, 3).toLowerCase();
  const dayOfMonth = match[2] ? Number.parseInt(match[2], 10) : null;
  const explicitYear = match[3] ? Number.parseInt(match[3], 10) : null;
  const hour12 = Number.parseInt(match[4] ?? "", 10);
  const minute = Number.parseInt(match[5] ?? "0", 10);
  const ampm = (match[6] ?? "").toLowerCase();
  const timeZone = match[7]?.trim() || undefined;
  if (!Number.isFinite(hour12) || hour12 < 1 || hour12 > 12) return null;
  if (!Number.isFinite(minute) || minute < 0 || minute > 59) return null;
  const hour24 = ampm === "pm" ? (hour12 % 12) + 12 : hour12 % 12;
  if (monthName && dayOfMonth != null) {
    const month = MONTHS.indexOf(monthName);
    // A word before the day that is not a month is not a date clause.
    if (month < 0) return nextWallClockMs({ hour24, minute, timeZone, nowMs });
    return nextDatedWallClockMs({ month, day: dayOfMonth, year: explicitYear, hour24, minute, timeZone, nowMs });
  }
  return nextWallClockMs({ hour24, minute, timeZone, nowMs });
}

export function formatClaudeSessionQuotaResetLabel(
  resetsAtMs: number | null | undefined,
  timeZone?: string,
): string | null {
  if (resetsAtMs == null) return null;
  const date = new Date(resetsAtMs);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      ...(timeZone ? { timeZone } : {}),
    }).format(date);
  } catch {
    return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
}

export function snapshotFromClaudeSessionQuotaText(
  text: string,
  nowMs: number = Date.now(),
): ClaudeSessionQuotaSnapshot {
  // No reset follows a billing refusal (and `mergeClaudeSessionQuotaSnapshot`
  // drops an older window's reset for it).
  if (isClaudeBillingRefusalText(text)) return { utilizationPct: null, resetsAtMs: null, limitKind: "billing" };
  return {
    utilizationPct: null,
    resetsAtMs: parseClaudeSessionQuotaResetAt(text, nowMs),
    limitKind: WEEKLY_LIMIT_RE.test(text) ? "weekly" : "session",
  };
}

export function buildClaudeSessionQuotaCard(args: {
  sessionId: string;
  turnId?: string | null;
  snapshot: ClaudeSessionQuotaSnapshot;
  dismissed?: boolean;
  isScout?: boolean;
}): AdeCardPayload {
  const cardId = claudeSessionQuotaCardId(args.sessionId);
  if (args.dismissed) {
    return {
      cardId,
      variant: CLAUDE_SESSION_QUOTA_CARD_VARIANT,
      state: "terminal",
      title: "Claude session resumed",
      subtitle: null,
      rows: [],
      fallbackText: "Claude session resumed.",
      ...(args.turnId ? { turnId: args.turnId } : {}),
    };
  }
  if (args.snapshot.limitKind === "billing") {
    return {
      cardId,
      variant: CLAUDE_SESSION_QUOTA_CARD_VARIANT,
      state: "live",
      title: "Claude refused this account's billing",
      subtitle: args.isScout
        ? "Fix its billing (claude.ai for a subscription, the Claude Console for API credits), or switch this scout's brain in Settings."
        : "Fix its billing (claude.ai for a subscription, the Claude Console for API credits), or move this chat to another account.",
      rows: [{
        icon: "info",
        text: args.isScout
          ? "Usually a payment past due or no API credits left. Waiting does not lift it."
          : "Usually a payment past due or no API credits left. Waiting does not lift it. Fork keeps this thread's history.",
      }],
      ...(args.isScout
        ? {}
        : {
            actions: [{
              id: CLAUDE_SESSION_QUOTA_CARD_ACTION,
              label: "Fork in this lane",
              kind: "primary" as const,
            }],
          }),
      fallbackText: args.isScout
        ? "Claude refused this account's billing. Fix its billing (claude.ai for a subscription, the Claude Console for API credits), or switch this scout's brain in Settings."
        : "Claude refused this account's billing. Fix its billing (claude.ai for a subscription, the Claude Console for API credits), or move this chat to another account.",
      ...(args.turnId ? { turnId: args.turnId } : {}),
    };
  }
  const resetLabel = formatClaudeSessionQuotaResetLabel(args.snapshot.resetsAtMs);
  const percent = args.snapshot.utilizationPct;
  const limitLabel = `Claude ${args.snapshot.limitKind ?? "session"} limit`;
  const title = resetLabel
    ? `${limitLabel} · resets ${resetLabel}`
    : limitLabel;
  const progress = percent == null
    ? null
    : {
        passed: 0,
        failed: percent,
        running: 0,
        queued: Math.max(0, 100 - percent),
      };
  return {
    cardId,
    variant: CLAUDE_SESSION_QUOTA_CARD_VARIANT,
    state: "live",
    title,
    subtitle: args.isScout
      ? "Send again after reset, or switch this scout's brain in Settings."
      : "Send again after reset, or fork this thread.",
    ...(percent != null
      ? { metrics: [{ label: "used", value: `${percent}%`, tone: "warning" as const }] }
      : {}),
    ...(progress ? { progress } : {}),
    rows: [{
      icon: "info",
      text: args.isScout
        ? "Same Claude login after reset, or pick another brain in this scout's settings."
        : "Same Claude login after reset. Fork keeps this thread's history.",
    }],
    ...(args.isScout
      ? {}
      : {
          actions: [{
            id: CLAUDE_SESSION_QUOTA_CARD_ACTION,
            label: "Fork in this lane",
            kind: "primary" as const,
          }],
        }),
    fallbackText: args.isScout
      ? (resetLabel
          ? `${limitLabel} · resets ${resetLabel}. Send again after reset, or switch this scout's brain in Settings.`
          : `${limitLabel}. Send again after reset, or switch this scout's brain in Settings.`)
      : (resetLabel
          ? `${limitLabel} · resets ${resetLabel}. Send again after reset, or fork this thread.`
          : `${limitLabel}. Send again after reset, or fork this thread.`),
    ...(args.turnId ? { turnId: args.turnId } : {}),
  };
}

/**
 * Strips lane-fork affordances from a `claude_session_quota` card when rendered
 * inside a scout/CTO chat (`persistent_identity`), covering older remote or
 * cloud brains that emitted the card before scout-aware quota cards shipped.
 */
export function sanitizeClaudeSessionQuotaCardForScout<T extends AdeCardPayload>(card: T): T {
  if (card.variant !== CLAUDE_SESSION_QUOTA_CARD_VARIANT) return card;
  const actions = card.actions;
  const hasForkAction = Array.isArray(actions)
    && actions.some((action) => action.id === CLAUDE_SESSION_QUOTA_CARD_ACTION);
  if (!hasForkAction) return card;
  const filteredActions = actions.filter((action) => action.id !== CLAUDE_SESSION_QUOTA_CARD_ACTION);
  const nextSubtitle = typeof card.subtitle === "string"
    ? card.subtitle
        .replace(/or fork this thread\.?$/i, "or switch this scout's brain in Settings.")
        .replace(/or move this chat to another account\.?$/i, "or switch this scout's brain in Settings.")
    : card.subtitle;
  const nextRows = Array.isArray(card.rows)
    ? card.rows.map((row) => ({
        ...row,
        text: row.text
          .replace("Same Claude login after reset. Fork keeps this thread's history.", "Same Claude login after reset, or pick another brain in this scout's settings.")
          .replace(/\s*Fork keeps this thread's history\.?$/, ""),
      }))
    : card.rows;
  return {
    ...card,
    ...(nextSubtitle !== undefined ? { subtitle: nextSubtitle } : {}),
    ...(nextRows !== undefined ? { rows: nextRows } : {}),
    actions: filteredActions.length > 0 ? filteredActions : undefined,
  };
}

function nextWallClockMs(args: {
  hour24: number;
  minute: number;
  timeZone?: string;
  nowMs: number;
}): number | null {
  const zone = args.timeZone;
  const now = new Date(args.nowMs);
  const candidates = [0, 1, 2].map((dayOffset) => {
    const probe = new Date(now.getTime() + dayOffset * 24 * 60 * 60 * 1000);
    return wallClockOnDate(probe, args.hour24, args.minute, zone);
  });
  for (const candidate of candidates) {
    if (candidate != null && candidate > args.nowMs) return candidate;
  }
  return candidates.find((value): value is number => value != null) ?? null;
}

/**
 * `Dec 1, 3pm`: that date in this year, or next year when it has already
 * passed (a reset is never in the past by more than the clock's slack).
 */
function nextDatedWallClockMs(args: {
  month: number;
  day: number;
  year: number | null;
  hour24: number;
  minute: number;
  timeZone?: string;
  nowMs: number;
}): number | null {
  if (!Number.isFinite(args.day) || args.day < 1 || args.day > 31) return null;
  const currentYear = zonedYear(args.nowMs, args.timeZone);
  if (currentYear == null) return null;
  const years = args.year != null ? [args.year] : [currentYear, currentYear + 1];
  let last: number | null = null;
  for (const year of years) {
    const candidate = wallClockOnYmd(year, args.month + 1, args.day, args.hour24, args.minute, args.timeZone);
    if (candidate == null) continue;
    last = candidate;
    if (candidate > args.nowMs - 24 * 60 * 60 * 1000) return candidate;
  }
  return last;
}

function zonedYear(ms: number, timeZone: string | undefined): number | null {
  if (!timeZone) return new Date(ms).getFullYear();
  try {
    const year = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" })
      .formatToParts(new Date(ms))
      .find((part) => part.type === "year")?.value;
    const parsed = Number.parseInt(year ?? "", 10);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function wallClockOnDate(
  date: Date,
  hour24: number,
  minute: number,
  timeZone: string | undefined,
): number | null {
  if (!timeZone) {
    const next = new Date(date);
    next.setHours(hour24, minute, 0, 0);
    return next.getTime();
  }
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const year = Number.parseInt(parts.find((part) => part.type === "year")?.value ?? "", 10);
    const month = Number.parseInt(parts.find((part) => part.type === "month")?.value ?? "", 10);
    const day = Number.parseInt(parts.find((part) => part.type === "day")?.value ?? "", 10);
    if (![year, month, day].every(Number.isFinite)) return null;
    return wallClockOnYmd(year, month, day, hour24, minute, timeZone);
  } catch {
    return null;
  }
}

/** `month` is 1-based. Without a zone the clock is this machine's. */
function wallClockOnYmd(
  year: number,
  month: number,
  day: number,
  hour24: number,
  minute: number,
  timeZone: string | undefined,
): number | null {
  if (!timeZone) {
    const local = new Date(year, month - 1, day, hour24, minute, 0, 0);
    // `Feb 30` rolls into March; it is not a date.
    if (Number.isNaN(local.getTime()) || local.getMonth() !== month - 1) return null;
    return local.getTime();
  }
  try {
    // Walk UTC times until the zoned clock matches. 15-minute steps cover DST
    // folds; starting on the minute's own quarter lets 3:40 land on a step.
    const start = Date.UTC(year, month - 1, day, 0, minute % 15) - 14 * 60 * 60 * 1000;
    for (let offset = 0; offset <= 48 * 4; offset += 1) {
      const ms = start + offset * 15 * 60 * 1000;
      const clock = zonedClock(ms, timeZone);
      if (
        clock
        && clock.year === year && clock.month === month && clock.day === day
        && clock.hour === hour24 && clock.minute === minute
      ) return ms;
    }
    return null;
  } catch {
    return null;
  }
}

function zonedClock(
  ms: number,
  timeZone: string,
): { year: number; month: number; day: number; hour: number; minute: number } | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(ms));
    const read = (type: Intl.DateTimeFormatPartTypes) =>
      Number.parseInt(parts.find((part) => part.type === type)?.value ?? "", 10);
    const clock = { year: read("year"), month: read("month"), day: read("day"), hour: read("hour"), minute: read("minute") };
    return Object.values(clock).every(Number.isFinite) ? clock : null;
  } catch {
    return null;
  }
}
