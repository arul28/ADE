import type { Logger } from "../logging/logger";
import { createRepeatedFailureGate } from "../logging/repeatedFailure";
import type { createProjectConfigService } from "../config/projectConfigService";
import type { createPrService } from "./prService";
import type { AdeDb } from "../state/kvDb";
import type { PrEventPayload, PrNotificationKind, PrSummary } from "../../../shared/types";
import { nowIso } from "../shared/utils";
import { githubBackgroundRequestPauseUntilMs } from "../github/githubCredentialHealth";
import { BRAND } from "../../../shared/brand";
import { isPrNews, PR_NEWS_MAX_AGE_MS } from "./prNews";

function clampMs(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function jitterMs(value: number): number {
  // +/- 10% jitter to avoid synchronized polling.
  const pct = 0.1;
  const delta = value * pct;
  const rand = (Math.random() * 2 - 1) * delta;
  return Math.max(1000, Math.round(value + rand));
}

function readRateLimitResetAtMs(error: unknown): number | null {
  if (!(error instanceof Error) || !("rateLimitResetAtMs" in error)) return null;
  const value = error.rateLimitResetAtMs;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function isMergeReady(pr: PrSummary): boolean {
  return pr.state === "open"
    && pr.checksStatus === "passing"
    && pr.reviewStatus === "approved"
    && pr.mergeConflicts !== true
    && Math.max(0, pr.behindBaseBy ?? 0) === 0;
}

function normalizeHeadSha(headSha: string | null | undefined): string | null {
  const trimmed = headSha?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

type ChecksFailureMemory = {
  headSha: string | null;
  /** True after this head has been announced red, until checks pass or the head changes. */
  announced: boolean;
};

/**
 * One "checks failing" toast per red stretch.
 *
 * A newer attempt of the same check drops the rollup to `pending` and then
 * back to `failing` within seconds. That is the same failure, so `pending`,
 * `none`, and `not_run` do not re-arm the toast. It arms again when checks
 * actually pass, or when the head commit changes.
 *
 * The first observation of a PR (startup, or a row that just appeared) never
 * announces: `previous === null`. If that observation is already failing, it
 * is remembered so a later pending dip cannot announce a failure the user
 * was not shown entering.
 */
function rememberChecksFailure(
  previous: ChecksFailureMemory | null,
  pr: PrSummary,
): { memory: ChecksFailureMemory; announce: boolean } {
  // A poll that omits the SHA must not forget the commit we already had.
  // Otherwise A → (missing) → B looks like no change and a new red commit stays quiet.
  const headSha = normalizeHeadSha(pr.headSha) ?? previous?.headSha ?? null;
  const headChanged = previous != null
    && previous.headSha != null
    && headSha !== previous.headSha;
  let announced = previous?.announced ?? false;
  if (pr.checksStatus === "passing") announced = false;
  // The first poll of a new head can still be carrying the previous commit's
  // rollup: a webhook writes the SHA before checks are read, and a failed
  // checks fetch keeps the old red. Announcing there attributes the old
  // failure to the new commit, then suppresses the real one. Wait until a
  // later poll still sees that same head failing.
  if (headChanged) announced = false;
  const open = pr.state === "open" || pr.state === "draft";
  const announce = open
    && previous != null
    && !headChanged
    && pr.checksStatus === "failing"
    && !announced;
  if (pr.checksStatus === "failing" && !headChanged) announced = true;
  return { memory: { headSha, announced }, announce };
}

type ReviewAnnouncement = {
  /** The review verdict already announced for the current round, if one was. */
  announcedStatus: "requested" | "changes_requested" | null;
};

/**
 * One "review requested" (and "changes requested") toast per review round.
 *
 * `none` is both a real state (no review required and nobody asked) and the
 * shape an *unknown* verdict takes: a snapshot backfill or a failed GraphQL
 * read writes it, and the next poll that can see GitHub again reports
 * `requested`. Treating that dip as the end of the round re-announced the same
 * review request on every poll — a toast the user could not keep dismissed.
 *
 * A review request belongs to the pull request, not to a commit, so a new head
 * does not start a round: pushing to a PR that is already waiting for review
 * does not ask anyone again. A round ends when a reviewer reaches a verdict
 * (`approved`) or when the verdict moves between `requested` and
 * `changes_requested`, which announces the new one.
 *
 * The first observation of a PR never announces: `previous === null`. If it is
 * already waiting on a review, that is remembered, so a later unknown-verdict
 * dip cannot announce a request the user was not shown entering.
 */
function rememberReviewAnnouncement(
  previous: ReviewAnnouncement | null,
  pr: PrSummary,
): {
  memory: ReviewAnnouncement;
  announceRequested: boolean;
  announceChangesRequested: boolean;
} {
  let announcedStatus = previous?.announcedStatus ?? null;
  // A real verdict ends the round; the next request is news again.
  if (pr.reviewStatus === "approved") announcedStatus = null;
  const open = pr.state === "open" || pr.state === "draft";
  const announceRequested = open
    && previous != null
    && pr.reviewStatus === "requested"
    && announcedStatus !== "requested";
  const announceChangesRequested = open
    && previous != null
    && pr.reviewStatus === "changes_requested"
    && announcedStatus !== "changes_requested";
  if (pr.reviewStatus === "requested" || pr.reviewStatus === "changes_requested") {
    announcedStatus = pr.reviewStatus;
  }
  return { memory: { announcedStatus }, announceRequested, announceChangesRequested };
}

function summarizeNotification(kind: PrNotificationKind): { title: string; message: string } {
  switch (kind) {
    case "opened":
      return {
        title: "Pull request opened",
        message: `A pull request opened and is now tracked by ${BRAND.NAME}.`,
      };
    case "reopened":
      return {
        title: "Pull request reopened",
        message: "This pull request moved back to an open state.",
      };
    case "closed":
      return {
        title: "Pull request closed",
        message: "This pull request was closed without being merged.",
      };
    case "merged":
      return {
        title: "Pull request merged",
        message: "This pull request was merged and closed.",
      };
    case "checks_failing":
      return {
        title: "Checks failing",
        message: "One or more required CI checks failed on this pull request.",
      };
    case "review_requested":
      return {
        title: "Review requested",
        message: "This pull request is waiting on an approving review.",
      };
    case "changes_requested":
      return {
        title: "Changes requested",
        message: "A reviewer requested changes before this pull request can merge.",
      };
    case "merge_ready":
      return {
        title: "Checks passing & approved",
        message: "Required checks are passing and the pull request has approval. Other merge requirements (e.g. base branch currency) may still apply.",
      };
  }
}

function lifecycleNotificationKind(
  previousState: PrSummary["state"] | null,
  currentState: PrSummary["state"],
): PrNotificationKind | null {
  if (previousState == null) {
    return currentState === "open" || currentState === "draft" ? "opened" : null;
  }
  if ((previousState === "closed" || previousState === "merged") && (currentState === "open" || currentState === "draft")) {
    return "reopened";
  }
  if (previousState !== "merged" && currentState === "merged") {
    return "merged";
  }
  if (previousState !== "closed" && currentState === "closed") {
    return "closed";
  }
  return null;
}

/**
 * A close or reopen has no time of its own here, and any later comment moves
 * `updatedAt`, so a baseline read does not announce one.
 */
function isLifecycleNews(kind: PrNotificationKind, pr: PrSummary, isBaseline: boolean): boolean {
  if (kind === "opened") return isPrNews(pr.createdAt);
  if (kind === "merged") return isPrNews(pr.mergedAt ?? pr.updatedAt);
  return !isBaseline && isPrNews(pr.updatedAt);
}

/**
 * Build a fingerprint string from a PR, excluding volatile timing fields
 * (lastSyncedAt, createdAt, updatedAt, projectId) so that the polling
 * loop only fires events when meaningful PR data actually changes.
 */
function getPrFingerprint(pr: PrSummary): string {
  const { projectId: _, lastSyncedAt: _ls, createdAt: _ca, updatedAt: _ua, ...stable } = pr;
  return JSON.stringify(stable);
}

export function createPrPollingService({
  logger,
  prService,
  projectConfigService,
  onEvent,
  onPullRequestsSnapshot,
  onPullRequestsChanged,
  isGithubRelayHealthy,
  getGithubBackgroundPauseUntilMs,
  db,
}: {
  logger: Logger;
  prService: ReturnType<typeof createPrService>;
  projectConfigService: ReturnType<typeof createProjectConfigService>;
  onEvent: (event: PrEventPayload) => void;
  onPullRequestsSnapshot?: (args: {
    prs: PrSummary[];
    polledAt: string;
  }) => void | Promise<void>;
  onPullRequestsChanged?: (args: {
    prs: PrSummary[];
    changedPrs: PrSummary[];
    changes: Array<{
      pr: PrSummary;
      previousState: PrSummary["state"] | null;
      previousChecksStatus: PrSummary["checksStatus"] | null;
      previousReviewStatus: PrSummary["reviewStatus"] | null;
      previousMergeConflicts: boolean | null;
      previousBehindBaseBy: number | null;
      /** This poll announced the PR's head red (the "checks failing" toast's rule). */
      checksFailureAnnounced: boolean;
      prChanged: boolean;
    }>;
    polledAt: string;
  }) => void | Promise<void>;
  /** True while the hosted webhook relay is delivering repository events. */
  isGithubRelayHealthy?: () => boolean;
  /** Restricts quota protection to credentials available to this project. */
  getGithubBackgroundPauseUntilMs?: () => number | null | Promise<number | null>;
  /** Optional database handle used to persist `last_polled_at` per PR for delta polling. */
  db?: AdeDb;
}) {
  const DEFAULT_INTERVAL_MS = 60_000;
  const MIN_INTERVAL_MS = 5_000;
  const MAX_INTERVAL_MS = 5 * 60_000;
  const DISCOVERY_MIN_INTERVAL_MS = 10 * 60_000;
  const RELAY_DISCOVERY_MIN_INTERVAL_MS = 30 * 60_000;
  const RELAY_SAFETY_SWEEP_INTERVAL_MS = 15 * 60_000;
  // Epoch (not "never") so the first tick after start still discovers.
  let lastDiscoveryAtMs = 0;
  const discoveryFailures = createRepeatedFailureGate();

  const readIntervalMs = (): number => {
    const seconds = projectConfigService.get().effective.github?.prPollingIntervalSeconds;
    if (typeof seconds === "number" && Number.isFinite(seconds)) {
      return clampMs(Math.round(seconds * 1000), MIN_INTERVAL_MS, MAX_INTERVAL_MS);
    }
    return DEFAULT_INTERVAL_MS;
  };

  // The per-PR poll cursor lives in memory, not in the replicated
  // `pull_requests.last_polled_at` column: nothing reads it remotely, and
  // cr-sqlite would ship a write per PR per tick to every synced peer (most of
  // a phone's idle sync traffic on a large project). The column stays; a value
  // already there still seeds the cursor.
  const lastPolledAtByPrId = new Map<string, string>();

  const getLastPolledAt = (prId: string): string | null => {
    const inMemory = lastPolledAtByPrId.get(prId);
    if (inMemory) return inMemory;
    if (!db) return null;
    const row = db.get<{ last_polled_at: string | null }>(
      "select last_polled_at from pull_requests where id = ? limit 1",
      [prId],
    );
    return row?.last_polled_at ?? null;
  };

  const setLastPolledAt = (prId: string, iso: string): void => {
    lastPolledAtByPrId.set(prId, iso);
  };

  let stopped = false;
  let started = false;
  let timer: NodeJS.Timeout | null = null;
  let running = false;
  let initialized = false;
  let consecutiveFailures = 0;
  let nextDelayOverrideMs: number | null = null;
  let rateLimitResumeAtMs = 0;
  let lastRelaySafetySweepAtMs = 0;
  let lastPrFingerprint = "";
  const lastFingerprintByPrId = new Map<string, string>();
  const pendingTargetedPrIds = new Set<string>();
  const pendingNewsPrIds = new Set<string>();

  const lastByPrId = new Map<
    string,
    {
      checksStatus: PrSummary["checksStatus"];
      reviewStatus: PrSummary["reviewStatus"];
      state: PrSummary["state"];
      mergeReady: boolean;
      mergeConflicts: boolean | null;
      behindBaseBy: number | null;
      headSha: string | null;
      checksFailureAnnounced: boolean;
      reviewAnnouncedStatus: ReviewAnnouncement["announcedStatus"];
      syncedAtMs: number;
    }
  >();

  /** The last pass that read PRs, and when reading began or began again after a gap. */
  let lastReadAtMs = 0;
  let readingSinceMs = 0;
  /**
   * The first look at a PR after a gap. Like the first poll after a start, it
   * is a baseline: checks and reviews that changed while nobody watched are
   * remembered, not announced. A PR GitHub just sent an event about is news.
   */
  const isFirstReadAfterGap = (previousSyncedAtMs: number): boolean =>
    Date.now() - readingSinceMs <= PR_NEWS_MAX_AGE_MS
    && previousSyncedAtMs < readingSinceMs - PR_NEWS_MAX_AGE_MS;

  const schedule = (delayMs: number) => {
    if (timer) clearTimeout(timer);
    timer = null;
    // A tick that was in flight at dispose ends after it; it must not re-arm.
    if (stopped) return;
    timer = setTimeout(() => void tick(), delayMs);
  };

  const computeBackoffMs = (): number => {
    const base = readIntervalMs();
    if (consecutiveFailures <= 0) return base;
    const factor = Math.min(6, consecutiveFailures);
    return clampMs(base * Math.pow(2, factor), base, MAX_INTERVAL_MS);
  };

  const scheduleImmediatePoll = () => {
    if (stopped || running || rateLimitResumeAtMs > Date.now()) return;
    if (!started) start();
    schedule(0);
  };

  const poke = () => {
    scheduleImmediatePoll();
  };

  /** Read these PRs now. `late`: only old events named them, so what changed may be old too. */
  const reconcilePrs = (prIds: string[], options: { late?: boolean } = {}) => {
    for (const prId of prIds) {
      const normalized = String(prId ?? "").trim();
      if (!normalized) continue;
      pendingTargetedPrIds.add(normalized);
      if (!options.late) pendingNewsPrIds.add(normalized);
    }
    scheduleImmediatePoll();
  };

  const tick = async () => {
    if (stopped) return;
    if (running) {
      schedule(jitterMs(readIntervalMs()));
      return;
    }
    running = true;

    const polledAt = nowIso();
    try {
      const backgroundPauseUntilMs = await Promise.resolve(
        getGithubBackgroundPauseUntilMs
          ? getGithubBackgroundPauseUntilMs()
          : githubBackgroundRequestPauseUntilMs(),
      );
      if (backgroundPauseUntilMs != null && backgroundPauseUntilMs > Date.now()) {
        const untilReset = Math.max(10_000, backgroundPauseUntilMs - Date.now() + 5_000);
        nextDelayOverrideMs = untilReset;
        rateLimitResumeAtMs = Date.now() + untilReset;
        return;
      }
      if (Date.now() - lastReadAtMs > PR_NEWS_MAX_AGE_MS) readingSinceMs = Date.now();
      const targetedPrIds = Array.from(pendingTargetedPrIds);
      pendingTargetedPrIds.clear();
      const relayHealthy = isGithubRelayHealthy?.() === true;
      let existing = prService.listAll();
      // Discovery force-refreshes the whole repo snapshot, which is far
      // heavier than a tracked-PR delta poll, so it runs on a slow cadence
      // instead of every tick. It also runs when PRs are already tracked: a PR
      // an agent opens with `gh pr create` has no row until a snapshot maps it
      // to its lane by branch, and the desktop's focus reconcile only reaches
      // a project open on this computer. A viewer on another machine (or a
      // phone) depends on this sweep to see the PR at all.
      const discoveryIntervalMs = relayHealthy
        ? RELAY_DISCOVERY_MIN_INTERVAL_MS
        : DISCOVERY_MIN_INTERVAL_MS;
      if (Date.now() - lastDiscoveryAtMs >= discoveryIntervalMs) {
        lastDiscoveryAtMs = Date.now();
        try {
          existing = await prService.discoverLanePullRequests();
          discoveryFailures.clear();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          // A sweep that keeps failing the same way (a repository GitHub
          // answers 404 for, a credential without access) warns once; the
          // repeats stay in the local log.
          logger[discoveryFailures.repeated(message) ? "info" : "warn"]("prs.discovery_failed", { error: message });
        }
      }
      if (existing.length === 0) {
        consecutiveFailures = 0;
        lastReadAtMs = Date.now();
        if (!initialized) {
          initialized = true;
          lastByPrId.clear();
          lastFingerprintByPrId.clear();
        }
        if (lastPrFingerprint !== "[]") {
          onEvent({ type: "prs-updated", polledAt, prs: [] });
          lastPrFingerprint = "[]";
        }
        try {
          await onPullRequestsSnapshot?.({ prs: [], polledAt });
        } catch (error) {
          logger.warn("prs.snapshot_hook_failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }

      const hotPrIds = prService.getHotRefreshPrIds();
      if (targetedPrIds.length > 0) {
        await prService.refresh({ prIds: targetedPrIds });
      } else if (relayHealthy) {
        if (Date.now() - lastRelaySafetySweepAtMs >= RELAY_SAFETY_SWEEP_INTERVAL_MS) {
          await prService.refresh();
          lastRelaySafetySweepAtMs = Date.now();
        }
      } else if (hotPrIds.length > 0) {
        await prService.refresh({ prIds: hotPrIds });
      } else {
        await prService.refresh({ background: true });
      }
      lastReadAtMs = Date.now();
      const prs = prService.listAll();
      // Taken with the list, so an event that arrived during the read counts.
      const newsPrIds = new Set(pendingNewsPrIds);
      pendingNewsPrIds.clear();
      try {
        await onPullRequestsSnapshot?.({ prs, polledAt });
      } catch (error) {
        logger.warn("prs.snapshot_hook_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      const fingerprintPrs = [...prs].sort((left, right) => left.id.localeCompare(right.id));

      // Only notify the renderer when PR data actually changed —
      // avoids unnecessary re-render cascades on every poll tick.
      const fingerprint = JSON.stringify(fingerprintPrs.map((p) => getPrFingerprint(p)));
      if (fingerprint !== lastPrFingerprint) {
        onEvent({ type: "prs-updated", polledAt, prs });
        lastPrFingerprint = fingerprint;
      }

      if (!initialized) {
        lastByPrId.clear();
        lastFingerprintByPrId.clear();
        for (const pr of prs) {
          const failure = rememberChecksFailure(null, pr);
          const review = rememberReviewAnnouncement(null, pr);
          lastByPrId.set(pr.id, {
            checksStatus: pr.checksStatus,
            reviewStatus: pr.reviewStatus,
            state: pr.state,
            mergeReady: isMergeReady(pr),
            mergeConflicts: pr.mergeConflicts ?? null,
            behindBaseBy: pr.behindBaseBy ?? null,
            headSha: failure.memory.headSha,
            checksFailureAnnounced: failure.memory.announced,
            reviewAnnouncedStatus: review.memory.announcedStatus,
            syncedAtMs: Date.parse(pr.lastSyncedAt ?? "") || 0,
          });
          lastFingerprintByPrId.set(pr.id, getPrFingerprint(pr));
        }
        initialized = true;
        consecutiveFailures = 0;
        return;
      }

      const changedPrs: PrSummary[] = [];
      const changes: Array<{
        pr: PrSummary;
        previousState: PrSummary["state"] | null;
        previousChecksStatus: PrSummary["checksStatus"] | null;
        previousReviewStatus: PrSummary["reviewStatus"] | null;
        previousMergeConflicts: boolean | null;
        previousBehindBaseBy: number | null;
        checksFailureAnnounced: boolean;
        prChanged: boolean;
      }> = [];
      for (const pr of prs) {
        const prev = lastByPrId.get(pr.id) ?? null;
        const prevFingerprint = lastFingerprintByPrId.get(pr.id) ?? null;
        const nextFingerprint = getPrFingerprint(pr);
        const mergeReady = isMergeReady(pr);
        const failure = rememberChecksFailure(
          prev
            ? { headSha: prev.headSha, announced: prev.checksFailureAnnounced }
            : null,
          pr,
        );
        const review = rememberReviewAnnouncement(
          prev ? { announcedStatus: prev.reviewAnnouncedStatus } : null,
          pr,
        );
        // An announced failure is a change even when no field moved: a new
        // head is only announced on the poll after it appeared, still red.
        const prChanged =
          !prev
          || prevFingerprint !== nextFingerprint
          || prev.checksStatus !== pr.checksStatus
          || prev.reviewStatus !== pr.reviewStatus
          || prev.state !== pr.state;
        if (prChanged || failure.announce) {
          changedPrs.push(pr);
          changes.push({
            pr,
            previousState: prev?.state ?? null,
            previousChecksStatus: prev?.checksStatus ?? null,
            previousReviewStatus: prev?.reviewStatus ?? null,
            previousMergeConflicts: prev?.mergeConflicts ?? null,
            previousBehindBaseBy: prev?.behindBaseBy ?? null,
            checksFailureAnnounced: failure.announce,
            prChanged,
          });
        }
        const isBaseline = prev != null && !newsPrIds.has(pr.id) && isFirstReadAfterGap(prev.syncedAtMs);
        const shouldNotifyStatusKind = (kind: PrNotificationKind): boolean => {
          if (pr.state !== "open" && pr.state !== "draft") return false;
          if (!prev || isBaseline) return false;
          if (kind === "checks_failing") return failure.announce;
          if (kind === "review_requested") return review.announceRequested;
          if (kind === "changes_requested") return review.announceChangesRequested;
          if (kind === "merge_ready") return prev.mergeReady !== true && mergeReady === true && pr.state === "open";
          return false;
        };

        const changedTo = lifecycleNotificationKind(prev?.state ?? null, pr.state);
        const lifecycleKind = changedTo && isLifecycleNews(changedTo, pr, isBaseline) ? changedTo : null;
        const kinds: PrNotificationKind[] = [
          ...(lifecycleKind ? [lifecycleKind] : []),
          "checks_failing",
          "review_requested",
          "changes_requested",
          "merge_ready",
        ];
        for (const kind of kinds) {
          if (kind !== lifecycleKind && !shouldNotifyStatusKind(kind)) continue;
          const summary = summarizeNotification(kind);
          onEvent({
            type: "pr-notification",
            polledAt,
            kind,
            laneId: pr.laneId,
            prId: pr.id,
            prNumber: pr.githubPrNumber,
            title: summary.title,
            prTitle: pr.title ?? null,
            githubUrl: pr.githubUrl,
            message: summary.message,
            state: pr.state,
            checksStatus: pr.checksStatus,
            reviewStatus: pr.reviewStatus,
            repoOwner: pr.repoOwner ?? null,
            repoName: pr.repoName ?? null,
            headBranch: pr.headBranch ?? null,
            baseBranch: pr.baseBranch ?? null
          });
        }

        lastByPrId.set(pr.id, {
          checksStatus: pr.checksStatus,
          reviewStatus: pr.reviewStatus,
          state: pr.state,
          mergeReady,
          mergeConflicts: pr.mergeConflicts ?? null,
          behindBaseBy: pr.behindBaseBy ?? null,
          headSha: failure.memory.headSha,
          checksFailureAnnounced: failure.memory.announced,
          reviewAnnouncedStatus: review.memory.announcedStatus,
          syncedAtMs: Date.parse(pr.lastSyncedAt ?? "") || 0,
        });
        lastFingerprintByPrId.set(pr.id, nextFingerprint);
      }

      if (changedPrs.length > 0) {
        try {
          await onPullRequestsChanged?.({
            prs,
            changedPrs,
            changes,
            polledAt,
          });
        } catch (error) {
          logger.warn("prs.changed_hook_failed", {
            error: error instanceof Error ? error.message : String(error),
            prIds: changedPrs.map((pr) => pr.id),
          });
        }
      }

      // Drop any PRs removed from the DB.
      const seen = new Set(prs.map((pr) => pr.id));
      for (const prId of Array.from(lastByPrId.keys())) {
        if (!seen.has(prId)) {
          lastByPrId.delete(prId);
          lastFingerprintByPrId.delete(prId);
          lastPolledAtByPrId.delete(prId);
        }
      }

      // Update last_polled_at cursor per PR. Enables delta polling on the next tick:
      // callers can pass `since=last_polled_at` when fetching review threads / comments.
      for (const pr of prs) {
        setLastPolledAt(pr.id, polledAt);
      }

      consecutiveFailures = 0;
    } catch (error) {
      // A dispose closes the project database under a running tick.
      if (stopped) return;
      consecutiveFailures += 1;
      logger.warn("prs.poll_failed", { error: error instanceof Error ? error.message : String(error) });

      const resetAtMs = readRateLimitResetAtMs(error);
      if (resetAtMs != null) {
        // Wait until the rate limit actually resets (+ buffer). Don't clamp to MAX_INTERVAL_MS
        // because rate limits can take up to 60 minutes to reset.
        const untilReset = Math.max(10_000, resetAtMs - Date.now() + 5_000);
        nextDelayOverrideMs = untilReset;
        rateLimitResumeAtMs = Date.now() + untilReset;
      }
    } finally {
      running = false;
      if (stopped) {
        // Nothing to schedule, and the store may already be closed.
      } else if (pendingTargetedPrIds.size > 0 && rateLimitResumeAtMs <= Date.now()) {
        schedule(0);
      } else {
        const relayHealthy = isGithubRelayHealthy?.() === true;
        const hotDelay = relayHealthy ? null : prService.getHotRefreshDelayMs();
        const relaySafetyDelay = relayHealthy
          ? Math.max(1_000, RELAY_SAFETY_SWEEP_INTERVAL_MS - (Date.now() - lastRelaySafetySweepAtMs))
          : null;
        const base = consecutiveFailures > 0
          ? computeBackoffMs()
          : hotDelay ?? relaySafetyDelay ?? computeBackoffMs();
        const delay = jitterMs(Math.max(base, nextDelayOverrideMs ?? 0));
        nextDelayOverrideMs = null;
        if (rateLimitResumeAtMs > 0 && Date.now() >= rateLimitResumeAtMs) {
          rateLimitResumeAtMs = 0;
        }
        schedule(delay);
      }
    }
  };

  const start = () => {
    if (stopped || started) return;
    started = true;
    // PR polling is a background enhancement, not launch-critical work.
    // Give the rest of the app time to settle before the first GitHub refresh.
    schedule(12_000);
  };

  return {
    start,
    poke,
    reconcilePrs,
    getLastPolledAt,
    dispose() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    }
  };
}
