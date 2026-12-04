import { useMemo, useSyncExternalStore } from "react";
import { lastNoticeCornerHold, noticeCornerHeld, subscribeNoticeCornerHeld } from "../app/toast/cornerNoticeDock";
import { cloudLaneJobIsLive, type CloudLaneJobSnapshot } from "../../../shared/cloudLaneLife";
import { cloudLaneLifeAvailable } from "./cloudLaneActions";
import {
  cloudLaneJobMarks,
  cloudLaneJobVisible,
  cloudLaneJobsNow,
  subscribeCloudLaneJobs,
  useCloudLaneJobs,
  type CloudLaneJobMark,
} from "./cloudLaneStores";

/** How long a finished job stays in the panel after it ended. */
export const CLOUD_LANE_JOB_PANEL_DONE_MS = 20_000;

/* ── Which jobs this window shows ──────────────────────────────────────── */

/**
 * Jobs the person closed from this panel (live or finished), with the job's
 * turn then (`CloudLaneJobMark.turn`): a hidden job shows again when it fails
 * or starts again (a retry). Failures are dismissed for real instead.
 */
const hiddenHere = new Map<string, number>();
const hiddenListeners = new Set<() => void>();
let hiddenVersion = 0;

export function hideHere(jobIds: readonly string[]): void {
  const marks = cloudLaneJobMarks();
  for (const id of jobIds) hiddenHere.set(id, marks.get(id)?.turn ?? 0);
  hiddenVersion += 1;
  for (const listener of hiddenListeners) listener();
}

function subscribeHidden(listener: () => void): () => void {
  hiddenListeners.add(listener);
  return () => {
    hiddenListeners.delete(listener);
  };
}

function useHiddenVersion(): number {
  return useSyncExternalStore(subscribeHidden, () => hiddenVersion, () => 0);
}

/** The jobs the panel shows, oldest first. Pure. */
function selectPanelJobs(
  jobs: ReadonlyMap<string, CloudLaneJobSnapshot>,
  input: { marks: ReadonlyMap<string, CloudLaneJobMark>; hidden: ReadonlyMap<string, number>; now: number },
): CloudLaneJobSnapshot[] {
  const shown: CloudLaneJobSnapshot[] = [];
  for (const job of jobs.values()) {
    const mark = input.marks.get(job.jobId);
    const hiddenAt = input.hidden.get(job.jobId);
    if ((hiddenAt != null && hiddenAt === (mark?.turn ?? 0)) || job.dismissedAt) continue;
    if (cloudLaneJobIsLive(job)) {
      shown.push(job);
      continue;
    }
    if (job.phase === "failed") {
      if (cloudLaneJobVisible(job, input.now)) shown.push(job);
      continue;
    }
    // Online or cancelled: only a finish this window watched, and only for a beat.
    if (!mark?.seenLive) continue;
    const endedAt = shownSince(job);
    if (Number.isFinite(endedAt) && input.now - endedAt <= CLOUD_LANE_JOB_PANEL_DONE_MS) shown.push(job);
  }
  return shown.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
}

/*
 * How long each finished row has actually been on screen. A row's display
 * period only runs while the notice corner is free: a hold (a browser page
 * covering both corners) stops it, and the next release resumes it with the
 * time it had left, however many holds come and go. A row that had used up
 * its period stays gone.
 */
const finishedVisibility = new Map<string, { used: number; since: number | null }>();

subscribeNoticeCornerHeld(() => {
  const now = Date.now();
  const held = noticeCornerHeld();
  for (const [jobId, entry] of finishedVisibility) {
    // A row that used up its period stays gone; recreated later, it starts from its old end.
    if (entry.used >= CLOUD_LANE_JOB_PANEL_DONE_MS) {
      finishedVisibility.delete(jobId);
      continue;
    }
    if (held && entry.since != null) {
      entry.used += now - entry.since;
      entry.since = null;
    } else if (!held && entry.since == null && entry.used < CLOUD_LANE_JOB_PANEL_DONE_MS) {
      entry.since = now;
    }
  }
});

/**
 * When a finished row's period would have started had it run without
 * pauses: now minus the time it has been on screen. `now - shownSince` is
 * then the visible time used, and `shownSince + DONE_MS` its next expiry.
 */
function shownSince(job: CloudLaneJobSnapshot): number {
  const endedAt = Date.parse(job.endedAt ?? job.updatedAt);
  if (!Number.isFinite(endedAt)) return endedAt;
  const now = Date.now();
  let entry = finishedVisibility.get(job.jobId);
  if (!entry) {
    // First sight of this finish: held, nothing has been seen yet; otherwise
    // it has been showing since it ended (or since the hold it ended in let go).
    const hold = lastNoticeCornerHold();
    const visibleFrom = hold && endedAt >= hold[0] && endedAt <= hold[1] ? hold[1] : endedAt;
    entry = noticeCornerHeld() ? { used: 0, since: null } : { used: 0, since: Math.min(now, visibleFrom) };
    finishedVisibility.set(job.jobId, entry);
    // Bounded: the oldest finishes are long past their period.
    if (finishedVisibility.size > 500) {
      const oldest = finishedVisibility.keys().next().value;
      if (oldest !== undefined) finishedVisibility.delete(oldest);
    }
  }
  return now - (entry.used + (entry.since != null ? now - entry.since : 0));
}

/** When the first finished row of `shown` leaves the panel; null while every row runs or failed. */
function nextExpiryOf(shown: readonly CloudLaneJobSnapshot[]): number | null {
  let soonest: number | null = null;
  for (const job of shown) {
    if (cloudLaneJobIsLive(job) || job.phase === "failed") continue;
    // A held corner shows nothing, so no finished row's period runs out.
    if (noticeCornerHeld()) return null;
    const endedAt = shownSince(job);
    if (!Number.isFinite(endedAt)) continue;
    const at = endedAt + CLOUD_LANE_JOB_PANEL_DONE_MS;
    if (soonest == null || at < soonest) soonest = at;
  }
  return soonest;
}

const panelJobsNow = (now: number) => selectPanelJobs(cloudLaneJobsNow(), { marks: cloudLaneJobMarks(), hidden: hiddenHere, now });

/*
 * One module store for the shell and the panel, kept apart from the job map:
 * a move publishes every progress line, and the shell renders only when
 * "anything to show" flips. One timer waits for the first finished row to
 * leave; when it fires it bumps `panelNow`, which the open panel re-selects
 * with, so the two never keep their own clocks.
 */
const subscribeNothing = () => () => undefined;
let shellVisible = false;
let panelNow = 0;
let shellTimer: number | null = null;
let stopShell: (() => void) | null = null;
const shellListeners = new Set<() => void>();

function recomputeShell(beatEnded: boolean): void {
  if (shellTimer != null) {
    window.clearTimeout(shellTimer);
    shellTimer = null;
  }
  const now = Date.now();
  if (beatEnded) panelNow = now;
  const shown = panelJobsNow(now);
  const expiry = nextExpiryOf(shown);
  if (expiry != null) shellTimer = window.setTimeout(() => recomputeShell(true), Math.max(0, expiry - Date.now()) + 50);
  const next = shown.length > 0;
  if (next === shellVisible && !beatEnded) return;
  shellVisible = next;
  for (const listener of shellListeners) listener();
}

const recomputeOnChange = () => recomputeShell(false);

function subscribeShell(listener: () => void): () => void {
  shellListeners.add(listener);
  if (!stopShell) {
    const offJobs = subscribeCloudLaneJobs(recomputeOnChange);
    const offHidden = subscribeHidden(recomputeOnChange);
    // A hold ending restarts the finished rows' periods from now.
    const offHeld = subscribeNoticeCornerHeld(() => recomputeShell(true));
    stopShell = () => {
      offJobs();
      offHidden();
      offHeld();
      if (shellTimer != null) window.clearTimeout(shellTimer);
      shellTimer = null;
      stopShell = null;
    };
    recomputeShell(false);
  }
  return () => {
    shellListeners.delete(listener);
    if (shellListeners.size === 0) stopShell?.();
  };
}

const readPanelNow = () => panelNow;
const readNoBeat = () => 0;

/** The jobs the corner panel shows now, re-read when a finished row's beat ends (the shell's one timer). */
export function usePanelJobs(): CloudLaneJobSnapshot[] {
  const available = cloudLaneLifeAvailable();
  const jobs = useCloudLaneJobs(available);
  const hidden = useHiddenVersion();
  const beat = useSyncExternalStore(available ? subscribeShell : subscribeNothing, available ? readPanelNow : readNoBeat, readNoBeat);
  return useMemo(
    () => selectPanelJobs(jobs, { marks: cloudLaneJobMarks(), hidden: hiddenHere, now: Date.now() }),
    // `hidden` stands in for the module map it versions, `beat` for the clock; the marks change only with `jobs`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [jobs, hidden, beat],
  );
}

const readShellVisible = () => shellVisible;
const readNotVisible = () => false;

/** Cheap boolean for the app shell: is there anything for the panel to show? */
export function useCloudLaneJobsSlideOutVisible(): boolean {
  const available = cloudLaneLifeAvailable();
  return useSyncExternalStore(
    available ? subscribeShell : subscribeNothing,
    available ? readShellVisible : readNotVisible,
    readNotVisible,
  );
}
