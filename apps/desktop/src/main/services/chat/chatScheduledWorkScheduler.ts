import { nextCronFireAt as nextChatScheduledCronFireAt } from "../../../shared/chatScheduledWork";
import { isKnownTimeZone } from "../../../shared/timeZones";
import {
  AUTO_RESUME_SCHEDULED_WORK_SOURCE,
  UPDATE_RESUME_SCHEDULED_WORK_SOURCE,
} from "../../../shared/chatAutoResume";
import { BRAND } from "../../../shared/brand";

export { nextChatScheduledCronFireAt };

/**
 * Durable scheduled-work delivery for chat sessions.
 *
 * ADE state wins, SDK view is advisory: the mirrored ADE record is the source
 * of truth for delivery. Claude's in-process scheduler is only a latency
 * optimization, and its CronList view may drift after restarts or busy ticks.
 */

export type ChatScheduledWorkKind = "wakeup" | "cron" | "loop";

/**
 * Provenance tag for rows ADE created on the user's behalf. Untagged rows are
 * user- or agent-created and must never be swept by ADE's own housekeeping.
 */
export type ChatScheduledWorkSource =
  | typeof AUTO_RESUME_SCHEDULED_WORK_SOURCE
  | typeof UPDATE_RESUME_SCHEDULED_WORK_SOURCE;

const ADE_ARMED_CHAT_SCHEDULED_WORK_SOURCES: readonly ChatScheduledWorkSource[] = [
  AUTO_RESUME_SCHEDULED_WORK_SOURCE,
  UPDATE_RESUME_SCHEDULED_WORK_SOURCE,
];

/** Narrows an untrusted `source` to an ADE-owned tag, or drops it. */
function asAdeArmedChatScheduledWorkSource(
  value: unknown,
): ChatScheduledWorkSource | null {
  return typeof value === "string"
    && (ADE_ARMED_CHAT_SCHEDULED_WORK_SOURCES as readonly string[]).includes(value)
    ? value as ChatScheduledWorkSource
    : null;
}

export type ChatScheduledWorkStatus =
  | "scheduled"
  | "paused"
  | "fired"
  | "done"
  | "cancelled";

export type ChatScheduledWorkRecord = {
  id: string;
  sessionId: string;
  kind: ChatScheduledWorkKind;
  prompt: string;
  reason?: string;
  cron?: string;
  /**
   * IANA zone the cron is read in (the person's, for a CTO routine), so a
   * routine keeps its hour on a brain in another zone, such as a UTC cloud
   * computer. Absent means the brain machine's local time.
   */
  timeZone?: string;
  fireAt?: number;
  expiresAt?: number;
  createdAt: number;
  terminalAt?: number;
  status: ChatScheduledWorkStatus;
  pausedFlag: boolean;
  lastFiredAt?: number;
  lateFlag: boolean;
  activeTurnId?: string;
  outcomeSummary?: string;
  durable?: boolean;
  provider?: "claude";
  providerSessionId?: string;
  providerScheduleId?: string;
  /** Set only on rows ADE created itself (see `ChatScheduledWorkSource`). */
  source?: ChatScheduledWorkSource;
  /**
   * On a restart-resume row: how many automatic resumes in a row this chat
   * has had without finishing a turn or hearing from the user. ADE stops
   * resuming at a cap, so a chat that crashes ADE cannot loop (T3 #18461).
   */
  restartResumeStreak?: number;
  /**
   * A shell command run in the project folder before each fire of a cron.
   * The fire goes ahead only when its output differs from the last run's, or
   * the first time it fails (see `decideScheduledWorkCheck`).
   */
  check?: string;
  /** sha256 of the check's last passing output. */
  checkHash?: string;
  /** The last check failed, and the fire it woke has been sent. */
  checkFailing?: boolean;
  lastCheckedAt?: number;
};

/** One run of a row's check. */
export type ChatScheduledWorkCheckRun = {
  ok: boolean;
  /** sha256 of the output; set when `ok`. */
  outputHash?: string;
  /** The end of the output (or why it failed), for the wake message. */
  detail: string;
  exitCode?: number | null;
};

/** What a check run means for the fire it gates. */
export type ChatScheduledWorkCheckDecision = {
  wake: boolean;
  /** Why it wakes; absent when it does not. */
  because?: "changed" | "failed";
  checkHash?: string;
  checkFailing: boolean;
};

type ChatScheduledWorkCheckState = Pick<ChatScheduledWorkRecord, "checkHash" | "checkFailing" | "lastCheckedAt">;

function snapshotCheckState(record: ChatScheduledWorkRecord): ChatScheduledWorkCheckState {
  return { checkHash: record.checkHash, checkFailing: record.checkFailing, lastCheckedAt: record.lastCheckedAt };
}

function setCheckState(record: ChatScheduledWorkRecord, state: ChatScheduledWorkCheckState): void {
  if (state.checkHash) record.checkHash = state.checkHash;
  else delete record.checkHash;
  if (state.checkFailing) record.checkFailing = true;
  else delete record.checkFailing;
  if (state.lastCheckedAt != null) record.lastCheckedAt = state.lastCheckedAt;
  else delete record.lastCheckedAt;
}

/**
 * Wake only on news. A passing check wakes when its output hash differs from
 * the stored one. A failing check wakes once, then stays quiet until it passes
 * again. The stored hash survives the failure, so a pass that brings back the
 * output from before it is not news either. A row never checked before takes
 * its first pass as the baseline.
 */
export function decideScheduledWorkCheck(
  previous: Pick<ChatScheduledWorkRecord, "checkHash" | "checkFailing" | "lastCheckedAt">,
  run: Pick<ChatScheduledWorkCheckRun, "ok" | "outputHash">,
): ChatScheduledWorkCheckDecision {
  // Never checked (a restored routine): a pass is only the baseline.
  if (run.ok && run.outputHash && previous.lastCheckedAt == null && !previous.checkHash && !previous.checkFailing) {
    return { wake: false, checkHash: run.outputHash, checkFailing: false };
  }
  if (!run.ok || !run.outputHash) {
    const wake = previous.checkFailing !== true;
    return {
      wake,
      ...(wake ? { because: "failed" as const } : {}),
      ...(previous.checkHash ? { checkHash: previous.checkHash } : {}),
      checkFailing: true,
    };
  }
  const changed = run.outputHash !== previous.checkHash;
  return {
    wake: changed,
    ...(changed ? { because: "changed" as const } : {}),
    checkHash: run.outputHash,
    checkFailing: false,
  };
}

/** Handed to `fire` when a check let the fire through. */
export type ChatScheduledWorkCheckWake = {
  because: "changed" | "failed";
  detail: string;
  exitCode?: number | null;
};

export type ChatScheduledWorkState = {
  version: 1;
  schedules: ChatScheduledWorkRecord[];
  pausedSessionIds: string[];
};

export type ChatScheduledWorkUpsert = Omit<
  ChatScheduledWorkRecord,
  "createdAt" | "status" | "pausedFlag" | "lateFlag"
> & Partial<Pick<
  ChatScheduledWorkRecord,
  "createdAt" | "status" | "pausedFlag" | "lateFlag"
>>;

export type ChatScheduledWorkTimerApi = {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
};

type MaybePromise<T> = T | Promise<T>;

export type ChatScheduledWorkSchedulerOptions = {
  loadState(): MaybePromise<unknown>;
  saveState(state: ChatScheduledWorkState): MaybePromise<void>;
  now?: () => number;
  timers?: ChatScheduledWorkTimerApi;
  isGlobalPaused(): boolean;
  sessionState(sessionId: string): "active" | "ended" | "archived" | "missing";
  /**
   * True holds a fire until the chat's next safe turn boundary. A reason holds
   * it the same way and is what Run now answers instead of "busy".
   */
  shouldDefer?(schedule: ChatScheduledWorkRecord): boolean | { reason: string };
  /**
   * Claims one occurrence (`id` + `fireAt`) across processes. Every brain that
   * opens the project loads the same rows and arms its own timer, and
   * `inFlight` only guards this process, so without a shared claim each brain
   * delivered the same wake. Returns false when another process holds it.
   */
  claimFire?(schedule: ChatScheduledWorkRecord): boolean;
  /** Gives up a claim whose delivery is being retried at a later boundary. */
  releaseFire?(schedule: ChatScheduledWorkRecord): void;
  /**
   * Whether this one-shot's wake message reached the chat's transcript. After a
   * restart a fired one-shot with no turn is handed back only on a definite
   * "no"; leave this unset, or throw, and it is treated as delivered.
   */
  wakeMessageRecorded?(schedule: ChatScheduledWorkRecord): MaybePromise<boolean>;
  /**
   * `complete` settles the occurrence now; `outcomeSummary` says how (a wake
   * the chat refused before any turn started has no turn to settle it later).
   */
  fire(
    schedule: ChatScheduledWorkRecord,
    /** `manual`: a person pressed Run now; the schedule itself is unchanged. */
    context: {
      late: boolean;
      manual?: boolean;
      /** The check that let this fire through, and what it saw. */
      check?: ChatScheduledWorkCheckWake;
    },
  ): Promise<void | { complete: true; outcomeSummary?: string } | { retry: true }>;
  /**
   * Runs a cron's `check`. Absent: rows fire as if they had none. A throw
   * counts as a failed check.
   */
  runCheck?(schedule: ChatScheduledWorkRecord): Promise<ChatScheduledWorkCheckRun>;
  onTransition?: (
    schedule: ChatScheduledWorkRecord,
    status: ChatScheduledWorkStatus,
  ) => MaybePromise<void>;
  /** A delivery that never returned stopped holding its chat's other wakes. */
  onDeliveryHung?(sessionId: string, heldMs: number): void;
};

export type ChatScheduledWorkScheduler = {
  start(): Promise<void>;
  dispose(): void;
  upsert(schedule: ChatScheduledWorkUpsert): Promise<ChatScheduledWorkRecord>;
  cancel(scheduleId: string): Promise<ChatScheduledWorkRecord | null>;
  /**
   * Settles a one-shot the provider already delivered on its own (it left the
   * provider's inventory after its fire time) as `done`, not `cancelled`.
   */
  markFired(scheduleId: string): Promise<ChatScheduledWorkRecord | null>;
  setSchedulePaused(scheduleId: string, paused: boolean): Promise<ChatScheduledWorkRecord | null>;
  /**
   * Deliver one row now, out of turn, through `fire`. A cron keeps its next
   * occurrence; a one-shot is spent the way a timer fire spends it. Refused
   * (with the reason) while the chat is busy, ended, or the row is running.
   */
  runNow(scheduleId: string): Promise<{ fired: boolean; reason?: string }>;
  setSessionPaused(sessionId: string, paused: boolean): Promise<void>;
  refreshGlobalPause(): Promise<void>;
  /**
   * Arms every waiting row again from the wall clock. A timer counts the
   * monotonic clock, which stops while a Linux machine is frozen (an ADE
   * Cloud computer asleep), so after a thaw each would fire late by the
   * time frozen. Rows in any other state keep their timers.
   */
  rearmAfterFreeze(): void;
  list(sessionId?: string): ChatScheduledWorkRecord[];
  isSessionPaused(sessionId: string): boolean;
  /**
   * `globallyPaused` is the caller's read of the global pause, for a caller that
   * reads many sessions in one pass; it defaults to asking `isGlobalPaused` now.
   */
  /**
   * Earliest fire time of a pending row. `skip` leaves rows out, for a caller
   * that shows the time to the user and must not count ADE's own resumes.
   */
  nextWakeAt(
    sessionId: string,
    globallyPaused?: boolean,
    skip?: (schedule: ChatScheduledWorkRecord) => boolean,
  ): number | null;
  claimNativeFire(sessionId: string, turnId: string, scheduleId?: string): ChatScheduledWorkRecord | null;
  recordTurnStarted(scheduleId: string, turnId: string): Promise<void>;
  recordTurnFinished(turnId: string, outcomeSummary?: string): Promise<void>;
};

const MAX_TIMER_DELAY_MS = 2_147_483_647;
const TIMER_LATE_TOLERANCE_MS = 1_000;
const NATIVE_FIRE_GRACE_MS = 90_000;
const BUSY_DEFER_RETRY_MS = 20_000;
const CHAT_BUSY_REASON = "The chat is busy. Try again when its turn finishes.";
/** A delivery that has not returned by then no longer holds its chat's other wakes. */
const DELIVERY_HUNG_MS = 60_000;
const TERMINAL_HISTORY_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;
const MAX_TERMINAL_HISTORY_RECORDS = 200;
const LEGACY_PROVISIONAL_CRON_PREFIX = "cron-tool:";

function nativeFireGraceMs(schedule: ChatScheduledWorkRecord): number {
  return schedule.provider === "claude" ? NATIVE_FIRE_GRACE_MS : 0;
}

const defaultTimers: ChatScheduledWorkTimerApi = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readTimestamp(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function normalizeSchedule(value: unknown): ChatScheduledWorkRecord | null {
  const record = asRecord(value);
  if (!record) return null;
  if (typeof record.id !== "string" || !record.id) return null;
  if (typeof record.sessionId !== "string" || !record.sessionId) return null;
  if (record.kind !== "wakeup" && record.kind !== "cron" && record.kind !== "loop") return null;
  if (typeof record.prompt !== "string") return null;
  // Only an ADE-owned tag survives the round trip. An unknown tag on disk would
  // otherwise re-enter as a row ADE believes it owns.
  const adeArmedSource = asAdeArmedChatScheduledWorkSource(record.source);

  const statuses: ChatScheduledWorkStatus[] = [
    "scheduled",
    "paused",
    "fired",
    "done",
    "cancelled",
  ];
  const status = statuses.includes(record.status as ChatScheduledWorkStatus)
    ? record.status as ChatScheduledWorkStatus
    : "scheduled";

  return {
    id: record.id,
    sessionId: record.sessionId,
    kind: record.kind,
    prompt: record.prompt,
    ...(typeof record.reason === "string" ? { reason: record.reason } : {}),
    ...(typeof record.cron === "string" ? { cron: record.cron } : {}),
    ...(isKnownTimeZone(record.timeZone) ? { timeZone: record.timeZone } : {}),
    ...(readTimestamp(record.fireAt) != null ? { fireAt: readTimestamp(record.fireAt) } : {}),
    ...(readTimestamp(record.expiresAt) != null ? { expiresAt: readTimestamp(record.expiresAt) } : {}),
    createdAt: readTimestamp(record.createdAt) ?? 0,
    ...(readTimestamp(record.terminalAt) != null ? { terminalAt: readTimestamp(record.terminalAt) } : {}),
    status,
    pausedFlag: record.pausedFlag === true,
    ...(readTimestamp(record.lastFiredAt) != null
      ? { lastFiredAt: readTimestamp(record.lastFiredAt) }
      : {}),
    lateFlag: record.lateFlag === true,
    ...(typeof record.activeTurnId === "string" && record.activeTurnId
      ? { activeTurnId: record.activeTurnId }
      : {}),
    ...(typeof record.outcomeSummary === "string"
      ? { outcomeSummary: record.outcomeSummary }
      : {}),
    ...(typeof record.durable === "boolean" ? { durable: record.durable } : {}),
    ...(record.provider === "claude" ? { provider: "claude" as const } : {}),
    ...(typeof record.providerSessionId === "string" && record.providerSessionId.trim()
      ? { providerSessionId: record.providerSessionId.trim() }
      : {}),
    ...(typeof record.providerScheduleId === "string"
      ? { providerScheduleId: record.providerScheduleId }
      : {}),
    ...(adeArmedSource ? { source: adeArmedSource } : {}),
    ...(typeof record.restartResumeStreak === "number" && Number.isInteger(record.restartResumeStreak)
      && record.restartResumeStreak >= 0
      ? { restartResumeStreak: record.restartResumeStreak }
      : {}),
    ...(typeof record.check === "string" && record.check.trim() ? { check: record.check } : {}),
    ...(typeof record.checkHash === "string" && record.checkHash ? { checkHash: record.checkHash } : {}),
    ...(record.checkFailing === true ? { checkFailing: true } : {}),
    ...(readTimestamp(record.lastCheckedAt) != null ? { lastCheckedAt: readTimestamp(record.lastCheckedAt) } : {}),
  };
}

/** A fired one-shot that has not started a turn by then never will. */
const UNSTARTED_FIRE_SETTLE_MS = 60_000;

function normalizeState(value: unknown): ChatScheduledWorkState {
  const record = asRecord(value);
  const schedules = Array.isArray(record?.schedules)
    ? record.schedules.map(normalizeSchedule).filter((item): item is ChatScheduledWorkRecord => item != null)
    : [];
  const pausedSessionIds = Array.isArray(record?.pausedSessionIds)
    ? record.pausedSessionIds.filter((item): item is string => typeof item === "string" && item.length > 0)
    : [];
  return {
    version: 1,
    schedules,
    pausedSessionIds: [...new Set(pausedSessionIds)],
  };
}

function nextCronOccurrence(schedule: ChatScheduledWorkRecord, after: number): number | undefined {
  return schedule.cron ? nextChatScheduledCronFireAt(schedule.cron, after, schedule.timeZone) ?? undefined : undefined;
}

function cloneSchedule(schedule: ChatScheduledWorkRecord): ChatScheduledWorkRecord {
  return { ...schedule };
}

function isDeferred(answer: boolean | { reason: string } | undefined): boolean {
  return answer === true || (typeof answer === "object" && answer !== null);
}

export function createChatScheduledWorkScheduler(
  options: ChatScheduledWorkSchedulerOptions,
): ChatScheduledWorkScheduler {
  const now = options.now ?? Date.now;
  const timers = options.timers ?? defaultTimers;
  const schedules = new Map<string, ChatScheduledWorkRecord>();
  const pausedSessionIds = new Set<string>();
  const timerHandles = new Map<string, unknown>();
  // A chat taking a scheduled wake, by when it started. Once the send returns,
  // shouldDefer sees the accepted turn, so the hold ends with the delivery; one
  // that never returns lets go after a ceiling instead of silencing the chat.
  const deliveringSessions = new Map<string, { startedAt: number }>();
  const deliveryHeld = (sessionId: string): boolean => {
    const delivery = deliveringSessions.get(sessionId);
    if (!delivery) return false;
    const heldMs = now() - delivery.startedAt;
    if (heldMs < DELIVERY_HUNG_MS) return true;
    deliveringSessions.delete(sessionId);
    options.onDeliveryHung?.(sessionId, heldMs);
    return false;
  };
  const inFlight = new Set<string>();
  let started = false;
  let disposed = false;
  let startPromise: Promise<void> | null = null;
  let persistenceTail = Promise.resolve();

  const stateSnapshot = (): ChatScheduledWorkState => ({
    version: 1,
    schedules: [...schedules.values()]
      .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
      .map(cloneSchedule),
    pausedSessionIds: [...pausedSessionIds].sort(),
  });

  const persist = async (): Promise<void> => {
    const snapshot = stateSnapshot();
    const write = persistenceTail.then(() => options.saveState(snapshot));
    persistenceTail = write.then(() => undefined, () => undefined);
    await write;
  };

  const emitTransition = async (
    schedule: ChatScheduledWorkRecord,
    status: ChatScheduledWorkStatus,
  ): Promise<void> => {
    if (!options.onTransition) return;
    try {
      await options.onTransition(cloneSchedule(schedule), status);
    } catch {
      // UI/event-feed failures must not compromise the durable scheduler state.
    }
  };

  const clearTimer = (scheduleId: string): void => {
    const handle = timerHandles.get(scheduleId);
    if (handle == null) return;
    timerHandles.delete(scheduleId);
    timers.clearTimeout(handle);
  };

  const isEffectivelyPaused = (schedule: ChatScheduledWorkRecord): boolean => (
    schedule.pausedFlag || pausedSessionIds.has(schedule.sessionId) || options.isGlobalPaused()
  );

  const isTerminal = (schedule: ChatScheduledWorkRecord): boolean =>
    schedule.status === "done" || schedule.status === "cancelled";

  const isExpired = (schedule: ChatScheduledWorkRecord, at = now()): boolean =>
    schedule.expiresAt != null && schedule.expiresAt <= at;

  const markTerminal = (
    schedule: ChatScheduledWorkRecord,
    status: Extract<ChatScheduledWorkStatus, "done" | "cancelled">,
  ): void => {
    schedule.status = status;
    schedule.terminalAt = now();
  };

  const quarantineInactiveProviderSchedule = (
    schedule: ChatScheduledWorkRecord,
  ): boolean => {
    if (schedule.provider !== "claude" || schedule.durable !== true || isTerminal(schedule)) return false;
    schedule.pausedFlag = true;
    schedule.status = "paused";
    delete schedule.activeTurnId;
    delete schedule.terminalAt;
    clearTimer(schedule.id);
    return true;
  };

  const pruneTerminalHistory = (): boolean => {
    const cutoff = now() - TERMINAL_HISTORY_RETENTION_MS;
    const terminal = [...schedules.values()]
      .filter(isTerminal)
      .sort((left, right) =>
        (right.terminalAt ?? right.createdAt) - (left.terminalAt ?? left.createdAt)
        || right.id.localeCompare(left.id));
    let changed = false;
    terminal.forEach((schedule, index) => {
      if ((schedule.terminalAt ?? schedule.createdAt) >= cutoff && index < MAX_TERMINAL_HISTORY_RECORDS) return;
      clearTimer(schedule.id);
      schedules.delete(schedule.id);
      changed = true;
    });
    return changed;
  };

  const expire = async (schedule: ChatScheduledWorkRecord): Promise<void> => {
    markTerminal(schedule, "cancelled");
    clearTimer(schedule.id);
    pruneTerminalHistory();
    await persist();
    await emitTransition(schedule, "cancelled");
  };

  /**
   * A row upserted while its old copy was being delivered inherits `fired` with
   * nobody left to settle it. Put it back to waiting; `moveDue` spends an
   * occurrence the old delivery used, otherwise its deadline stays.
   */
  const settleReplacement = async (current: ChatScheduledWorkRecord, moveDue: boolean): Promise<void> => {
    // Its upsert could not arm it while the old copy was in flight; arm it now.
    if (current.status !== "fired") {
      arm(current);
      return;
    }
    current.status = isEffectivelyPaused(current) ? "paused" : "scheduled";
    if (moveDue && current.kind === "cron" && current.fireAt != null && current.fireAt <= now()) {
      current.fireAt = nextCronOccurrence(current, now());
    }
    await persist();
    await emitTransition(current, current.status);
    arm(current);
  };

  const processDue = async (scheduleId: string, overdueWhenArmed: boolean): Promise<void> => {
    if (disposed || inFlight.has(scheduleId)) return;
    const schedule = schedules.get(scheduleId);
    if (!schedule || (schedule.status !== "scheduled" && schedule.status !== "paused")) return;

    const currentTime = now();
    if (isExpired(schedule, currentTime)) {
      await expire(schedule);
      return;
    }
    if (schedule.fireAt == null || schedule.fireAt > currentTime) {
      arm(schedule);
      return;
    }

    if (options.sessionState(schedule.sessionId) !== "active") {
      if (!quarantineInactiveProviderSchedule(schedule)) {
        markTerminal(schedule, "cancelled");
        pruneTerminalHistory();
      }
      clearTimer(schedule.id);
      await persist();
      await emitTransition(schedule, schedule.status);
      return;
    }

    if (isEffectivelyPaused(schedule)) {
      if (schedule.status !== "paused") {
        schedule.status = "paused";
        await persist();
        await emitTransition(schedule, "paused");
      }
      return;
    }

    // Busy targets stay claimable until their next safe turn boundary. This
    // check must happen before the durable row transitions to `fired`: Claude's
    // native turn can otherwise arrive in the small persistence window and
    // miss claimNativeFire, leaving both native and ADE delivery active.
    if (isDeferred(options.shouldDefer?.(cloneSchedule(schedule)))) {
      armBusyDeferRetry(schedule);
      return;
    }

    // The check runs before the claim: a brain that dies mid-check (up to a
    // minute) then leaves no claim behind for the others to wait on. Brains
    // sharing a project may each run it; the claim still picks one verdict.
    let checkRun: ChatScheduledWorkCheckRun | null = null;
    if (schedule.kind === "cron" && schedule.check && options.runCheck) {
      inFlight.add(scheduleId);
      try {
        checkRun = await options.runCheck(cloneSchedule(schedule));
      } catch (error) {
        checkRun = { ok: false, detail: error instanceof Error ? error.message : String(error) };
      } finally {
        inFlight.delete(scheduleId);
      }
      // A cancel, a pause or a replacement can land while the check runs; it wins.
      if (disposed || schedules.get(scheduleId) !== schedule || schedule.status !== "scheduled") return;
      // So can the chat ending: rerun from the top, which settles an ended chat's row.
      if (options.sessionState(schedule.sessionId) !== "active") {
        await processDue(scheduleId, overdueWhenArmed);
        return;
      }
      // A long check can run past the routine's expiry.
      if (isExpired(schedule)) {
        await expire(schedule);
        return;
      }
      // The chat can get busy during a long check.
      if (isDeferred(options.shouldDefer?.(cloneSchedule(schedule)))) {
        armBusyDeferRetry(schedule);
        return;
      }
    }

    // One delivery per chat at a time. Two wakes due on the same tick both
    // pass shouldDefer before either turn starts, and the second then fails as
    // "Turn already active" after its occurrence (and its check's news) was
    // spent. The later one waits and is deferred by the busy turn instead.
    if (deliveryHeld(schedule.sessionId)) {
      armBusyDeferRetry(schedule);
      return;
    }
    if (options.claimFire && !options.claimFire(cloneSchedule(schedule))) {
      await followClaimOwner(schedule);
      return;
    }

    // Taken only once a wake is decided (below); a quiet check holds nothing.
    let delivery: { startedAt: number } | null = null;
    try {
      inFlight.add(scheduleId);
      let checkWake: ChatScheduledWorkCheckWake | undefined;
      // An undelivered wake must stay news for the next attempt, so its check state is put back.
      const previousCheck = snapshotCheckState(schedule);
      if (checkRun) {
        const run = checkRun;
        const decision = decideScheduledWorkCheck(schedule, run);
        // A check that wakes is stamped with the fire's own time, so a reader can
        // tell it from a later quiet one.
        setCheckState(schedule, {
          checkHash: decision.checkHash,
          checkFailing: decision.checkFailing,
          lastCheckedAt: decision.wake ? currentTime : now(),
        });
        if (!decision.wake) {
          // Nothing new: the occurrence is spent without a turn. Its claim
          // stays, so another brain follows the moved fireAt instead.
          const previousFireAt = schedule.fireAt;
          schedule.fireAt = nextCronOccurrence(schedule, now());
          inFlight.delete(scheduleId);
          try {
            await persist();
          } catch (error) {
            // Unsaved: give up the claim (keyed by the old occurrence), put the
            // occurrence and its check state back and try again soon, like an
            // undelivered wake. A replacement row armed its own timer.
            options.releaseFire?.({ ...cloneSchedule(schedule), fireAt: previousFireAt });
            if (schedules.get(scheduleId) === schedule) {
              schedule.fireAt = previousFireAt;
              setCheckState(schedule, previousCheck);
              armBusyDeferRetry(schedule);
            }
            throw error;
          }
          await emitTransition(schedule, schedule.status);
          // A replacement row armed its own timer; re-arm only the stored row.
          if (schedules.get(scheduleId) === schedule) arm(schedule);
          return;
        }
        checkWake = {
          because: decision.because ?? "changed",
          detail: run.detail,
          ...(run.exitCode !== undefined ? { exitCode: run.exitCode } : {}),
        };
      }
      // No await since deliveryHeld() above, so no other wake took the chat meanwhile.
      delivery = { startedAt: now() };
      deliveringSessions.set(schedule.sessionId, delivery);
      const lateThresholdMs = nativeFireGraceMs(schedule) + TIMER_LATE_TOLERANCE_MS;
      const late = overdueWhenArmed || currentTime - schedule.fireAt > lateThresholdMs;
      const previousLastFiredAt = schedule.lastFiredAt;
      const previousLateFlag = schedule.lateFlag;
      schedule.status = "fired";
      schedule.lastFiredAt = currentTime;
      schedule.lateFlag = late;
      // A replacement copied this attempt's fields; when nothing reached the
      // chat, the check's news and the last-fired time go back on it too.
      const undoUndeliveredOn = (replacement: ChatScheduledWorkRecord): void => {
        if (replacement.check === schedule.check && replacement.checkHash === schedule.checkHash) {
          setCheckState(replacement, previousCheck);
        }
        if (replacement.lastFiredAt === currentTime) {
          if (previousLastFiredAt == null) delete replacement.lastFiredAt;
          else replacement.lastFiredAt = previousLastFiredAt;
        }
      };
      try {
        await persist();
      } catch (error) {
        // Nothing was delivered: give the occurrence back so a later attempt,
        // here or in another brain, can claim it.
        schedule.status = "scheduled";
        if (previousLastFiredAt == null) delete schedule.lastFiredAt;
        else schedule.lastFiredAt = previousLastFiredAt;
        schedule.lateFlag = previousLateFlag;
        setCheckState(schedule, previousCheck);
        inFlight.delete(scheduleId);
        options.releaseFire?.(cloneSchedule(schedule));
        armBusyDeferRetry(schedule);
        throw error;
      }
      await emitTransition(schedule, "fired");

      // A cancel (a user message, a superseding schedule) can land inside those
      // awaits. The row is the durable record of intent; once it is cancelled,
      // delivery must not happen. Re-read it rather than trust the pre-await
      // snapshot, and release the in-flight claim before returning so this id can
      // arm again later.
      const afterPersist = schedules.get(scheduleId);
      if (afterPersist !== schedule) {
        // Replaced: nothing went out, so the occurrence goes back and the new row runs on its own terms.
        inFlight.delete(scheduleId);
        options.releaseFire?.(cloneSchedule(schedule));
        if (afterPersist) {
          if (afterPersist.status === "fired") undoUndeliveredOn(afterPersist);
          await settleReplacement(afterPersist, false);
        }
        return;
      }
      if (afterPersist.status !== "fired") {
        inFlight.delete(scheduleId);
        return;
      }

      let complete = false;
      let retry = false;
      let outcomeSummary: string | undefined;
      try {
        const result = await options.fire(cloneSchedule(schedule), { late, ...(checkWake ? { check: checkWake } : {}) });
        complete = result != null && "complete" in result && result.complete === true;
        retry = result != null && "retry" in result && result.retry === true;
        if (result != null && "outcomeSummary" in result && result.outcomeSummary) {
          outcomeSummary = result.outcomeSummary;
        }
      } catch {
        // A delivery may have reached the session before its caller failed. Keep
        // one-shots fired and advance crons so a retry cannot double-deliver.
      } finally {
        inFlight.delete(scheduleId);
      }

      const current = schedules.get(scheduleId);
      if (!current || current.status === "cancelled" || current.status === "done") return;
      // Replaced mid-delivery: the old result settles only the old occurrence's
      // claim. A delivered one-shot settles below as usual, so it never sends twice.
      if (current !== schedule && (retry || current.kind === "cron")) {
        if (retry) {
          options.releaseFire?.(cloneSchedule(schedule));
          if (current.status === "fired") undoUndeliveredOn(current);
        }
        await settleReplacement(current, !retry);
        return;
      }
      if (retry) {
        options.releaseFire?.(cloneSchedule(current));
        current.status = isEffectivelyPaused(current) ? "paused" : "scheduled";
        if (previousLastFiredAt == null) delete current.lastFiredAt;
        else current.lastFiredAt = previousLastFiredAt;
        current.lateFlag = previousLateFlag;
        setCheckState(current, previousCheck);
        delete current.activeTurnId;
        try {
          await persist();
        } catch (error) {
          // The wake was refused, so it is safe to try again; without this the row has no timer.
          if (current.status === "scheduled") armBusyDeferRetry(current);
          throw error;
        }
        await emitTransition(current, current.status);
        if (current.status === "scheduled") armBusyDeferRetry(current);
        return;
      }
      if (outcomeSummary) current.outcomeSummary = outcomeSummary;
      if (current.kind !== "cron") {
        if (!complete) return;
        markTerminal(current, "done");
        pruneTerminalHistory();
        await persist();
        await emitTransition(current, "done");
        return;
      }

      current.fireAt = nextCronOccurrence(current, now());
      current.status = isEffectivelyPaused(current) ? "paused" : "scheduled";
      await persist();
      await emitTransition(current, current.status);
      arm(current);
    } finally {
      if (delivery && deliveringSessions.get(schedule.sessionId) === delivery) {
        deliveringSessions.delete(schedule.sessionId);
      }
    }
  };

  /**
   * Another brain claimed this occurrence. Its delivery may still be retried
   * or never start, so settle nothing on its behalf: adopt the outcome it
   * persisted (started, finished, or a cron moved to its next occurrence) and
   * check again later until there is one.
   */
  const followClaimOwner = async (schedule: ChatScheduledWorkRecord): Promise<void> => {
    clearTimer(schedule.id);
    let persisted: ChatScheduledWorkRecord | undefined;
    try {
      persisted = normalizeState(await options.loadState()).schedules
        .find((candidate) => candidate.id === schedule.id);
    } catch {
      // Unreadable shared state: look again at the next check.
    }
    // A cron stays armed here for its later occurrences, so wait for the owner
    // to move it on; a one-shot the owner started is settled by the owner. An
    // older fireAt is a stale write, not the owner's outcome.
    const ownerMoved = persisted != null && (
      isTerminal(persisted)
      || (persisted.fireAt != null && schedule.fireAt != null && persisted.fireAt > schedule.fireAt)
      || (persisted.status === "fired" && schedule.kind !== "cron")
    );
    if (!ownerMoved || !persisted || schedules.get(schedule.id) !== schedule) {
      armBusyDeferRetry(schedule);
      return;
    }
    schedule.status = persisted.status;
    schedule.fireAt = persisted.fireAt;
    schedule.lastFiredAt = persisted.lastFiredAt;
    schedule.lateFlag = persisted.lateFlag;
    schedule.terminalAt = persisted.terminalAt;
    // The owner ran the check too; keep its verdict so this brain doesn't report the same news again.
    setCheckState(schedule, snapshotCheckState(persisted));
    if (isTerminal(schedule)) pruneTerminalHistory();
    else if (schedule.status === "scheduled") arm(schedule);
    await emitTransition(schedule, schedule.status);
  };

  const armBusyDeferRetry = (schedule: ChatScheduledWorkRecord): void => {
    clearTimer(schedule.id);
    if (disposed || inFlight.has(schedule.id) || schedule.status !== "scheduled") return;
    const retryAt = now() + BUSY_DEFER_RETRY_MS;
    const nextAt = schedule.expiresAt == null
      ? retryAt
      : Math.min(retryAt, schedule.expiresAt);
    const handle = timers.setTimeout(() => {
      timerHandles.delete(schedule.id);
      void processDue(schedule.id, false).catch(() => undefined);
    }, Math.max(0, nextAt - now()));
    timerHandles.set(schedule.id, handle);
  };

  const arm = (schedule: ChatScheduledWorkRecord): void => {
    clearTimer(schedule.id);
    if (disposed || inFlight.has(schedule.id) || schedule.status !== "scheduled") return;
    // Claude normally fires at fireAt (plus provider jitter). ADE waits through
    // this grace window so claimNativeFire can claim the row first; this timer
    // remains the backstop for busy, skipped, or dead provider processes.
    const providerAdjustedFireAt = schedule.fireAt == null
      ? undefined
      : schedule.fireAt + nativeFireGraceMs(schedule);
    const nextAt = schedule.expiresAt == null
      ? providerAdjustedFireAt
      : providerAdjustedFireAt == null
        ? schedule.expiresAt
        : Math.min(providerAdjustedFireAt, schedule.expiresAt);
    if (nextAt == null || !Number.isFinite(nextAt)) return;

    const currentTime = now();
    const overdueWhenArmed = providerAdjustedFireAt != null && providerAdjustedFireAt < currentTime;
    const delay = Math.min(MAX_TIMER_DELAY_MS, Math.max(0, nextAt - currentTime));
    const handle = timers.setTimeout(() => {
      timerHandles.delete(schedule.id);
      void processDue(schedule.id, overdueWhenArmed).catch(() => undefined);
    }, delay);
    timerHandles.set(schedule.id, handle);
  };

  /**
   * After a restart: whether a one-shot that was claimed never reached its
   * chat. A turn starts within moments of the fire, so one claimed just now may
   * still be another brain's delivery in progress; it is looked at again once
   * that window has passed. A delivery that may have happened is never redone.
   */
  const unstartedFireToGiveBack = async (
    schedule: ChatScheduledWorkRecord,
  ): Promise<"give_back" | "keep" | "wait"> => {
    if (schedule.activeTurnId || !options.wakeMessageRecorded) return "keep";
    const remainingMs = (schedule.lastFiredAt ?? 0) + UNSTARTED_FIRE_SETTLE_MS - now();
    if (remainingMs > 0) {
      clearTimer(schedule.id);
      timerHandles.set(schedule.id, timers.setTimeout(() => {
        timerHandles.delete(schedule.id);
        void reconcileSchedule(schedule).catch(() => undefined);
      }, remainingMs));
      return "wait";
    }
    try {
      const recorded = await options.wakeMessageRecorded(cloneSchedule(schedule));
      // A cancel or a starting turn can land during the read; it decides then.
      if (schedules.get(schedule.id) !== schedule || schedule.status !== "fired" || schedule.activeTurnId) return "wait";
      return recorded ? "keep" : "give_back";
    } catch {
      return schedules.get(schedule.id) !== schedule || schedule.status !== "fired" || schedule.activeTurnId ? "wait" : "keep";
    }
  };

  const reconcileSchedule = async (schedule: ChatScheduledWorkRecord): Promise<void> => {
    if (schedule.status === "done" || schedule.status === "cancelled") return;
    if (isExpired(schedule)) {
      markTerminal(schedule, "cancelled");
      pruneTerminalHistory();
      await persist();
      await emitTransition(schedule, "cancelled");
      return;
    }
    if (options.sessionState(schedule.sessionId) !== "active") {
      if (!quarantineInactiveProviderSchedule(schedule)) {
        markTerminal(schedule, "cancelled");
        pruneTerminalHistory();
      }
      await persist();
      await emitTransition(schedule, schedule.status);
      return;
    }

    if (schedule.status === "fired") {
      if (schedule.kind === "cron") {
        schedule.fireAt = nextCronOccurrence(schedule, Math.max(now(), schedule.lastFiredAt ?? 0));
        schedule.status = isEffectivelyPaused(schedule) ? "paused" : "scheduled";
      } else {
        // A persisted fired one-shot was already claimed before the previous
        // process exited. Hand back one whose turn never started; complete the
        // rest without delivery so restore preserves at-most-once semantics.
        const giveBack = await unstartedFireToGiveBack(schedule);
        if (giveBack === "wait") return;
        if (giveBack === "give_back") {
          options.releaseFire?.(cloneSchedule(schedule));
          schedule.status = isEffectivelyPaused(schedule) ? "paused" : "scheduled";
          delete schedule.lastFiredAt;
          delete schedule.activeTurnId;
          await persist();
          await emitTransition(schedule, schedule.status);
          arm(schedule);
          return;
        }
        markTerminal(schedule, "done");
        pruneTerminalHistory();
      }
      delete schedule.activeTurnId;
      await persist();
      await emitTransition(schedule, schedule.status);
    } else if (schedule.status === "scheduled" || schedule.status === "paused") {
      if (schedule.kind === "cron" && schedule.fireAt == null && schedule.cron) {
        schedule.fireAt = nextChatScheduledCronFireAt(schedule.cron, now(), schedule.timeZone) ?? undefined;
      }
      const nextStatus = isEffectivelyPaused(schedule) ? "paused" : "scheduled";
      if (nextStatus !== schedule.status) {
        schedule.status = nextStatus;
        await persist();
        await emitTransition(schedule, nextStatus);
      }
    }
    arm(schedule);
  };

  const start = async (): Promise<void> => {
    if (started) return;
    if (startPromise) return startPromise;
    if (disposed) throw new Error("Chat scheduled work scheduler has been disposed");

    startPromise = (async () => {
      const state = normalizeState(await options.loadState());
      schedules.clear();
      pausedSessionIds.clear();
      let migrated = false;
      for (const schedule of state.schedules) {
        // Pre-1.2.27 builds persisted cron-tool placeholders before Claude
        // returned its canonical id. They are never provider jobs and cannot
        // be deleted through CronDelete, so they must never be restored.
        if (schedule.id.startsWith(LEGACY_PROVISIONAL_CRON_PREFIX)) {
          migrated = true;
          continue;
        }
        // Every pre-1.2.27 active row came from Claude scheduled tools but was
        // persisted without provider metadata. Quarantine it instead of
        // deleting or firing it: Claude remains the execution owner, while
        // Settings can cancel it and an authoritative provider snapshot can
        // retire it. `wakeup:<session>` is ADE's local alias, not a provider id.
        if (
          typeof schedule.durable !== "boolean"
          && schedule.status !== "done"
          && schedule.status !== "cancelled"
        ) {
          schedule.pausedFlag = true;
          schedule.status = "paused";
          schedule.durable = true;
          schedule.provider = "claude";
          if (!schedule.id.startsWith("wakeup:")) {
            schedule.providerScheduleId = schedule.id;
          }
          migrated = true;
        }
        schedules.set(schedule.id, schedule);
      }
      for (const sessionId of state.pausedSessionIds) pausedSessionIds.add(sessionId);
      migrated = pruneTerminalHistory() || migrated;
      started = true;
      for (const schedule of schedules.values()) await reconcileSchedule(schedule);
      if (migrated) await persist();
    })();
    return startPromise;
  };

  const updatePauseStatuses = async (sessionId?: string): Promise<void> => {
    const transitions: ChatScheduledWorkRecord[] = [];
    for (const schedule of schedules.values()) {
      if (sessionId != null && schedule.sessionId !== sessionId) continue;
      if (schedule.status !== "scheduled" && schedule.status !== "paused") continue;
      const nextStatus = isEffectivelyPaused(schedule) ? "paused" : "scheduled";
      if (nextStatus === schedule.status) continue;
      schedule.status = nextStatus;
      transitions.push(schedule);
    }
    await persist();
    for (const schedule of transitions) await emitTransition(schedule, schedule.status);
    for (const schedule of schedules.values()) {
      if (sessionId == null || schedule.sessionId === sessionId) arm(schedule);
    }
  };

  return {
    start,

    dispose(): void {
      disposed = true;
      for (const scheduleId of [...timerHandles.keys()]) clearTimer(scheduleId);
    },

    async upsert(input): Promise<ChatScheduledWorkRecord> {
      await start();
      const existing = schedules.get(input.id);
      const schedule: ChatScheduledWorkRecord = {
        ...existing,
        ...input,
        createdAt: input.createdAt ?? existing?.createdAt ?? now(),
        status: input.status ?? existing?.status ?? "scheduled",
        pausedFlag: input.pausedFlag ?? existing?.pausedFlag ?? false,
        lateFlag: input.lateFlag ?? existing?.lateFlag ?? false,
      };
      if (schedule.kind === "cron" && schedule.fireAt == null && schedule.cron) {
        schedule.fireAt = nextChatScheduledCronFireAt(schedule.cron, now(), schedule.timeZone) ?? undefined;
      }
      if (schedule.status === "scheduled" || schedule.status === "paused") {
        schedule.status = isEffectivelyPaused(schedule) ? "paused" : "scheduled";
      }
      if (options.sessionState(schedule.sessionId) !== "active") {
        if (!quarantineInactiveProviderSchedule(schedule)) {
          markTerminal(schedule, "cancelled");
          pruneTerminalHistory();
        }
      } else if (!isTerminal(schedule)) {
        delete schedule.terminalAt;
      } else if (schedule.terminalAt == null) {
        schedule.terminalAt = now();
      }
      schedules.set(schedule.id, schedule);
      await persist();
      await emitTransition(schedule, schedule.status);
      arm(schedule);
      return cloneSchedule(schedule);
    },

    async cancel(scheduleId): Promise<ChatScheduledWorkRecord | null> {
      await start();
      const schedule = schedules.get(scheduleId);
      if (!schedule) return null;
      clearTimer(scheduleId);
      if (schedule.status !== "cancelled") {
        markTerminal(schedule, "cancelled");
        pruneTerminalHistory();
        await persist();
        await emitTransition(schedule, "cancelled");
      }
      return cloneSchedule(schedule);
    },

    async markFired(scheduleId): Promise<ChatScheduledWorkRecord | null> {
      await start();
      const schedule = schedules.get(scheduleId);
      if (!schedule) return null;
      // A fire ADE already claimed for a running turn settles when that turn
      // finishes (`recordTurnFinished`), which also records its outcome.
      if (
        schedule.kind === "cron"
        || isTerminal(schedule)
        || inFlight.has(scheduleId)
        || (schedule.status === "fired" && schedule.activeTurnId)
      ) {
        return cloneSchedule(schedule);
      }
      clearTimer(scheduleId);
      if (schedule.lastFiredAt == null) schedule.lastFiredAt = schedule.fireAt ?? now();
      delete schedule.activeTurnId;
      markTerminal(schedule, "done");
      pruneTerminalHistory();
      await persist();
      await emitTransition(schedule, "done");
      return cloneSchedule(schedule);
    },

    async setSchedulePaused(scheduleId, paused): Promise<ChatScheduledWorkRecord | null> {
      await start();
      const schedule = schedules.get(scheduleId);
      if (!schedule || isTerminal(schedule)) return schedule ? cloneSchedule(schedule) : null;
      const previousStatus = schedule.status;
      schedule.pausedFlag = paused;
      if (schedule.status === "scheduled" || schedule.status === "paused") {
        schedule.status = isEffectivelyPaused(schedule) ? "paused" : "scheduled";
      }
      await persist();
      if (schedule.status !== previousStatus) await emitTransition(schedule, schedule.status);
      arm(schedule);
      return cloneSchedule(schedule);
    },

    async runNow(scheduleId): Promise<{ fired: boolean; reason?: string }> {
      await start();
      const schedule = schedules.get(scheduleId);
      if (!schedule) return { fired: false, reason: "That scheduled item no longer exists." };
      if (isTerminal(schedule)) return { fired: false, reason: "That scheduled item has already finished." };
      if (inFlight.has(scheduleId) || schedule.status === "fired") {
        return { fired: false, reason: "It is running right now." };
      }
      if (options.sessionState(schedule.sessionId) !== "active") {
        return { fired: false, reason: "Its chat has ended." };
      }
      const deferred = options.shouldDefer?.(cloneSchedule(schedule));
      if (isDeferred(deferred)) {
        return { fired: false, reason: typeof deferred === "object" ? deferred.reason : CHAT_BUSY_REASON };
      }
      // Another wake is being sent to this chat right now.
      if (deliveryHeld(schedule.sessionId)) return { fired: false, reason: CHAT_BUSY_REASON };
      // The same shared claim a timer fire takes, on the occurrence this run
      // stands in for: another brain's timer (or its own Run now) for it then
      // loses the claim instead of delivering a second time.
      const claimed = cloneSchedule(schedule);
      if (options.claimFire && !options.claimFire(claimed)) {
        return { fired: false, reason: `Another ${BRAND.NAME} is running it right now.` };
      }
      inFlight.add(scheduleId);
      clearTimer(scheduleId);
      // No await since deliveryHeld() above; released once the send returns.
      const delivery = { startedAt: now() };
      deliveringSessions.set(schedule.sessionId, delivery);
      const releaseDelivery = (): void => {
        if (deliveringSessions.get(schedule.sessionId) === delivery) deliveringSessions.delete(schedule.sessionId);
      };
      const previousStatus = schedule.status;
      const previousLastFiredAt = schedule.lastFiredAt;
      const previousFireAt = schedule.fireAt;
      // A cron's occurrence stays where it was unless it came due meanwhile;
      // its claim goes back then, or the real fire would find it taken.
      const releaseUnusedClaim = (current: ChatScheduledWorkRecord | undefined): void => {
        if (!current || current.fireAt === previousFireAt) options.releaseFire?.(claimed);
      };
      schedule.status = "fired";
      schedule.lastFiredAt = now();
      // Outside the delivery's try: a failed save delivered nothing, so the row
      // goes back exactly as it was and the claim is released.
      try {
        await persist();
      } catch (error) {
        schedule.status = previousStatus;
        if (previousLastFiredAt == null) delete schedule.lastFiredAt;
        else schedule.lastFiredAt = previousLastFiredAt;
        inFlight.delete(scheduleId);
        releaseDelivery();
        options.releaseFire?.(claimed);
        arm(schedule);
        return {
          fired: false,
          reason: `${BRAND.NAME} could not save the run, so nothing was sent. ${error instanceof Error ? error.message : String(error)}`,
        };
      }
      let complete = false;
      let retry = false;
      let outcomeSummary: string | undefined;
      try {
        await emitTransition(schedule, "fired");
        const result = await options.fire(cloneSchedule(schedule), { late: false, manual: true });
        complete = result != null && "complete" in result && result.complete === true;
        retry = result != null && "retry" in result && result.retry === true;
        if (result != null && "outcomeSummary" in result && result.outcomeSummary) outcomeSummary = result.outcomeSummary;
      } catch {
        // A delivery may have reached the chat before its caller failed; the
        // row settles the same way a timer fire's would.
      } finally {
        inFlight.delete(scheduleId);
        releaseDelivery();
      }
      const current = schedules.get(scheduleId);
      if (!current || current.status === "cancelled" || current.status === "done") return { fired: !retry };
      if (outcomeSummary) current.outcomeSummary = outcomeSummary;
      if (retry) {
        options.releaseFire?.(claimed);
        current.status = previousStatus;
        if (previousLastFiredAt == null) delete current.lastFiredAt;
        else current.lastFiredAt = previousLastFiredAt;
        delete current.activeTurnId;
        await persist();
        await emitTransition(current, current.status);
        arm(current);
        return { fired: false, reason: "The chat could not take it now. Try again in a moment." };
      }
      if (current.kind === "cron") {
        // The run was extra: the schedule's next occurrence stays where it was,
        // unless it came due during the manual run, which stands in for it.
        if (current.fireAt != null && current.fireAt <= now()) current.fireAt = nextCronOccurrence(current, now());
        releaseUnusedClaim(current);
        current.status = isEffectivelyPaused(current) ? "paused" : "scheduled";
        await persist();
        await emitTransition(current, current.status);
        arm(current);
        return { fired: true };
      }
      // A one-shot run now was its one run. Like a timer fire, it keeps its
      // claim until its turn settles: another brain that still has the row as
      // scheduled must not deliver it a second time.
      if (complete) {
        markTerminal(current, "done");
        pruneTerminalHistory();
        await persist();
        await emitTransition(current, "done");
      }
      return { fired: true };
    },

    async setSessionPaused(sessionId, paused): Promise<void> {
      await start();
      if (paused) pausedSessionIds.add(sessionId);
      else pausedSessionIds.delete(sessionId);
      await updatePauseStatuses(sessionId);
    },


    async refreshGlobalPause(): Promise<void> {
      await start();
      await updatePauseStatuses();
    },

    rearmAfterFreeze(): void {
      // Only waiting rows: a fired row's settle timer or a running one's state stays as it is.
      for (const schedule of schedules.values()) {
        if (schedule.status === "scheduled") arm(schedule);
      }
    },

    list(sessionId): ChatScheduledWorkRecord[] {
      return [...schedules.values()]
        .filter((schedule) => sessionId == null || schedule.sessionId === sessionId)
        .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
        .map(cloneSchedule);
    },

    isSessionPaused(sessionId): boolean {
      return pausedSessionIds.has(sessionId);
    },

    nextWakeAt(sessionId, globallyPaused = options.isGlobalPaused(), skip): number | null {
      if (globallyPaused || pausedSessionIds.has(sessionId)) return null;
      let next: number | null = null;
      for (const schedule of schedules.values()) {
        if (
          schedule.sessionId !== sessionId ||
          schedule.status !== "scheduled" ||
          schedule.pausedFlag ||
          isExpired(schedule) ||
          schedule.fireAt == null ||
          !Number.isFinite(schedule.fireAt) ||
          skip?.(schedule)
        ) continue;
        next = next == null ? schedule.fireAt : Math.min(next, schedule.fireAt);
      }
      return next;
    },

    claimNativeFire(sessionId, turnId, scheduleId): ChatScheduledWorkRecord | null {
      if (disposed || options.isGlobalPaused() || pausedSessionIds.has(sessionId)) return null;
      const currentTime = now();
      const schedule = [...schedules.values()]
        .filter((candidate) =>
          candidate.sessionId === sessionId
          && (scheduleId == null || candidate.id === scheduleId || candidate.providerScheduleId === scheduleId)
          && (scheduleId != null || (candidate.kind === "cron" && candidate.providerScheduleId != null))
          && candidate.provider === "claude"
          && candidate.status === "scheduled"
          && !candidate.pausedFlag
          && !isExpired(candidate, currentTime)
          && candidate.fireAt != null
          && candidate.fireAt <= currentTime + TIMER_LATE_TOLERANCE_MS)
        .sort((left, right) => (left.fireAt ?? 0) - (right.fireAt ?? 0))[0];
      if (!schedule || options.sessionState(sessionId) !== "active") return null;

      clearTimer(schedule.id);
      inFlight.add(schedule.id);
      schedule.status = "fired";
      schedule.lastFiredAt = currentTime;
      schedule.lateFlag = currentTime - (schedule.fireAt ?? currentTime) > TIMER_LATE_TOLERANCE_MS;
      schedule.activeTurnId = turnId;
      const claimed = cloneSchedule(schedule);
      void (async () => {
        try {
          await persist();
          await emitTransition(schedule, "fired");
          if (schedule.kind === "cron" && schedule.status === "fired") {
            // Only clear the turn we claimed — a newer fire's recordTurnStarted
            // may already own activeTurnId, and its outcome summary must land.
            if (schedule.activeTurnId === turnId) delete schedule.activeTurnId;
            schedule.fireAt = nextCronOccurrence(schedule, currentTime);
            schedule.status = isEffectivelyPaused(schedule) ? "paused" : "scheduled";
            await persist();
            await emitTransition(schedule, schedule.status);
            inFlight.delete(schedule.id);
            arm(schedule);
          }
        } finally {
          inFlight.delete(schedule.id);
        }
      })().catch(() => undefined);
      return claimed;
    },

    async recordTurnStarted(scheduleId, turnId): Promise<void> {
      await start();
      const schedule = schedules.get(scheduleId);
      if (!schedule || schedule.status === "done" || schedule.status === "cancelled") return;
      schedule.activeTurnId = turnId;
      await persist();
    },

    async recordTurnFinished(turnId, outcomeSummary): Promise<void> {
      await start();
      const finished: ChatScheduledWorkRecord[] = [];
      let changed = false;
      for (const schedule of schedules.values()) {
        if (schedule.activeTurnId !== turnId) continue;
        delete schedule.activeTurnId;
        if (outcomeSummary != null) schedule.outcomeSummary = outcomeSummary;
        if (schedule.kind !== "cron" && schedule.status === "fired") {
          markTerminal(schedule, "done");
          finished.push(schedule);
        }
        changed = true;
      }
      if (!changed) return;
      pruneTerminalHistory();
      await persist();
      for (const schedule of finished) await emitTransition(schedule, "done");
    },
  };
}
