import { useSyncExternalStore } from "react";
import { cloudHoursLeftMilli } from "../../shared/adeCloud";
import { cloudAccountNow } from "../state/cloudAccountStore";

/**
 * The moments a DAEX tip answers: something the person just did or just met
 * that makes one tip worth reading now. `MOMENT_TIPS` (`adeTips.ts`) says
 * which tips each moment leads to; `useFeatureTipCard` shows one, inside the
 * same limits as every other tip card.
 *
 * To add a trigger: name the moment here, call `noteTipMoment` where the thing
 * already happens, and list its tips in `MOMENT_TIPS`. A moment never opens
 * anything by itself and never adds a card: it only decides which tip comes
 * next, and lets it come sooner than the quiet fallback.
 *
 * Costs nothing while idle: no timer, no poll, no IPC. Moments live in memory,
 * hold no text, and fade after two hours.
 */
export type TipMoment =
  // What a sent message was about (`noteMessageMoments`).
  | "apple-app"
  | "android-app"
  | "later"
  | "undo"
  | "other-model"
  | "chart"
  | "dev-server"
  | "show-me"
  | "long-message"
  // What just happened.
  | "usage-limit"
  | "finished-while-away"
  | "came-back"
  // True for as long as it holds, read when a tip is picked.
  | "credits-low";

/** Long enough to outlast the turn the message started: no tip shows while an agent works. */
export const TIP_MOMENT_MS = 2 * 3_600_000;
/** Credits left at or under this share of the month's count as running low. */
const CREDITS_LOW_SHARE = 0.2;

const noted = new Map<TipMoment, number>();
const listeners = new Set<() => void>();
let version = 0;

export function noteTipMoment(moment: TipMoment, now = Date.now()): void {
  const last = noted.get(moment);
  // Last in the map is newest.
  noted.delete(moment);
  noted.set(moment, now);
  // Said again while it still counts: nothing to plan anew.
  if (last !== undefined && now - last < TIP_MOMENT_MS) return;
  version += 1;
  for (const listener of listeners) listener();
}

function creditsLow(): boolean {
  const account = cloudAccountNow();
  if (!account || account.hours.includedMilli <= 0) return false;
  return cloudHoursLeftMilli(account) <= account.hours.includedMilli * CREDITS_LOW_SHARE;
}

/** The moments that count now, newest first. */
export function tipMomentsNow(now = Date.now()): TipMoment[] {
  const fresh = [...noted].filter(([, at]) => now - at < TIP_MOMENT_MS).map(([moment]) => moment).reverse();
  if (creditsLow()) fresh.push("credits-low");
  return fresh;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Changes when a new moment is noted, to plan the next tip again. */
export function useTipMomentsVersion(): number {
  return useSyncExternalStore(subscribe, () => version, () => version);
}

// ── sent messages ───────────────────────────────────────────────────────

/** A pasted log or file says little about what the person wants; their own words come first. */
const SCAN_CHARS = 2_000;
/** About two spoken minutes. */
const LONG_MESSAGE_CHARS = 900;

/** Plain English only: another language simply gets the fallback order. */
const MESSAGE_MOMENTS: ReadonlyArray<readonly [TipMoment, RegExp]> = [
  ["apple-app", /\b(ios|iphone|ipad|xcode|swiftui|testflight)\b/i],
  ["android-app", /\b(android|kotlin|gradle|jetpack compose)\b/i],
  ["later", /\b(every (day|morning|night|week|hour|monday)|tomorrow|tonight|remind me|later today)\b/i],
  ["undo", /\b(undo (that|this|it|your)|revert (that|this|it|your)|put (it|that) back)\b/i],
  ["other-model", /\b(ask|try|use|have) (gpt|claude|opus|sonnet|gemini|grok|codex|deepseek)\b/i],
  ["chart", /\b(chart|graph|diagram|plot|compare .{1,40} in a table)\b/i],
  ["dev-server", /\b(dev server|localhost|npm run dev|watch the (terminal|logs?))\b/i],
  ["show-me", /\b(screenshots?|screen recording|record a video|show me (it|that) work)/i],
];

/** Reads a message the person is sending, once. Only the moments' names are kept. */
export function noteMessageMoments(text: string): void {
  const head = text.slice(0, SCAN_CHARS);
  for (const [moment, pattern] of MESSAGE_MOMENTS) {
    if (pattern.test(head)) noteTipMoment(moment);
  }
  // Typed, not pasted: code and logs come with many short lines.
  if (text.length >= LONG_MESSAGE_CHARS && text.length / text.split("\n").length > 80) noteTipMoment("long-message");
}

// ── leaving DAEX and coming back ────────────────────────────────────────

/** Shorter is a glance at another window; longer is a break, not a trip to another app. */
const TRIP_MIN_MS = 5_000;
const TRIP_MAX_MS = 15 * 60_000;

/** Notes "came-back" when the window takes focus after a trip to another app. Returns the stop. */
export function watchWindowReturns(subscribeFocus: (listener: () => void) => () => void, focusedNow: () => boolean): () => void {
  let leftAt: number | null = null;
  return subscribeFocus(() => {
    if (!focusedNow()) {
      leftAt = Date.now();
      return;
    }
    const away = leftAt === null ? 0 : Date.now() - leftAt;
    leftAt = null;
    if (away >= TRIP_MIN_MS && away <= TRIP_MAX_MS) noteTipMoment("came-back");
  });
}
