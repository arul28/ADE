import type { AgentChatEventEnvelope } from "../../../shared/types/chat";
import type { PrSummary } from "../../../shared/types/prs";
import type { Logger } from "../logging/logger";
import type { ExternalParentWake } from "../chat/externalChats";
import type { BotId } from "../../../shared/types/bots";
import { ctoBotIdFor } from "../../../shared/botRegistry";

/**
 * Reports from a chat the CTO did not start.
 *
 * A subagent whose parent is gone for good reports to the nearest live chat
 * above it, else the project's CTO (`childAncestry.ts`). For the CTO such an
 * orphan is not work it handed out, so a wake for each of its turns is noise.
 * Only a failed turn or a PR event (a PR opened, its checks failed, it merged)
 * wakes the CTO. Every other turn leaves the quiet `spawn_completed` line the
 * CTO can read later, marked `ctoQuiet: "orphan"`, which the stall judge
 * counts as told (`ctoChildReports.ts`). Chats the CTO started itself keep
 * their wake for each turn.
 */

/**
 * DAEX Scouts: which scout an orphan relinks to when no live chat above it is
 * left, among the scouts this chat service hosts (a project runtime hosts
 * one, its CTO; the bots scope hosts several):
 *
 * 1. the nearest scout on the orphan's ancestry (the scout whose work it was);
 * 2. else the project's CTO (`ctoBotIdFor` of the chat's project scope), so a
 *    project chat goes where it always went;
 * 3. else the first scout whose project note names the chat's project;
 * 4. else none: the report stays a notice on the chat, as with no CTO.
 *
 * Returns the scout's session id.
 */
export function relinkScoutSession(args: {
  scouts: ReadonlyArray<{ botId: BotId; sessionId: string; projectScope: string | null }>;
  /** The orphan's project scope (`ctoBotScopeFor`); null for a chat with no project. */
  chatProjectScope: string | null;
  /** Scouts named on the orphan's ancestry, nearest first. */
  ancestorBotIds?: readonly BotId[] | null;
}): string | null {
  const byBot = new Map(args.scouts.map((scout) => [scout.botId, scout]));
  for (const botId of args.ancestorBotIds ?? []) {
    const scout = byBot.get(botId);
    if (scout) return scout.sessionId;
  }
  if (!args.chatProjectScope) return null;
  const cto = byBot.get(ctoBotIdFor(args.chatProjectScope));
  if (cto) return cto.sessionId;
  return args.scouts.find((scout) => scout.projectScope === args.chatProjectScope)?.sessionId ?? null;
}

/**
 * The parent the chat's newest relink line names (the chat that started it is
 * gone), or null when it has none: a chat the CTO started has none. With
 * `stopAtOtherTurnThan`, a `done` of any other turn met first (newest to
 * oldest) also gives null: the relink came before that turn.
 */
export function newestRelinkParent(
  history: readonly AgentChatEventEnvelope[],
  stopAtOtherTurnThan?: string,
): string | null {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const event = history[index]!.event;
    if (stopAtOtherTurnThan !== undefined && event.type === "done" && event.turnId !== stopAtOtherTurnThan) return null;
    if (event.type === "system_notice" && event.status === "spawn_parent_relinked") {
      return event.openSessionId ?? null;
    }
  }
  return null;
}

/** One PR event an orphan's report carries. */
export type CtoOrphanPrEvent = {
  pr: number;
  state: "opened" | "merged" | "checks_failing";
  /** For failed checks: the head commit (a new push that fails again is a new event). */
  sha?: string;
};

/**
 * The PR event this turn's report carries: the PR, what happened and, for
 * failed checks, the head commit. Null when the chat has no PR.
 * `reportedPrNumber` is the PR the report names, for a PR opened before the
 * PR list has it.
 */
export function ctoOrphanPrEventKey(
  pr: Pick<PrSummary, "githubPrNumber" | "state" | "checksStatus" | "headSha"> | null,
  reportedPrNumber: number | null | undefined,
): CtoOrphanPrEvent | null {
  if (pr) {
    if (pr.state === "merged") return { pr: pr.githubPrNumber, state: "merged" };
    if (pr.state === "open" && pr.checksStatus === "failing") {
      return { pr: pr.githubPrNumber, state: "checks_failing", sha: pr.headSha?.trim() ?? "" };
    }
    if (pr.state === "open" || pr.state === "draft") return { pr: pr.githubPrNumber, state: "opened" };
    return null;
  }
  return reportedPrNumber != null && reportedPrNumber > 0 ? { pr: reportedPrNumber, state: "opened" } : null;
}

const samePrEvent = (a: CtoOrphanPrEvent, b: CtoOrphanPrEvent): boolean =>
  a.pr === b.pr && a.state === b.state && (a.sha ?? "") === (b.sha ?? "");

/** Orphans kept in memory, oldest dropped first. A restart forgets them: at most one extra wake each. */
const ORPHANS_KEPT = 300;
/** PR events kept per orphan. */
const EVENTS_KEPT_PER_ORPHAN = 20;

export type CtoOrphanWakeGate = {
  /**
   * Whether this orphan turn's report wakes the CTO: a failed turn, or a PR
   * event the CTO has not been woken for. Records the event as told when it wakes.
   */
  shouldWake: (childSessionId: string, turn: { failed: boolean; prEvent: CtoOrphanPrEvent | null }) => boolean;
};

export function createCtoOrphanWakeGate(): CtoOrphanWakeGate {
  const told = new Map<string, CtoOrphanPrEvent[]>();
  return {
    shouldWake: (childSessionId, { failed, prEvent }) => {
      const events = told.get(childSessionId) ?? [];
      // A PR the CTO already heard about in any state was already opened.
      const newPrEvent = prEvent !== null && (prEvent.state === "opened"
        ? !events.some((event) => event.pr === prEvent.pr)
        : !events.some((event) => samePrEvent(event, prEvent)));
      if (!failed && !newPrEvent) return false;
      if (newPrEvent) {
        told.delete(childSessionId);
        told.set(childSessionId, [...events, prEvent].slice(-EVENTS_KEPT_PER_ORPHAN));
        while (told.size > ORPHANS_KEPT) {
          const [oldest] = told.keys();
          if (oldest === undefined) break;
          told.delete(oldest);
        }
      }
      return true;
    },
  };
}

/**
 * The report as the CTO should get it. A chat the CTO did not start (its
 * newest relink line names the CTO) gets a quiet line for a turn that neither
 * failed nor carried a PR event the CTO has not heard; every other report is
 * returned unchanged.
 */
export function createCtoOrphanReportRouter(deps: {
  isCto: (sessionId: string) => boolean;
  prForLane: (laneId: string) => PrSummary | null;
  logger: Pick<Logger, "info">;
}): (
  child: { id: string; laneId: string },
  wake: ExternalParentWake,
  readHistory: () => readonly AgentChatEventEnvelope[],
) => ExternalParentWake {
  const gate = createCtoOrphanWakeGate();
  return (child, wake, readHistory) => {
    if (wake.spawnKind !== "subagent" || wake.routeQuietly || wake.notice) return wake;
    if (!deps.isCto(wake.parentSessionId)) return wake;
    if (newestRelinkParent(readHistory()) !== wake.parentSessionId) return wake;
    const pr = deps.prForLane(child.laneId);
    const prIsThisChats = Boolean(pr && (!pr.chatSessionIds?.length || pr.chatSessionIds.includes(child.id)));
    const prEvent = ctoOrphanPrEventKey(prIsThisChats ? pr : null, wake.ctoPrNumber ?? null);
    if (gate.shouldWake(child.id, { failed: wake.resultStatus === "failed", prEvent })) return wake;
    deps.logger.info("agent_chat.cto_orphan_report_quiet", {
      childSessionId: child.id,
      parentSessionId: wake.parentSessionId,
      childTurnId: wake.spawnCompletion.childTurnId ?? null,
    });
    return { ...wake, routeQuietly: true, spawnCompletion: { ...wake.spawnCompletion, ctoQuiet: "orphan" } };
  };
}
