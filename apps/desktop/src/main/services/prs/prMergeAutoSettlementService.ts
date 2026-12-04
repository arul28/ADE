import type { createSessionService } from "../sessions/sessionService";
import type { AdeDb } from "../state/kvDb";
import type { PrEventPayload, PrSummary } from "../../../shared/types";
import {
  getPrMergeAutoSettlementState,
  getSessionLifecycleSettings,
  initializePrMergeAutoSettlementState,
  savePrMergeAutoSettlementState,
} from "../sessions/sessionLifecycleSettings";
import {
  isTrackedAgentCliToolType,
} from "../../../shared/types";
import { isChatToolType } from "../sessions/chatSessionProjection";
import { sessionHasOpenLinkedPrs } from "../../../shared/prChatScope";
import type { AgentChatSessionSummary } from "../../../shared/types";
import { getErrorMessage } from "../shared/utils";
import { isPrNews } from "./prNews";

function isMergeAtOrAfter(mergedAt: string | null | undefined, enabledSince: string): boolean {
  const mergedMs = Date.parse(mergedAt ?? "");
  const enabledMs = Date.parse(enabledSince);
  return Number.isFinite(mergedMs) && Number.isFinite(enabledMs) && mergedMs >= enabledMs;
}

/** Which of a lane's sessions a merged PR is entitled to file. */
type MergeSettlementScope =
  /** The PR declared its chats; settle exactly those. */
  | { kind: "linked"; sessionIds: Set<string> }
  /** The PR declared none; sweep the lane minus what other PRs claim. */
  | { kind: "sweep"; claimedByOtherPrs: Set<string> }
  /** The PR declared none and a sibling is still live; settle nothing. */
  | { kind: "ambiguous" };

/**
 * A PR only carries `chatSessionIds` when it was opened or linked through ADE
 * with a session in hand. PRs created from a terminal (`gh pr create`) or
 * backfilled by GitHub polling arrive with none, and for those the lane-wide
 * sweep is the only thing that ever files their work — so it stays.
 *
 * But a sweep is a guess, and this path deliberately bypasses settlement
 * blockers, so it is bounded to lanes where it cannot be wrong: another live PR
 * in the lane means ownership is genuinely ambiguous and that PR's own merge
 * should file its work, and a session another PR explicitly claims belongs to
 * that PR's lifecycle rather than to this merge.
 *
 * A declaration always wins: when this PR names its sessions we settle exactly
 * those, even if a sibling claims them too.
 */
function resolveMergeSettlementScope(pr: PrSummary, snapshot: PrSummary[]): MergeSettlementScope {
  const declared = new Set(
    (pr.chatSessionIds ?? []).map((sessionId) => String(sessionId ?? "").trim()).filter(Boolean),
  );
  if (declared.size > 0) return { kind: "linked", sessionIds: declared };

  const claimedByOtherPrs = new Set<string>();
  for (const other of snapshot) {
    if (other.id === pr.id || other.laneId !== pr.laneId) continue;
    if (other.state === "open" || other.state === "draft") return { kind: "ambiguous" };
    for (const sessionId of other.chatSessionIds ?? []) {
      const trimmed = String(sessionId ?? "").trim();
      if (trimmed) claimedByOtherPrs.add(trimmed);
    }
  }
  return { kind: "sweep", claimedByOtherPrs };
}

/**
 * The chat liveness fields needed by PR settlement. `status` detects an active
 * turn; `idleSinceAt` proves an origin chat has completed its first turn. An
 * idle state without that timestamp is a newly created chat that has not run.
 */
export type ChatLivenessSummary = Pick<AgentChatSessionSummary, "status"> & {
  idleSinceAt?: string | null;
};

/**
 * The one adapter from the chat service to a `getChatLiveness` callback.
 *
 * Both hosts that own a PR poller wire it — desktop `main.ts` and the brain's
 * `bootstrap.ts` — and in a normal install it is the BRAIN that polls, so a
 * desktop-only copy would protect nobody. Exported so the two cannot drift into
 * disagreeing about what "live" means.
 *
 * Reports only the fields PR settlement consumes, so the adapter does not
 * expose the full chat service summary.
 */
export function chatLivenessReader(
  agentChatService: { getSessionSummary: (sessionId: string) => Promise<AgentChatSessionSummary | null> },
): (sessionId: string) => Promise<ChatLivenessSummary | null> {
  return async (sessionId: string) => {
    const summary = await agentChatService.getSessionSummary(sessionId);
    return summary ? { status: summary.status, idleSinceAt: summary.idleSinceAt ?? null } : null;
  };
}

type PendingOriginFollowup = { pr_id: string; lane_id: string; session_id: string };
type SettleCommitGuard = (sessionId: string) => boolean;

export function createPrMergeAutoSettlementService(args: {
  db: Pick<AdeDb, "getJson" | "setJson"> & Partial<Pick<AdeDb, "get" | "all" | "run" | "runChanged">>;
  projectId?: string;
  sessionService: Pick<ReturnType<typeof createSessionService>, "get" | "list" | "settleSessionsReportingAborts">;
  emitEvent: (event: PrEventPayload) => void;
  /**
   * Liveness for a CHAT session, straight from the chat service — see
   * `chatLivenessReader`, which is how both hosts build it.
   *
   * A chat's persisted `terminal_sessions` row is not usable for this. It holds
   * `status = "running"` between turns on purpose, and `runtimeState` is derived
   * from that column, so a raw row read reports a finished chat as still
   * running forever. `chatSessionProjection` is the only thing that resolves an
   * idle chat, and it resolves it from these two fields.
   *
   * Injected as a narrow callback rather than the whole chat service, matching
   * `chatMentionService.listChatSessions` and `laneTeardownDeps.agentChatService`.
   * Absent, or returning null, means "no evidence of a turn" — see
   * `hasActiveChatTurn`.
   */
  getChatLiveness?: (sessionId: string) => Promise<ChatLivenessSummary | null>;
  logger?: {
    debug: (event: string, meta?: Record<string, unknown>) => void;
    warn?: (event: string, meta?: Record<string, unknown>) => void;
  };
}) {


  /**
   * The currently open or draft PRs in the previous snapshot, so a merge we
   * WATCHED can be told apart from one that was already history when it arrived.
   *
   * `handledPrIds` cannot answer this. It is keyed by `pr.id`, which the GitHub
   * backfill mints with `randomUUID()` per machine — so the same PR carries
   * different ids in different machines' databases and the list never matches
   * across them. Nor can `enabledSince`: it asks "did this merge after we turned
   * the feature on", which is true of every PR merged in the last several weeks.
   *
   * Together those made switching the project tab to another machine announce
   * its entire merge history: that machine reconciles, backfills rows for PRs it
   * had never stored, and every one of them looks brand new and freshly merged.
   *
   * Deliberately in memory. Restarting ADE means we did not watch anything, so
   * treating the first snapshot as history is the correct answer, not a lost
   * one — the same conclusion `lifecycleNotificationKind` reaches when it
   * returns null for a first-sight merged PR.
   */
  // The polling snapshot includes every PR stored for the project, including
  // terminal history. Only currently open or draft PRs can later produce a
  // merge transition, so retain that bounded watch set instead of every state
  // we have ever observed.
  const previouslyWatchablePrIds = new Set<string>();
  /** Merges a past pass watched but could not finish filing: still to announce, however late. */
  const unannouncedMergePrIds = new Set<string>();
  let pendingOriginFollowupCursor: { createdAt: string; laneId: string } | null = null;

  /**
   * The sessions a merged PR may consider, before the archived/settled/tool-type
   * filter that applies to all three scopes.
   *
   * Declared sessions are looked up by id rather than found inside a lane page:
   * the PR named them, so a long-lived lane whose session list runs past the
   * page size must not silently drop the ones it named. Linked chats may live
   * on another lane (GitHub stack members), so this path does not re-filter
   * them back onto the PR's lane.
   *
   * The sweep keeps the bounded listing: it is a guess, and a guess should stay
   * bounded. It also skips chat tool types — chats settle only through explicit
   * edges, and only after every other linked open PR is terminal.
   */
  const candidateSessionsFor = (scope: MergeSettlementScope, pr: PrSummary) => {
    switch (scope.kind) {
      case "ambiguous":
        return [];
      case "linked":
        return [...scope.sessionIds]
          .map((sessionId) => args.sessionService.get(sessionId))
          .filter((session): session is NonNullable<typeof session> => session != null);
      case "sweep":
        return args.sessionService.list({ laneId: pr.laneId, limit: 500 })
          .filter((session) => !scope.claimedByOtherPrs.has(session.id))
          .filter((session) => !isChatToolType(session.toolType));
    }
  };

  /**
   * True only when a chat turn is verifiably running right now.
   *
   * Deliberately the sole reason to defer. The gate mirrors the settle check's
   * own refusal (`settleTurnCheck.ts`), which triggers on a running turn alone,
   * so anything the check would accept must not be held back here: `awaitingInput` is a stable
   * resting state, and no answer to a chat's `terminal_sessions` row is
   * evidence of a turn — that column holds `running` for the life of a tracked
   * CLI terminal and between chat turns, so reading it defers forever and no
   * merged PR is ever settled or announced.
   *
   * No liveness (no `getChatLiveness`, or nothing for this session — every
   * non-chat and tracked-CLI row) leaves ordinary merge handling unchanged.
   * An explicit PR-origin chat separately requires a completed first turn.
   * The settle check remains the backstop for other chats: a running turn
   * refuses the settle, and the poller retries on a later pass.
   *
   * A THROWN read is the one case that is not "no liveness": an unreachable
   * liveness source is not evidence the turn ended, so it counts as active and
   * defers this poll. The settle check fails the same way closed (a turn read
   * that times out refuses rather than files), so the two halves agree; this gate is still the one that keeps the deferral cheap.
   */
  const readChatLiveness = async (sessionId: string): Promise<ChatLivenessSummary | null> => {
    try {
      return await args.getChatLiveness?.(sessionId) ?? null;
    } catch {
      return { status: "active", idleSinceAt: null };
    }
  };

  const hasActiveChatTurn = async (sessionId: string): Promise<boolean> =>
    (await readChatLiveness(sessionId))?.status === "active";

  const readPendingOriginFollowups = (): PendingOriginFollowup[] => {
    const projectId = args.projectId;
    const all = args.db.all;
    if (!projectId || !all) return [];
    const readPage = (after: { createdAt: string; laneId: string } | null) => {
      const cursorSql = after
        ? "and (origin.created_at, origin.lane_id) > (?, ?)"
        : "";
      const params = after ? [projectId, after.createdAt, after.laneId] : [projectId];
      return all<PendingOriginFollowup & { created_at: string }>(
        `select origin.pr_id, origin.lane_id, origin.claimed_session_id as session_id,
                origin.created_at as created_at
           from pull_request_lane_chat_origins origin
           join pull_requests pr on pr.id = origin.pr_id and pr.project_id = origin.project_id
          where origin.project_id = ? and origin.merge_followup_pending = 1
            and origin.claimed_session_id is not null
            and pr.state = 'merged' and pr.detached_at is null
            ${cursorSql}
          order by origin.created_at asc, origin.lane_id asc
          limit 500`,
        params,
      );
    };
    try {
      let rows = readPage(pendingOriginFollowupCursor);
      if (rows.length === 0 && pendingOriginFollowupCursor) {
        pendingOriginFollowupCursor = null;
        rows = readPage(null);
      }
      const last = rows.at(-1);
      pendingOriginFollowupCursor = last
        ? { createdAt: last.created_at, laneId: last.lane_id }
        : null;
      return rows;
    } catch (error) {
      if (!/no such table/i.test(getErrorMessage(error))) {
        args.logger?.warn?.("prs.origin_merge_followup_read_failed", {
          projectId: args.projectId,
          error: getErrorMessage(error),
        });
      }
      return [];
    }
  };

  /**
   * True when the origin's stored lane still matches the live PR, chat edge,
   * and terminal session. A chat moved by `updateMeta({ laneId })` or a PR
   * remapped to another lane leaves the origin pointing at a lane nothing
   * occupies; `claimOriginForSettle` would then reject it after the settle check on
   * every poll, keeping the merged PR permanently unhandled. A stale binding is
   * cleared here and reported false so both the normal path and the handled
   * follow-up skip it instead of retrying forever.
   */
  const originBindingFresh = (origin: PendingOriginFollowup): boolean => {
    const projectId = args.projectId;
    const get = args.db.get;
    const run = args.db.run;
    if (!projectId || !get) return false;
    try {
      const aligned = get<{ ok: number }>(
        `select 1 as ok
           from pull_requests pr, terminal_sessions ts
          where pr.id = ? and pr.project_id = ?
            and ts.id = ?
            and pr.lane_id = ?
            and ts.lane_id = ?
            and exists (
              select 1 from pull_request_chat_sessions edge
               where edge.project_id = ? and edge.pr_id = ?
                 and edge.session_id = ? and edge.lane_id = ?
            )
          limit 1`,
        [
          origin.pr_id, projectId, origin.session_id, origin.lane_id, origin.lane_id,
          projectId, origin.pr_id, origin.session_id, origin.lane_id,
        ],
      );
      if (aligned) return true;
      run?.(
        `update pull_request_lane_chat_origins set merge_followup_pending = 0
          where project_id = ? and pr_id = ? and claimed_session_id = ?`,
        [projectId, origin.pr_id, origin.session_id],
      );
      return false;
    } catch (error) {
      if (/no such table/i.test(getErrorMessage(error))) return false;
      args.logger?.warn?.("prs.origin_binding_check_failed", {
        projectId,
        prId: origin.pr_id,
        sessionId: origin.session_id,
        error: getErrorMessage(error),
      });
      return true;
    }
  };

  /** Indexed point lookup, independent of the bounded follow-up page. */
  const findPendingOriginForSession = (
    sessionId: string,
  ): PendingOriginFollowup | null | undefined => {
    const projectId = args.projectId;
    const get = args.db.get;
    if (!projectId || !get) return null;
    try {
      const origin = get<PendingOriginFollowup>(
        `select origin.pr_id, origin.lane_id, origin.claimed_session_id as session_id
           from pull_request_lane_chat_origins origin
           join pull_requests pr on pr.id = origin.pr_id and pr.project_id = origin.project_id
          where origin.project_id = ? and origin.claimed_session_id = ?
            and origin.merge_followup_pending = 1
            and pr.state = 'merged' and pr.detached_at is null
          limit 1`,
        [projectId, sessionId],
      ) ?? null;
      if (!origin) return null;
      // A stale binding is cleared and treated as "no origin", so the normal
      // path settles the session without the origin commit guard.
      if (!originBindingFresh(origin)) return null;
      return origin;
    } catch (error) {
      if (/no such table/i.test(getErrorMessage(error))) return null;
      args.logger?.warn?.("prs.origin_merge_followup_candidate_read_failed", {
        projectId,
        sessionId,
        error: getErrorMessage(error),
      });
      return undefined;
    }
  };

  const claimOriginForSettle = (origin: PendingOriginFollowup): SettleCommitGuard => {
    const projectId = args.projectId;
    const runChanged = args.db.runChanged;
    return (sessionId) => {
      if (!projectId || !runChanged) return false;
      return runChanged(
      `update pull_request_lane_chat_origins
          set merge_followup_pending = 0
        where project_id = ? and lane_id = ? and pr_id = ?
          and claimed_session_id = ? and merge_followup_pending = 1
          and exists (
            select 1 from pull_requests pr
             where pr.id = pull_request_lane_chat_origins.pr_id
               and pr.project_id = pull_request_lane_chat_origins.project_id
               and pr.lane_id = pull_request_lane_chat_origins.lane_id
               and pr.detached_at is null and pr.state = 'merged'
          )
          and exists (
            select 1 from pull_request_chat_sessions edge
             where edge.project_id = pull_request_lane_chat_origins.project_id
               and edge.pr_id = pull_request_lane_chat_origins.pr_id
               and edge.lane_id = pull_request_lane_chat_origins.lane_id
               and edge.session_id = ?
          )
          and not exists (
            select 1 from pull_request_chat_session_dismissals dismissal
             where dismissal.project_id = pull_request_lane_chat_origins.project_id
               and dismissal.pr_id = pull_request_lane_chat_origins.pr_id
               and dismissal.session_id = ?
          )
          and not exists (
            select 1 from pull_request_chat_sessions other_edge
             join pull_requests other_pr
               on other_pr.id = other_edge.pr_id
              and other_pr.project_id = other_edge.project_id
             where other_edge.project_id = pull_request_lane_chat_origins.project_id
               and other_edge.session_id = ?
               and other_edge.pr_id <> pull_request_lane_chat_origins.pr_id
               and other_pr.detached_at is null
               and other_pr.state in ('open', 'draft')
          )
          and exists (
            select 1 from terminal_sessions ts
             where ts.id = ? and ts.lane_id = pull_request_lane_chat_origins.lane_id
               and (ts.settled_at is null or ts.settle_override is not null)
          )`,
        [projectId, origin.lane_id, origin.pr_id, sessionId, sessionId, sessionId, sessionId, sessionId],
      ) === 1;
    };
  };

  /**
   * A lane imported from a PR can produce its first chat after the merge was
   * already marked handled. Only the one-shot origin edge records this narrow
   * follow-up; ordinary links and reopened chats never re-open merge handling.
   */
  const processHandledOriginFollowups = async (
    followups: PendingOriginFollowup[],
    prsById: Map<string, PrSummary>,
    prs: PrSummary[],
    polledAt: string,
  ): Promise<void> => {
    const projectId = args.projectId;
    for (const followup of followups) {
      const pr = prsById.get(followup.pr_id);
      if (!pr) continue;
      // A stale binding (chat moved lanes / PR remapped) is cleared here so
      // `claimOriginForSettle` never rejects it after the settle check on every poll.
      if (!originBindingFresh(followup)) continue;
      const state = getPrMergeAutoSettlementState(args.db);
      if (
        pr.state !== "merged"
        || !getSessionLifecycleSettings(args.db).autoSettleLaneSessionsOnPrMerge
        || !state?.enabledSince
      ) continue;
      if (!isMergeAtOrAfter(pr.mergedAt, state.enabledSince)) {
        if (projectId && args.db.run) {
          try {
            args.db.run(
              `update pull_request_lane_chat_origins set merge_followup_pending = 0
                where project_id = ? and pr_id = ? and claimed_session_id = ? and merge_followup_pending = 1`,
              [projectId, followup.pr_id, followup.session_id],
            );
          } catch (error) {
            args.logger?.warn?.("prs.origin_merge_followup_clear_failed", {
              projectId,
              prId: followup.pr_id,
              sessionId: followup.session_id,
              error: getErrorMessage(error),
            });
          }
        }
        continue;
      }
      // A normal open→merged pass owns this PR until it either files its work
      // or defers on an active turn. The narrow follow-up runs only after that
      // pass has marked the PR handled.
      if (!state.handledPrIds.includes(pr.id)) continue;

      const session = args.sessionService.get(followup.session_id);
      if (!session || session.archivedAt || session.settledAt || !isChatToolType(session.toolType)) {
        if (projectId && args.db.run) {
          try {
            args.db.run(
              `update pull_request_lane_chat_origins set merge_followup_pending = 0
                where project_id = ? and pr_id = ? and claimed_session_id = ? and merge_followup_pending = 1`,
              [projectId, followup.pr_id, followup.session_id],
            );
          } catch (error) {
            args.logger?.warn?.("prs.origin_merge_followup_clear_failed", {
              projectId,
              prId: followup.pr_id,
              sessionId: followup.session_id,
              error: getErrorMessage(error),
            });
          }
        }
        continue;
      }
      if (sessionHasOpenLinkedPrs(prs, session.id, { excludingPrId: pr.id })) continue;
      const liveness = await readChatLiveness(session.id);
      if (!liveness || liveness.status === "active" || !liveness.idleSinceAt) continue;
      await args.sessionService.settleSessionsReportingAborts([session.id], {
        outcome: `PR #${pr.githubPrNumber} merged`,
        settledAt: polledAt,
        source: "pr_merge",
      }, claimOriginForSettle(followup));
    }
  };

  const processSnapshot = async ({
    prs,
    polledAt,
  }: {
    prs: PrSummary[];
    polledAt: string;
  }): Promise<void> => {
    // Captured before anything can mutate it, and updated only at the end of a
    // successful pass, so a snapshot that returns early does not silently
    // consume its own evidence.
    const previouslyWatchedPrIds = new Set(previouslyWatchablePrIds);
    const previouslyUnannouncedPrIds = new Set(unannouncedMergePrIds);
    // Ids whose merge this pass watched but could not finish filing, because a
    // session became active mid-settle. Kept watchable so the retry can still
    // announce: `watchedItMerge` is what gates the toast, and a merged PR is
    // otherwise dropped from the watchable set at the end of every pass — so
    // without this the retry settles the session silently and the user never
    // learns their PR merged.
    const unfinishedMergePrIds = new Set<string>();
    const rememberSnapshot = () => {
      previouslyWatchablePrIds.clear();
      for (const pr of prs) {
        if (pr.state === "draft" || pr.state === "open") previouslyWatchablePrIds.add(pr.id);
      }
      unannouncedMergePrIds.clear();
      for (const id of unfinishedMergePrIds) unannouncedMergePrIds.add(id);
    };
    const settings = getSessionLifecycleSettings(args.db);
    const state = getPrMergeAutoSettlementState(args.db);
    if (!state) {
      initializePrMergeAutoSettlementState({
        db: args.db,
        currentPrs: prs,
        now: polledAt,
        enabled: settings.autoSettleLaneSessionsOnPrMerge,
      });
      rememberSnapshot();
      return;
    }
    if (!settings.autoSettleLaneSessionsOnPrMerge || !state.enabledSince) {
      rememberSnapshot();
      return;
    }

    const enabledSince = state.enabledSince;
    const prsById = new Map(prs.map((pr) => [pr.id, pr]));
    const pendingOriginFollowups = readPendingOriginFollowups()
      .filter((origin) => prsById.get(origin.pr_id)?.state === "merged");
    const pendingOriginBySession = new Map<string, PendingOriginFollowup | null | undefined>();
    const candidates = prs.filter(
      (pr) =>
        pr.state === "merged"
        && !state.handledPrIds.includes(pr.id)
        && isMergeAtOrAfter(pr.mergedAt, enabledSince),
    );

    for (const pr of candidates) {
      const scope = resolveMergeSettlementScope(pr, prs);

      const rows = candidateSessionsFor(scope, pr).filter((session) =>
        !session.archivedAt
        && !session.settledAt
        && (isChatToolType(session.toolType) || isTrackedAgentCliToolType(session.toolType)),
      );

      const settledSessionIds: string[] = [];
      let abandonedThisPr = false;
      // Watched it merge, and not hours ago while this computer slept.
      const watchedItMerge = previouslyUnannouncedPrIds.has(pr.id)
        || (previouslyWatchedPrIds.has(pr.id) && isPrNews(pr.mergedAt, Date.parse(polledAt)));
      for (const session of rows) {
        const currentSettings = getSessionLifecycleSettings(args.db);
        const currentState = getPrMergeAutoSettlementState(args.db);
        if (
          !currentSettings.autoSettleLaneSessionsOnPrMerge
          || !currentState?.enabledSince
          || currentState.handledPrIds.includes(pr.id)
          || !isMergeAtOrAfter(pr.mergedAt, currentState.enabledSince)
        ) {
          break;
        }
        // A merged PR is an explicit lifecycle decision: file the linked
        // session even when it still owns scheduled work, a background task,
        // or another normal settlement blocker. Real activity can unsettle it
        // again, while handledPrIds prevents this PR from filing it twice.
        //
        // The one thing a merge does NOT outrank is a chat turn running right
        // now: the settle check refuses a working chat for every caller,
        // so attempting anyway would abort every poll for as long as the turn
        // runs. That — and nothing else — is deferred, on every attempt, with
        // no time cap. A deferral is never an abandonment; the retry costs one
        // poll.
        if (sessionHasOpenLinkedPrs(prs, session.id, { excludingPrId: pr.id })) {
          args.logger?.debug("prs.auto_settle_deferred_open_linked_prs", {
            prNumber: pr.githubPrNumber,
            laneId: pr.laneId,
            sessionId: session.id,
          });
          abandonedThisPr = true;
          continue;
        }
        let pendingOrigin = pendingOriginBySession.get(session.id);
        if (!pendingOriginBySession.has(session.id)) {
          pendingOrigin = findPendingOriginForSession(session.id);
          pendingOriginBySession.set(session.id, pendingOrigin);
        }
        if (pendingOrigin === undefined) {
          args.logger?.debug("prs.auto_settle_deferred_origin_lookup_failed", {
            prNumber: pr.githubPrNumber,
            laneId: pr.laneId,
            sessionId: session.id,
          });
          abandonedThisPr = true;
          continue;
        }
        if (pendingOrigin) {
          const liveness = await readChatLiveness(session.id);
          if (!liveness || liveness.status === "active" || !liveness.idleSinceAt) {
            args.logger?.debug("prs.auto_settle_deferred_origin_first_turn", {
              prNumber: pr.githubPrNumber,
              laneId: pr.laneId,
              sessionId: session.id,
            });
            abandonedThisPr = true;
            continue;
          }
        } else if (await hasActiveChatTurn(session.id)) {
          args.logger?.debug("prs.auto_settle_deferred_active_turn", {
            prNumber: pr.githubPrNumber,
            laneId: pr.laneId,
            sessionId: session.id,
          });
          abandonedThisPr = true;
          continue;
        }
        const settleResult = await args.sessionService.settleSessionsReportingAborts([session.id], {
          outcome: `PR #${pr.githubPrNumber} merged`,
          settledAt: polledAt,
          source: "pr_merge",
        }, pendingOrigin ? claimOriginForSettle(pendingOrigin) : undefined);
        settledSessionIds.push(...settleResult.settled);
        if (settleResult.aborted.length) {
          // The session became active while the settle was in flight. Leaving
          // the PR unhandled is the point: a later pass retries, instead of this
          // merge being consumed by a settle that never landed.
          abandonedThisPr = true;
          // No per-reason bookkeeping: the gate above re-reads liveness on
          // every attempt, so every abort reason retries as soon as the
          // session is quiet.
        }
      }

      const finalSettings = getSessionLifecycleSettings(args.db);
      // An abandoned settle must not consume the merge. `handledPrIds` is the
      // only thing that would stop a later pass from retrying, and the whole
      // reason the outcome is typed is so this branch can exist.
      if (abandonedThisPr && watchedItMerge) unfinishedMergePrIds.add(pr.id);
      const finalState = getPrMergeAutoSettlementState(args.db);
      // Mark this PR handled even when its session had background work, and
      // even when the scope came back `ambiguous` and nothing was filed at all:
      // the merge itself is the explicit override, this one looked and decided,
      // and a later user reactivation belongs to a new lifecycle rather than to
      // this already-consumed merge.
      if (
        !abandonedThisPr
        && finalSettings.autoSettleLaneSessionsOnPrMerge
        && finalState?.enabledSince
        && !finalState.handledPrIds.includes(pr.id)
        && isMergeAtOrAfter(pr.mergedAt, finalState.enabledSince)
      ) {
        savePrMergeAutoSettlementState(args.db, {
          ...finalState,
          handledPrIds: [...finalState.handledPrIds, pr.id],
        });
      }

      // Filing still happens for a PR we are meeting for the first time — the
      // merge is an explicit decision to file its linked sessions. Announcing
      // it does not: "PR #977 merged" is news only if you did not already
      // know, and a PR that was merged before we ever laid eyes on it is
      // history.
      //
      // Gated here rather than in the toast so every consumer inherits it —
      // desktop toasts, mobile push, and anything added later.
      if (settledSessionIds.length > 0 && watchedItMerge) {
        args.emitEvent({
          type: "pr-sessions-auto-settled",
          timestamp: polledAt,
          laneId: pr.laneId,
          prId: pr.id,
          prNumber: pr.githubPrNumber,
          githubUrl: pr.githubUrl,
          settledSessionIds,
          settledCount: settledSessionIds.length,
        });
      }
    }
    await processHandledOriginFollowups(pendingOriginFollowups, prsById, prs, polledAt);
    rememberSnapshot();
  };

  return {
    async processSnapshot(snapshot: { prs: PrSummary[]; polledAt: string }): Promise<void> {
      await processSnapshot(snapshot);
    },
  };
}
