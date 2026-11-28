/** Shared formatting utilities for the renderer. */

import { stripElectronErrorWrapper, withoutRefusalCode } from "../../shared/codedError";
import { BRAND } from "../../shared/brand";

// Lives in shared so main-process and renderer text can use the same sizes.
export { formatBytes } from "../../shared/formatting";

/** Returns a compact relative time label (e.g. "now", "2m", "1h", "3d") for sidebar cards. */
export function relativeTimeCompact(iso: string | null | undefined): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const delta = Math.max(0, Date.now() - ts);
  const mins = Math.floor(delta / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

/** Returns a human-readable relative time for an ISO timestamp. */
export function relativeWhen(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const delta = Math.max(0, Date.now() - ts);
  const mins = Math.floor(delta / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** Format an ISO timestamp to a locale string, returning a fallback for invalid/null. */
export function formatDate(ts: string | null, fallback = "-"): string {
  if (!ts) return fallback;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return fallback;
  return d.toLocaleString();
}

/**
 * A `YYYY-MM-DD` calendar day as a short, localized label ("Aug 9").
 *
 * Two of these existed on the usage page: this one, and a hand-rolled twin in
 * the daily chart that indexed a hardcoded English month table — so the same
 * date read in the user's locale under the heatmap and in English on the axis
 * above it. Parsed at local midnight rather than through `Date.parse`, which
 * reads a bare `YYYY-MM-DD` as UTC and shifts the label a day west of GMT.
 */
export function formatDayShort(date: string): string {
  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  return cachedFormatter(dayShortFormatter).format(parsed);
}

/** Format an ISO timestamp to HH:MM time string. */
export function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return cachedFormatter(timeFormatter).format(d);
}

// `toLocaleTimeString(locales, options)` is defined as formatting with a new
// `Intl.DateTimeFormat(locales, options)`, and building one is the expensive
// part. One cached formatter per option set gives the same strings, and every
// transcript row formats a timestamp on each render. It is rebuilt at most once
// a minute so a time zone or locale change (a laptop that travelled) shows up.
type CachedFormatter = {
  options: Intl.DateTimeFormatOptions;
  formatter: Intl.DateTimeFormat | null;
  builtAtMs: number;
};
const FORMATTER_REBUILD_MS = 60_000;
const timeFormatter: CachedFormatter = { options: { hour: "2-digit", minute: "2-digit" }, formatter: null, builtAtMs: 0 };
const dayShortFormatter: CachedFormatter = { options: { month: "short", day: "numeric" }, formatter: null, builtAtMs: 0 };

function cachedFormatter(cache: CachedFormatter): Intl.DateTimeFormat {
  const now = Date.now();
  if (!cache.formatter || now - cache.builtAtMs > FORMATTER_REBUILD_MS) {
    cache.formatter = new Intl.DateTimeFormat([], cache.options);
    cache.builtAtMs = now;
  }
  return cache.formatter;
}

/** Format milliseconds into a compact human-readable duration. */
export function formatDurationMs(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return "--";
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

/**
 * Format subagent activity durations using the chat cards' rounded compact style.
 *
 * Carries an hour unit: without one, 2h56m printed as `176m`, which no reader
 * parses as "nearly three hours".
 */
export function formatSubagentDurationMs(value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  const roundedSeconds = Math.max(1, Math.round(value / 1000));
  if (roundedSeconds < 60) return `${roundedSeconds}s`;
  const roundedMinutes = Math.round(value / 60_000);
  if (roundedMinutes < 60) return `${roundedMinutes}m`;
  const hours = Math.floor(roundedMinutes / 60);
  const minutes = roundedMinutes % 60;
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

/** Format elapsed time since a given ISO timestamp. */
export function formatElapsedSince(startIso: string): string {
  const ms = Math.max(0, Date.now() - Date.parse(startIso));
  const secs = Math.floor(ms / 1000);
  const mins = Math.floor(secs / 60);
  const hrs = Math.floor(mins / 60);
  if (hrs > 0) return `${hrs}h ${mins % 60}m`;
  if (mins > 0) return `${mins}m ${secs % 60}s`;
  return `${secs}s`;
}

/**
 * Group the integer part of an already-formatted number with thousands
 * separators. Applied inside `formatCost` and `formatCompact` so every surface
 * printing a full-precision figure gets them without re-deriving it. Suffixed
 * output (`1.2M`) never reaches four integer digits, so it needs none.
 */
function withThousandsSeparators(value: string): string {
  const [integer = "", ...rest] = value.split(".");
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return rest.length > 0 ? `${grouped}.${rest.join(".")}` : grouped;
}

/**
 * A large count, shortened. `1.2K` / `3.4M` / `1.1B`, grouped below 1000.
 *
 * The one compactor *for the usage surfaces*. Three lived on the usage page
 * alone — this one, a `k/M/B` variant inside the daily chart, and a third in
 * the activity module that dropped the decimal above 10M — so the same figure
 * printed three ways across three panels of a single screen. Upper-case `K` is
 * the settled form there.
 *
 * It is not the app's only compactor: the composer's context meter
 * (`chat/usage/contextUsageModel.ts`, `shared/contextCompaction.ts`) and the PR
 * badges (`prs/shared/prVisuals.tsx`, `prs/shared/prListGrouping.ts`) still emit
 * lower-case `k` on their own rounding. Unifying those is a change to three
 * unrelated surfaces and their pinned tests, not a formatting cleanup.
 *
 * The `999_950` boundaries are deliberate. Rounding happens before the suffix
 * is chosen, so a plain `>= 1_000_000` test prints `1000.0K` for 999,999. Below
 * that boundary the value is at most 999 once floored, so no grouping applies —
 * it prints as a plain integer.
 */
export function formatCompact(n: number): string {
  const value = Number.isFinite(n) ? Math.max(0, n) : 0;
  if (value >= 999_950_000) return `${(value / 1_000_000_000).toFixed(1)}B`;
  if (value >= 999_950) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 999.95) return `${(value / 1_000).toFixed(1)}K`;
  return String(Math.floor(value));
}

/** A token count. Named for its call sites; `formatCompact` does the work. */
export function formatTokens(n: number): string {
  return formatCompact(n);
}

/**
 * Format a cost value, USD unless told otherwise.
 *
 * Grouped: lifetime spend runs into five figures, and `$23127.73` is read as a
 * different order of magnitude than `$23,127.73` at a glance.
 *
 * `currency` takes an ISO 4217 code and hands off to `Intl`, which is the only
 * thing that knows where a symbol goes and what it is. Callers must validate
 * the code first — `Intl` throws a RangeError on a malformed one, and a cost
 * formatter that can take a render down is worse than one that cannot show EUR.
 */
export function formatCost(usd: number, currency?: string): string {
  if (!Number.isFinite(usd)) return currency ? formatCost(0, currency) : "$0.00";
  if (currency) {
    return usd.toLocaleString("en-US", { style: "currency", currency });
  }
  if (usd < 0.01) return "<$0.01";
  return `$${withThousandsSeparators(usd.toFixed(2))}`;
}

/** A spend figure where nothing spent reads `$0.00` rather than `<$0.01`. */
export function formatSpend(usd: number): string {
  return usd > 0 ? formatCost(usd) : "$0.00";
}

/** Extract a human-readable error message from an unknown thrown value. */
export function extractError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The message an IPC call failed with, without Electron's
 * "Error invoking remote method '<channel>': <Class>Error: " wrapper. Empty
 * when the thrown value carries no message, so the caller can show its own
 * fallback.
 */
export function ipcErrorMessage(err: unknown): string {
  const text = err instanceof Error ? stripElectronErrorWrapper(err.message) : "";
  // The bridge's own timeout ("IPC handler for '…' timed out after 30000ms (callId=…)")
  // is for logs; a person reads what it means.
  return IPC_TIMEOUT_TEXT.test(text) ? `${BRAND.NAME} didn't hear back in time. Try again in a moment.` : withoutRefusalCode(text);
}

/**
 * An error's text as a person reads it: a refusal written for the person
 * reads as its sentence (`withoutRefusalCode`); any other error's text exactly
 * as it is (`extractError`). The code stays on the error itself, so its
 * expected-outcome classification (`isExpectedOutcome`) holds.
 */
export function personErrorText(err: unknown): string {
  return withoutRefusalCode(extractError(err));
}

const IPC_TIMEOUT_TEXT = /^IPC handler for '[^']+' timed out after \d+ms/;

/** A dropped or slow link to another machine's text: the person retries, ADE has nothing to fix. */
const CONNECTION_TROUBLE_TEXT = /didn't hear back in time|connection was interrupted|connection closed|connection failed recently|timed out|can't reach|manually disconnected|websocket is not open|fell behind/i;

/**
 * Whether an error's text (as `ipcErrorMessage` returns it) means the link to
 * the other machine dropped or was too slow, not that the action failed.
 * Decide this once on the raw text and carry the answer with the error.
 */
export function isConnectionTroubleText(text: string): boolean {
  return CONNECTION_TROUBLE_TEXT.test(text);
}

/** Shorten a SHA-like hash to the first 8 characters. */
export function shortSha(value: string | null | undefined): string {
  return value?.slice(0, 8) ?? "";
}

/**
 * Sentence case for a status word or short pill label shown to the user:
 * "completed" → "Completed", "changes_requested" → "Changes requested".
 * Display only; never feed the result back into logic that compares states.
 */
export function sentenceCase(text: string | null | undefined): string {
  const spaced = (text ?? "").replace(/_/g, " ").trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : spaced;
}

/** Map an operation status to Tailwind text+border classes (history style). */
export function statusToneOperation(status: string): string {
  if (status === "succeeded") return "text-emerald-400 border-emerald-900";
  if (status === "failed") return "text-red-400 border-red-900";
  if (status === "running") return "text-amber-400 border-amber-900";
  return "text-muted-fg border-border";
}

/** "2 min ago", "3 h ago", "16 days ago". */
export function formatAgo(ms: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - ms) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

/**
 * "Updated 4 min ago" for a list that is not current, worked out when it is
 * rendered (nothing ticks to keep it moving). `inline`: lower case, for the
 * middle of a line ("Reconnecting… · updated 4 min ago"). An unknown time
 * reads "Not updated yet".
 */
export function formatUpdatedAgo(
  updatedAtMs: number | null | undefined,
  now: number = Date.now(),
  options: { inline?: boolean } = {},
): string {
  const known = updatedAtMs != null && Number.isFinite(updatedAtMs);
  const text = known ? `updated ${formatAgo(updatedAtMs, now)}` : "not updated yet";
  return options.inline ? text : `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}
