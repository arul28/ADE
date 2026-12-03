import {
  adeReviewRemarkKey,
  buildPrWatchWakeCard,
  buildPrWatchWakeText,
  evaluatePrWatch,
  holdPrWatchChanges,
  PR_SHIP_REVIEW_BOT_GRACE_MS,
  PR_WATCH_NO_CHECKS_GRACE_MS,
  summarizePrWatchChanges,
  type PrChatWatchSummary,
  type PrMergeQueueRemoval,
  type PrWatchRemark,
  type PrWatchState,
} from "../../../shared/prWatch";
import type { AgentChatMessageSessionArgs } from "../../../shared/types/chat";
import { isMovedAwayChatError } from "../../../shared/crossMachineMoveLock";
import type { PrActionRun, PrCheck, PrComment, PrEventPayload, PrReview, PrSummary } from "../../../shared/types/prs";
import { isChatToolType } from "../../../shared/sessionSpawnNesting";
import { githubAuthFailureKindOf } from "../github/githubRateLimit";
import type { Logger } from "../logging/logger";
import { getErrorMessage, nowIso } from "../shared/utils";
import { prChatWatchSummary, type PrChatWatchRecord, type PrChatWatchStore } from "./prChatWatchStore";

/** How often every live watch re-reads its PR. */
const PR_WATCH_TICK_MS = 60_000;
/**
 * A watch re-reads checks and comments when the PR row changed, and at least
 * this often otherwise — GitHub does not always bump a PR's `updated_at` for a
 * check run.
 */
const PR_WATCH_DETAIL_REFRESH_MS = 3 * 60_000;
/** Log a failing wake delivery on the first attempt and every this many after. */
const PR_WATCH_DELIVERY_FAILURE_LOG_EVERY = 5;
/**
 * A watch whose wake failed this many times in a row stops holding a resting
 * DAEX Cloud computer awake for its deadlines; it tries again at the next wake.
 */
const PR_WATCH_REST_DEADLINE_FAILURE_LIMIT = 10;

type PrWatchChatState = {
  archived: boolean;
};

export type PrWatchServiceDeps = {
  logger: Logger;
  prService: {
    listAll: () => PrSummary[];
    refresh: (args: { prIds: string[] }) => Promise<PrSummary[]>;
    getChecks: (prId: string) => Promise<PrCheck[]>;
    getComments: (prId: string) => Promise<PrComment[]>;
    getReviews: (prId: string) => Promise<PrReview[]>;
    /** Ship reads the head from the newest run when the PR row lags a push. */
    getActionRuns?: (prId: string) => Promise<PrActionRun[]>;
    /** Absent on an older PR service: the watch then never reports a merge-queue drop. */
    getMergeQueueRemoval?: (prId: string) => Promise<PrMergeQueueRemoval | null>;
    chatWatchStore: PrChatWatchStore;
  };
  /** The chat's row; a missing or non-chat row ends its watch. */
  sessionService: {
    get: (sessionId: string) => { toolType?: string | null; archivedAt?: string | null } | null;
  };
  messageSession: (args: AgentChatMessageSessionArgs) => Promise<unknown>;
  /** Moved-away watches remain armed until the source chat is unlocked. */
  isChatMovedAway?: (sessionId: string) => boolean;
  /**
   * Whether the chat is in the middle of a turn. Built with `chatLivenessReader`
   * by both hosts, like the terminal watch's gate: a chat's persisted session
   * row is not usable for this.
   */
  getChatLiveness?: (sessionId: string) => Promise<{ status?: string | null } | null>;
  emitPrEvent: (event: PrEventPayload) => void;
  getGithubBackgroundPauseUntilMs?: () => number | null | Promise<number | null>;
  tickMs?: number;
  now?: () => number;
};

/**
 * One live PR watch as a resting DAEX Cloud computer hands it to the account
 * server, which watches the PR while the computer sleeps and wakes it on news.
 */
export type PrWatchRestSnapshot = {
  repoOwner: string;
  repoName: string;
  githubPrNumber: number;
  headSha: string | null;
  updatedAt: string | null;
  /** CI on the head still has news to give: running, or not yet reported and not yet told so. */
  checksPending: boolean;
};

/**
 * Whether the watch still waits on CI for the head: GitHub says checks are
 * running, or the watch has seen neither a pass nor a failure and has not yet
 * told the agent that no CI reported.
 */
function prWatchChecksPending(state: PrWatchState, pr: Pick<PrSummary, "checksStatus" | "headSha">): boolean {
  if (pr.checksStatus === "pending") return true;
  // A head the watch has not recorded yet: nothing about its CI has been told.
  if (pr.headSha && state.headSha && pr.headSha !== state.headSha) return true;
  return !state.passed && state.failedChecks.length === 0 && !state.noChecksTold;
}

const parsedMs = (iso: string | null | undefined): number | null => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? at : null;
};

/**
 * When a pass next has news to give that no PR change brings, from the
 * watch's state alone: the no-CI warning (only while the rollup has not
 * settled on passing or failing, as `evaluatePrWatch` requires) and Ship's
 * review-bot grace while it holds news.
 */
function prWatchStateDeadlineAt(
  record: Pick<PrChatWatchRecord, "mode" | "state">,
  pr: Pick<PrSummary, "checksStatus">,
  nowMs: number,
  minAt?: number,
): number | null {
  const { state } = record;
  const deadlines: number[] = [];
  const noChecksSince = parsedMs(state.noChecksSince);
  if (
    noChecksSince !== null && !state.checksSeen && !state.noChecksTold
    && pr.checksStatus !== "passing" && pr.checksStatus !== "failing"
  ) {
    deadlines.push(noChecksSince + PR_WATCH_NO_CHECKS_GRACE_MS);
  }
  const headSeenAt = parsedMs(state.headSeenAt);
  // Past the grace, Ship waits only on CI, which the account server watches.
  if (
    record.mode === "ship" && headSeenAt !== null && headSeenAt + PR_SHIP_REVIEW_BOT_GRACE_MS > nowMs
    && state.held.some((change) => change.kind !== "no_checks")
  ) {
    deadlines.push(headSeenAt + PR_SHIP_REVIEW_BOT_GRACE_MS);
  }
  const live = minAt == null ? deadlines : deadlines.filter((at) => at >= minAt);
  return live.length ? Math.min(...live) : null;
}

type WatchMemory = {
  lastDetailAtMs: number;
  lastPrUpdatedAt: string | null;
  lastHeadSha: string | null;
  deliveryFailures: number;
};

/**
 * A chat is "mid-turn" while its live turn is running. Liveness that cannot be
 * read is not a reason to withhold news: the chat queues the wake itself.
 */
const chatIsMidTurn = async (deps: PrWatchServiceDeps, sessionId: string): Promise<boolean> => {
  try {
    return (await deps.getChatLiveness?.(sessionId))?.status === "active";
  } catch {
    return false;
  }
};

/**
 * GitHub answered and the answer will not change by waiting: the PR or repo is
 * gone, or the account lost access. Rate limits, 5xx, network errors and an
 * expired sign-in all clear up on their own or after a reconnect, so a watch
 * carries on through them.
 */
function isPermanentPrReadFailure(error: unknown): boolean {
  if (githubAuthFailureKindOf(error) === "permission_denied") return true;
  const status = (error as { status?: unknown } | null)?.status;
  return status === 404 || status === 410;
}

function toRemarks(comments: PrComment[] | null, reviews: PrReview[] | null, ignored: Set<string>): {
  remarks: PrWatchRemark[] | null;
  ignored: Set<string>;
} {
  if (comments === null && reviews === null) return { remarks: null, ignored };
  const out: PrWatchRemark[] = [];
  const ignoredWithReviews = new Set(ignored);
  for (const comment of comments ?? []) {
    // ADE records a comment it posted by the id GitHub answered with; the
    // comment list keys the same comment as `issue:<node id>` /
    // `review:<node id>`. Any of the forms marks it as ADE's own.
    const keys = [
      comment.id,
      comment.id.replace(/^(?:issue|review):/, ""),
      comment.nodeId ?? "",
      comment.githubId != null ? String(comment.githubId) : "",
    ].filter(Boolean);
    if (keys.some((key) => ignored.has(key))) ignoredWithReviews.add(comment.id);
    out.push({
      id: comment.id,
      author: comment.author,
      authorIsBot: comment.authorIsBot,
      body: comment.body,
      path: comment.path,
      line: comment.line,
      url: comment.url,
      createdAt: comment.createdAt,
      editedAt: comment.updatedAt,
      kind: comment.source === "review" ? "review_comment" : "comment",
    });
  }
  for (const review of reviews ?? []) {
    if (!review.submittedAt || review.state === "pending") continue;
    const id = `review:${review.submittedAt}:${review.reviewer}`;
    if (ignored.has(adeReviewRemarkKey(review.submittedAt))) ignoredWithReviews.add(id);
    out.push({
      id,
      author: review.reviewer,
      authorIsBot: review.reviewerIsBot,
      body: review.body,
      createdAt: review.submittedAt,
      kind: "review",
      reviewState: review.state,
    });
  }
  return { remarks: out, ignored: ignoredWithReviews };
}

/**
 * The PR Watch / Ship reactor.
 *
 * Every minute, and right away when the PR poller reports a change, it
 * re-reads each live watch's PR, asks `evaluatePrWatch` what the agent has not
 * been told, wakes the chat through the ordinary message path (a wake starts a
 * turn on an idle chat and queues at the boundary of a running one), and only
 * after that delivery succeeds records what was told. A pass whose watch was
 * stopped or restarted meanwhile is discarded by `commitPass`.
 */
export function createPrWatchService(deps: PrWatchServiceDeps) {
  const { logger, prService } = deps;
  const store = prService.chatWatchStore;
  const now = deps.now ?? (() => Date.now());
  const memory = new Map<string, WatchMemory>();
  const inFlight = new Set<string>();
  /** Watches poked mid-pass (armed, switched): they run again right after. */
  const rerun = new Set<string>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let disposed = false;

  const chatStateFor = (sessionId: string): PrWatchChatState | null => {
    const row = deps.sessionService.get(sessionId);
    if (!row || !isChatToolType(row.toolType)) return null;
    return { archived: Boolean(row.archivedAt) };
  };

  /** Clients get the live watch, or null once it has stopped. */
  const emitWatchChanged = (record: PrChatWatchRecord, current: PrChatWatchRecord | null, pr: PrSummary | null) =>
    deps.emitPrEvent({
      type: "pr-chat-watch-changed",
      sessionId: record.sessionId,
      prId: record.prId,
      watch: current && !current.stoppedAt ? prChatWatchSummary(current, { githubPrNumber: pr?.githubPrNumber ?? null }) : null,
    });

  const stopWatch = (record: PrChatWatchRecord, reason: Parameters<PrChatWatchStore["stop"]>[1], pr: PrSummary | null) => {
    const stopped = store.stop(record.id, reason);
    memory.delete(record.id);
    emitWatchChanged(record, stopped, pr);
  };

  const runPass = async (record: PrChatWatchRecord, prs: Map<string, PrSummary>, force: boolean): Promise<void> => {
    const chat = chatStateFor(record.sessionId);
    let pr = prs.get(record.prId) ?? null;
    if (!chat || chat.archived) {
      stopWatch(record, "chat_gone", pr);
      return;
    }
    if (deps.isChatMovedAway?.(record.sessionId)) return;
    if (!pr) {
      stopWatch(record, "closed", null);
      return;
    }
    // A settled chat's watch keeps running: settle stops nothing, and the
    // wake's turn takes the chat out of settled.

    const mem = memory.get(record.id) ?? { lastDetailAtMs: 0, lastPrUpdatedAt: null, lastHeadSha: null, deliveryFailures: 0 };
    memory.set(record.id, mem);
    const nowMs = now();

    if (pr.state === "open" || pr.state === "draft") {
      try {
        const refreshed = await prService.refresh({ prIds: [pr.id] });
        pr = refreshed.find((entry) => entry.id === pr!.id) ?? pr;
      } catch (error) {
        logger.debug("prs.watch_refresh_failed", { prId: pr.id, error: getErrorMessage(error) });
      }
    }

    const terminal = pr.state === "merged" || pr.state === "closed";
    const prChanged = pr.updatedAt !== mem.lastPrUpdatedAt || (pr.headSha ?? null) !== mem.lastHeadSha;
    const holding = record.state.held.length > 0;
    const detailDue = force || terminal || prChanged || holding || nowMs - mem.lastDetailAtMs >= PR_WATCH_DETAIL_REFRESH_MS;
    if (!detailDue) return;

    let checks: PrCheck[] | null = null;
    let comments: PrComment[] | null = null;
    let reviews: PrReview[] | null = null;
    // `undefined` = not read this pass. A draft cannot be queued, so it is not asked.
    let mergeQueueRemoval: PrMergeQueueRemoval | null | undefined;
    let permanentlyUnreadable = false;
    if (!terminal) {
      const refusals: unknown[] = [];
      const noteRefusal = (error: unknown): null => {
        refusals.push(error);
        return null;
      };
      [checks, comments, reviews, mergeQueueRemoval] = await Promise.all([
        prService.getChecks(pr.id).catch(noteRefusal),
        prService.getComments(pr.id).catch(() => null),
        prService.getReviews(pr.id).catch(noteRefusal),
        pr.state === "open" && prService.getMergeQueueRemoval
          ? prService.getMergeQueueRemoval(pr.id).catch((error: unknown) => {
            logger.debug("prs.watch_merge_queue_read_failed", { prId: pr!.id, error: getErrorMessage(error) });
            return undefined;
          })
          : Promise.resolve(undefined),
      ]);
      // The comment read swallows its own failures, so checks and reviews decide.
      permanentlyUnreadable = checks === null && reviews === null && refusals.every(isPermanentPrReadFailure);
    } else {
      // The last word before a merge or close still counts.
      [comments, reviews] = await Promise.all([
        prService.getComments(pr.id).catch(() => null),
        prService.getReviews(pr.id).catch(() => null),
      ]);
    }
    mem.lastDetailAtMs = nowMs;
    mem.lastPrUpdatedAt = pr.updatedAt;
    mem.lastHeadSha = pr.headSha ?? null;

    // Ship's review-bot grace counts from the head's first sighting, and the
    // PR row can lag a push that the check results already reflect. The newest
    // Actions run names the head those checks ran on.
    if (record.mode === "ship" && checks && prService.getActionRuns) {
      const runs = await prService.getActionRuns(pr.id).catch(() => null);
      const newest = (runs ?? []).reduce<PrActionRun | null>(
        (latest, run) => (!latest || run.createdAt > latest.createdAt ? run : latest),
        null,
      );
      // The row's conflict answer is about the older head, so it says nothing here.
      if (newest?.headSha && newest.headSha !== pr.headSha) pr = { ...pr, headSha: newest.headSha, mergeConflicts: null };
    }

    const { remarks, ignored } = toRemarks(comments, reviews, store.adeCommentIds(pr.id));
    const evaluated = evaluatePrWatch({
      mode: record.mode,
      state: record.state,
      pr,
      checks,
      remarks,
      ignoredRemarkIds: ignored,
      mergeQueueRemoval,
      watchStartedAt: record.startedAt,
      permanentlyUnreadable,
      nowMs,
    });

    // A chat in the middle of a turn cannot take this yet. Handed over anyway,
    // the wake waits in the queue beside every other update and each one runs
    // its own turn; held here, they arrive as one update when the turn ends.
    // The terminal watch gates on the same liveness.
    const evaluation = evaluated.changes.length > 0
      && await chatIsMidTurn(deps, record.sessionId)
      ? holdPrWatchChanges(evaluated, record.state)
      : evaluated;

    let told: { summary: string; at: string } | null = null;
    if (evaluation.changes.length > 0) {
      const deliveredAt = nowIso();
      const ctx = {
        mode: record.mode,
        pr: {
          githubPrNumber: pr.githubPrNumber,
          githubUrl: pr.githubUrl,
          baseBranch: pr.baseBranch,
          headSha: pr.headSha ?? null,
        },
        changes: evaluation.changes,
        stop: evaluation.stop,
        checks,
      };
      const summary = summarizePrWatchChanges(evaluation.changes);
      try {
        await deps.messageSession({
          sessionId: record.sessionId,
          kind: "wake",
          text: buildPrWatchWakeText(ctx),
          metadata: {
            prWatchWake: {
              watchId: record.id,
              prId: pr.id,
              githubPrNumber: pr.githubPrNumber,
              mode: record.mode,
              card: {
                ...buildPrWatchWakeCard({ ...ctx, watchId: record.id, deliveredAt }),
                navTarget: {
                  kind: "pr",
                  prId: pr.id,
                  prNumber: pr.githubPrNumber,
                  laneId: pr.laneId,
                  repoOwner: pr.repoOwner,
                  repoName: pr.repoName,
                  detailTab: evaluation.changes.some((change) => change.kind === "checks_failed") ? "checks" : "overview",
                },
                actions: [{ id: "open", label: "Open PR", kind: "primary" }],
              },
            },
          },
        });
        mem.deliveryFailures = 0;
        told = { summary, at: deliveredAt };
      } catch (error) {
        if (isMovedAwayChatError(error)) return;
        mem.deliveryFailures += 1;
        if (mem.deliveryFailures === 1 || mem.deliveryFailures % PR_WATCH_DELIVERY_FAILURE_LOG_EVERY === 0) {
          logger.warn("prs.watch_wake_delivery_failed", {
            watchId: record.id,
            sessionId: record.sessionId,
            prId: pr.id,
            attempts: mem.deliveryFailures,
            error: getErrorMessage(error),
          });
        }
        // Nothing is recorded: the same news is offered again next pass.
        return;
      }
    }

    const heldBefore = record.state.held.length > 0;
    const committed = store.commitPass({
      watchId: record.id,
      expectedStartedAt: record.startedAt,
      state: evaluation.next,
      told,
      stopReason: evaluation.stop,
    });
    if (!committed) return;
    if (evaluation.stop) memory.delete(record.id);
    if (told) {
      logger.info("prs.watch_woke_chat", {
        watchId: record.id,
        sessionId: record.sessionId,
        prId: pr.id,
        mode: record.mode,
        changes: evaluation.changes.map((change) => change.kind),
        stop: evaluation.stop,
      });
    }
    const heldAfter = evaluation.next.held.length > 0;
    if (told || evaluation.stop || heldBefore !== heldAfter) {
      emitWatchChanged(record, store.get(record.id), pr);
    }
  };

  const evaluate = async (options: { prIds?: readonly string[]; force?: boolean } = {}): Promise<void> => {
    if (disposed) return;
    // GitHub rate-limited ADE's background reads: wait it out like the poller.
    const pauseUntil = (await deps.getGithubBackgroundPauseUntilMs?.()) ?? 0;
    // A dispose during that await closes the store this pass reads next.
    if (disposed || pauseUntil > now()) return;
    const records = store.list({ activeOnly: true })
      .filter((record) => !options.prIds || options.prIds.includes(record.prId));
    if (records.length === 0) return;
    const prs = new Map(prService.listAll().map((pr) => [pr.id, pr] as const));
    await Promise.all(records.map(async (record) => {
      if (inFlight.has(record.id)) {
        if (options.force) rerun.add(record.id);
        return;
      }
      inFlight.add(record.id);
      try {
        await runPass(record, prs, options.force === true);
      } catch (error) {
        logger.warn("prs.watch_pass_failed", { watchId: record.id, error: getErrorMessage(error) });
      } finally {
        inFlight.delete(record.id);
      }
      if (rerun.delete(record.id)) evaluateInBackground({ prIds: [record.prId], force: true });
    }));
  };

  /**
   * A pass nobody awaits (a tick or an event). Its own per-watch failures are
   * already logged; this catches the store reads around them, which throw once
   * a dispose has closed the database.
   */
  const evaluateInBackground = (options?: { prIds?: readonly string[]; force?: boolean }): void => {
    evaluate(options).catch((error: unknown) => {
      if (disposed) return;
      logger.warn("prs.watch_evaluate_failed", { error: getErrorMessage(error) });
    });
  };

  return {
    start(): void {
      if (timer || disposed) return;
      timer = setInterval(() => {
        evaluateInBackground();
      }, deps.tickMs ?? PR_WATCH_TICK_MS);
      timer.unref?.();
      evaluateInBackground();
    },
    /** A watch just armed takes its first look now, not on the next tick. */
    onPrEvent(event: PrEventPayload): void {
      if (event.type === "pr-chat-watch-changed" && event.watch?.status === "active") {
        evaluateInBackground({ prIds: [event.prId], force: true });
      }
    },
    /** The PR poller saw these PRs change: re-read their watches now. */
    onPullRequestsChanged(prIds: readonly string[]): void {
      if (prIds.length === 0) return;
      evaluateInBackground({ prIds, force: true });
    },
    evaluate,
    /**
     * Every live watch this machine runs, for a DAEX Cloud computer to hand
     * over before it rests. Skips the watches a pass would stop or leave
     * alone (a gone or archived chat, a chat moved to another machine, a
     * missing PR) and PRs already merged or closed.
     */
    listActiveWatchSnapshots(): PrWatchRestSnapshot[] {
      if (disposed) return [];
      const records = store.list({ activeOnly: true });
      if (records.length === 0) return [];
      const prs = new Map(prService.listAll().map((pr) => [pr.id, pr] as const));
      const snapshots: PrWatchRestSnapshot[] = [];
      for (const record of records) {
        const chat = chatStateFor(record.sessionId);
        if (!chat || chat.archived) continue;
        if (deps.isChatMovedAway?.(record.sessionId)) continue;
        const pr = prs.get(record.prId);
        if (!pr || pr.state === "merged" || pr.state === "closed") continue;
        snapshots.push({
          repoOwner: pr.repoOwner,
          repoName: pr.repoName,
          githubPrNumber: pr.githubPrNumber,
          // The head the watch last recorded, not the row's: a push the watch has not
          // evaluated yet then differs from GitHub's head, and the server wakes for it.
          headSha: record.state.headSha ?? pr.headSha ?? null,
          updatedAt: pr.updatedAt || null,
          checksPending: prWatchChecksPending(record.state, pr),
        });
      }
      return snapshots;
    },
    /**
     * The soonest moment a live watch on this machine has news no PR change
     * brings (epoch ms), or null: Ship's review-bot grace ending, the no-CI
     * warning, a merge or close whose wake still waits to be delivered, or a
     * pushed head no pass has read yet. A DAEX Cloud computer stays awake
     * for it, or wakes for it, since the account server can't see it.
     */
    nextDeadlineAt(minAt?: number): number | null {
      if (disposed) return null;
      const records = store.list({ activeOnly: true });
      if (records.length === 0) return null;
      const prs = new Map(prService.listAll().map((pr) => [pr.id, pr] as const));
      const nowMs = now();
      const retryAt = nowMs + (deps.tickMs ?? PR_WATCH_TICK_MS);
      let soonest: number | null = null;
      for (const record of records) {
        const chat = chatStateFor(record.sessionId);
        if (!chat || chat.archived) continue;
        if (deps.isChatMovedAway?.(record.sessionId)) continue;
        const pr = prs.get(record.prId);
        if (!pr) continue;
        const mem = memory.get(record.id);
        if ((mem?.deliveryFailures ?? 0) >= PR_WATCH_REST_DEADLINE_FAILURE_LIMIT) continue;
        let at: number | null;
        if (pr.state === "merged" || pr.state === "closed") {
          // Still live on a merged or closed PR: its last wake has not been delivered.
          at = retryAt;
        } else if (pr.headSha && pr.headSha !== record.state.headSha && pr.headSha !== mem?.lastHeadSha) {
          at = retryAt;
        } else {
          at = prWatchStateDeadlineAt(record, pr, nowMs, minAt);
        }
        if (at !== null && (minAt == null || at >= minAt) && (soonest === null || at < soonest)) soonest = at;
      }
      return soonest;
    },
    dispose(): void {
      disposed = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

export type PrWatchService = ReturnType<typeof createPrWatchService>;
