import { ADE_WELCOME_VIDEO_REPLAY_EVENT } from "../../shared/welcomeVideo";
import type { OnboardingHintAnswer, OnboardingProgressRecord } from "../../shared/onboardingProgressRecord";
import { subscribeWindowFocus } from "../lib/windowFocus";
import { createLocalStore, finiteNumber, storedRecord } from "./localStore";

/**
 * Where this computer is in ADE's onboarding: whether the first-run flow ran,
 * whether the user skipped it, how far the guided tour got, and how far each
 * contextual hint got.
 *
 * This renderer's localStorage holds it, and the answers also follow the
 * account (`onboardingSync.ts`): a tour finished or skipped on the desktop
 * does not run again in ADE Web or on another computer. Which step a running
 * tour is on, and how often a hint showed, stay on this computer.
 *
 * - `resetAt`: "Show me around again". Answers from before it (here or on
 *   another copy) no longer count.
 * - `startedAt`: set when the welcome flow runs (first run, or "Show me around
 *   again" from the help menu). Hints only ever show after it; a computer that
 *   was set up before the flow existed never sees them.
 * - `skippedAt`: "Skip" on the tour. The tour and every hint stop for good
 *   (until "Show me around again"). Skipping the setup cards does not skip
 *   the tour: it waits for the first project and has its own Skip.
 * - `tour`: the guided tour's current step, and when it finished. It waits on
 *   a step while the person is away from it; leaving the screen pauses it,
 *   coming back resumes it, across reloads. Left unfinished for
 *   `TOUR_LAPSE_MS` after `startedAt`, it lapses: it reads as skipped at that
 *   moment (`readOnboardingProgress`), so the "Tour paused" pill goes and the
 *   later tiers stop waiting for it.
 * - `hints[id]`: how many times a contextual hint showed, and whether the user
 *   did the thing (`doneAt`) or closed it (`dismissedAt`). Either one ends it.
 */

export const ONBOARDING_HINT_IDS = ["needs-you"] as const;
export type OnboardingHintId = (typeof ONBOARDING_HINT_IDS)[number];

/** A hint that showed this many times without being done stops for good. */
export const ONBOARDING_HINT_MAX_SHOWS = 3;

/** The attribute a surface puts on the control a hint points at. */
export const ONBOARDING_ANCHOR_ATTR = "data-onboarding-anchor";

export type OnboardingHintProgress = {
  shown: number;
  doneAt?: number;
  dismissedAt?: number;
};

export type OnboardingTourProgress = {
  /** The step the tour is on (a `TourStepId`); unknown ids restart at the first step. */
  step?: string;
  completedAt?: number;
  /** The tour wrote its first question into a new chat's prompt box. Never again on this computer: the draft keeps it. */
  firstChatFilled?: true;
};

export type OnboardingProgress = {
  resetAt?: number;
  startedAt?: number;
  skippedAt?: number;
  tour: OnboardingTourProgress;
  hints: Partial<Record<OnboardingHintId, OnboardingHintProgress>>;
};

export const ONBOARDING_PROGRESS_STORAGE_KEY = "ade.onboarding.v1";

/** This app launch; onboarding that finished during it counts from the next launch. */
const LAUNCHED_AT = Date.now();

function isHintId(value: string): value is OnboardingHintId {
  return (ONBOARDING_HINT_IDS as readonly string[]).includes(value);
}

function parseProgress(stored: unknown): OnboardingProgress {
  const record = storedRecord(stored);
  if (!record) return { tour: {}, hints: {} };
  const hints: OnboardingProgress["hints"] = {};
  for (const [id, value] of Object.entries(storedRecord(record.hints) ?? {})) {
    const entry = storedRecord(value);
    if (!isHintId(id) || !entry) continue;
    hints[id] = {
      shown: finiteNumber(entry.shown) ?? 0,
      doneAt: finiteNumber(entry.doneAt),
      dismissedAt: finiteNumber(entry.dismissedAt),
    };
  }
  const rawTour = storedRecord(record.tour) ?? {};
  return {
    resetAt: finiteNumber(record.resetAt),
    startedAt: finiteNumber(record.startedAt),
    skippedAt: finiteNumber(record.skippedAt),
    tour: {
      step: typeof rawTour.step === "string" && rawTour.step ? rawTour.step : undefined,
      completedAt: finiteNumber(rawTour.completedAt),
      ...(rawTour.firstChatFilled === true ? { firstChatFilled: true as const } : {}),
    },
    hints,
  };
}

const store = createLocalStore({ key: ONBOARDING_PROGRESS_STORAGE_KEY, event: "ade:onboarding-progress", parse: parseProgress });

/** A tour left unfinished this long after onboarding started ends as if "Skip tour" was pressed. */
export const TOUR_LAPSE_MS = 3 * 24 * 3_600_000;

/**
 * When an unfinished tour lapsed: `TOUR_LAPSE_MS` after onboarding started
 * (the welcome flow, or "Show me around again"; the tour keeps no start of its
 * own), once that time has passed. Undefined while the tour is still running,
 * finished or skipped. The same moment on every copy, so the account record
 * that carries it (`onboardingProgressRecord`) agrees everywhere.
 */
export function tourLapsedAt(progress: OnboardingProgress, now: number): number | undefined {
  if (!progress.startedAt || progress.skippedAt || progress.tour.completedAt) return undefined;
  const lapsedAt = progress.startedAt + TOUR_LAPSE_MS;
  return now >= lapsedAt ? lapsedAt : undefined;
}

/** The stored progress the lapse was read from, and that progress with the lapse as its skip. */
let lapsed: { from: OnboardingProgress; value: OnboardingProgress } | null = null;

/**
 * This computer's progress, with a lapsed tour read as skipped at the moment
 * it lapsed. Decided on each read, with no timer: nothing is written for it
 * here, and the account copy learns it from the next sync pass. The same
 * object comes back while the stored value has not changed.
 */
export function readOnboardingProgress(now = Date.now()): OnboardingProgress {
  const stored = store.get();
  const skippedAt = tourLapsedAt(stored, now);
  if (skippedAt === undefined) return stored;
  if (lapsed?.from !== stored) lapsed = { from: stored, value: { ...stored, skippedAt } };
  return lapsed.value;
}

/** The stored progress whose lapse was announced. */
let announcedLapse: OnboardingProgress | null = null;

// The lapse comes with the clock, not a write: a window left open across it
// tells its screens once, when the person comes back to it or leaves it.
subscribeWindowFocus(() => {
  const stored = store.get();
  if (announcedLapse === stored || tourLapsedAt(stored, Date.now()) === undefined) return;
  announcedLapse = stored;
  store.notify();
});

function writeOnboardingProgress(next: OnboardingProgress): void {
  store.set(next);
}

function update(mutate: (draft: OnboardingProgress) => void): void {
  const current = store.get();
  const draft: OnboardingProgress = { ...current, tour: { ...current.tour }, hints: { ...current.hints } };
  mutate(draft);
  writeOnboardingProgress(draft);
}

/** Calls `listener` whenever progress changes, in this window or another one. */
export function subscribeOnboardingProgress(listener: () => void): () => void {
  return store.subscribe(listener);
}

/** The welcome flow ran: hints may show from now on. */
export function markOnboardingStarted(): void {
  update((draft) => {
    draft.startedAt ??= Date.now();
  });
}

/** "Skip onboarding": no hint shows again on this computer. */
export function skipOnboarding(): void {
  update((draft) => {
    draft.startedAt ??= Date.now();
    draft.skippedAt = Date.now();
  });
}

/**
 * "Show me around again" (help menu, command palette): a fresh start (the tour
 * from its first step and every hint back), and the welcome video again.
 */
export function showMeAroundAgain(): void {
  const now = Date.now();
  writeOnboardingProgress({ resetAt: now, startedAt: now, tour: {}, hints: {} });
  window.dispatchEvent(new Event(ADE_WELCOME_VIDEO_REPLAY_EVENT));
}

/** The tour moved to `step`. */
export function setTourStep(step: string): void {
  update((draft) => {
    draft.tour = { ...draft.tour, step };
  });
}

/** The tour wrote its first question into a prompt box. */
export function markFirstChatFilled(): void {
  update((draft) => {
    draft.tour = { ...draft.tour, firstChatFilled: true };
  });
}

/** The tour's last step is done. Contextual hints carry on. */
export function completeTour(): void {
  update((draft) => {
    draft.tour = { ...draft.tour, completedAt: Date.now() };
  });
}

/** Whether the tour should show: onboarding is on and the tour is not finished. */
export function isTourOpen(progress: OnboardingProgress = readOnboardingProgress()): boolean {
  return isOnboardingActive(progress) && !progress.tour.completedAt;
}

/**
 * Onboarding is done with this computer (finished, skipped, lapsed, or never ran),
 * and was done before this app launch: the first session belongs to
 * onboarding, so later tiers (suggestions, tips, "What's new") wait for the
 * next launch.
 */
export function onboardingSettledBeforeThisLaunch(progress: OnboardingProgress = readOnboardingProgress()): boolean {
  if (!progress.startedAt) return true;
  if (isTourOpen(progress)) return false;
  const finishedAt = progress.skippedAt ?? progress.tour.completedAt ?? progress.startedAt;
  return finishedAt < LAUNCHED_AT;
}

export function isOnboardingActive(progress: OnboardingProgress = readOnboardingProgress()): boolean {
  return Boolean(progress.startedAt) && !progress.skippedAt;
}

/** Whether a hint may still show: onboarding is on and the hint is not finished. */
export function isHintOpen(id: OnboardingHintId, progress: OnboardingProgress = readOnboardingProgress()): boolean {
  if (!isOnboardingActive(progress)) return false;
  const hint = progress.hints[id];
  if (!hint) return true;
  return !hint.doneAt && !hint.dismissedAt && hint.shown < ONBOARDING_HINT_MAX_SHOWS;
}

export function markHintShown(id: OnboardingHintId): void {
  update((draft) => {
    const hint = draft.hints[id] ?? { shown: 0 };
    draft.hints[id] = { ...hint, shown: hint.shown + 1 };
  });
}

/** The user did the thing the hint pointed at. */
export function markHintDone(id: OnboardingHintId): void {
  const progress = readOnboardingProgress();
  if (progress.hints[id]?.doneAt) return;
  update((draft) => {
    const hint = draft.hints[id] ?? { shown: 0 };
    draft.hints[id] = { ...hint, doneAt: Date.now() };
  });
}

export function dismissHint(id: OnboardingHintId): void {
  update((draft) => {
    const hint = draft.hints[id] ?? { shown: 0 };
    draft.hints[id] = { ...hint, dismissedAt: Date.now() };
  });
}

/** This computer's answers, as the account copy holds them (`onboardingSync.ts`). */
export function onboardingProgressRecord(progress: OnboardingProgress = readOnboardingProgress()): OnboardingProgressRecord {
  const hints: Record<string, OnboardingHintAnswer> = {};
  for (const [id, hint] of Object.entries(progress.hints)) {
    if (!hint?.doneAt && !hint?.dismissedAt) continue;
    hints[id] = {
      ...(hint.doneAt ? { doneAt: hint.doneAt } : {}),
      ...(hint.dismissedAt ? { dismissedAt: hint.dismissedAt } : {}),
    };
  }
  const out: OnboardingProgressRecord = {};
  if (progress.resetAt) out.resetAt = progress.resetAt;
  if (progress.startedAt) out.startedAt = progress.startedAt;
  if (progress.skippedAt) out.skippedAt = progress.skippedAt;
  if (progress.tour.completedAt) out.tourDoneAt = progress.tour.completedAt;
  if (Object.keys(hints).length) out.hints = hints;
  return out;
}

/** `base` with the record's answers added; answers already in `base` stay. */
function withRecord(base: OnboardingProgress, merged: OnboardingProgressRecord): OnboardingProgress {
  let next = base;
  if (merged.resetAt && merged.resetAt > (base.resetAt ?? 0)) {
    next = { resetAt: merged.resetAt, startedAt: merged.startedAt ?? merged.resetAt, tour: {}, hints: {} };
  }
  const tour = { ...next.tour };
  if (merged.tourDoneAt && !tour.completedAt) tour.completedAt = merged.tourDoneAt;
  const hints = { ...next.hints };
  for (const [id, answer] of Object.entries(merged.hints ?? {})) {
    if (!isHintId(id)) continue;
    const hint = hints[id] ?? { shown: 0 };
    const doneAt = hint.doneAt ?? answer.doneAt;
    const dismissedAt = hint.dismissedAt ?? answer.dismissedAt;
    if (doneAt !== hint.doneAt || dismissedAt !== hint.dismissedAt) hints[id] = { ...hint, doneAt, dismissedAt };
  }
  const startedAt = next.startedAt ?? merged.startedAt;
  let skippedAt = next.skippedAt ?? merged.skippedAt;
  // The account may know an earlier start than this computer keeps (another computer began
  // onboarding first): a tour that lapsed from that start has lapsed here too, even before
  // the computer that saw it lapse wrote it to the account.
  if (skippedAt === undefined && merged.startedAt !== undefined && (startedAt === undefined || merged.startedAt < startedAt)) {
    skippedAt = tourLapsedAt({ startedAt: merged.startedAt, tour, hints }, Date.now());
  }
  return { ...next, startedAt, skippedAt, tour, hints };
}

function writeIfChanged(next: OnboardingProgress): void {
  if (JSON.stringify(next) !== JSON.stringify(readOnboardingProgress())) writeOnboardingProgress(next);
}

/**
 * Takes the account's combined answers. A reset there that is newer than
 * this computer's starts this computer over too; a tour finished or skipped
 * elsewhere ends it here; a hint answered elsewhere stops here. Writes only
 * when something changed.
 */
export function adoptOnboardingProgressRecord(merged: OnboardingProgressRecord): void {
  writeIfChanged(withRecord(readOnboardingProgress(), merged));
}

/** Another account signed in here: its record replaces what this computer held for the last one. */
export function replaceOnboardingProgressRecord(record: OnboardingProgressRecord): void {
  writeIfChanged(withRecord({ tour: {}, hints: {} }, record));
}
