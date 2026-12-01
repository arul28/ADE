import type { AgentChatEventEnvelope } from "../../../shared/types/chat";
import type { PrSummary } from "../../../shared/types/prs";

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
 * The chat was relinked to `parentSessionId` because the chat that started it
 * is gone: its newest relink line names that parent. A chat the CTO started
 * has none. Reads the child's merged history, which the report already reads.
 */
export function relinkedToParent(history: readonly AgentChatEventEnvelope[], parentSessionId: string): boolean {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const event = history[index]!.event;
    if (event.type === "system_notice" && event.status === "spawn_parent_relinked") {
      return event.openSessionId === parentSessionId;
    }
  }
  return false;
}

/**
 * The PR event this turn's report carries, as a key: the PR, what happened
 * and, for failed checks, the head commit (a new push that fails again is a
 * new event). Null when the chat has no PR. `reportedPrNumber` is the PR the
 * report names, for a PR opened before the PR list has it.
 */
export function ctoOrphanPrEventKey(
  pr: Pick<PrSummary, "githubPrNumber" | "state" | "checksStatus" | "headSha"> | null,
  reportedPrNumber: number | null | undefined,
): string | null {
  if (pr) {
    if (pr.state === "merged") return `${pr.githubPrNumber}:merged`;
    if (pr.state === "open" && pr.checksStatus === "failing") return `${pr.githubPrNumber}:checks_failed:${pr.headSha?.trim() ?? ""}`;
    if (pr.state === "open" || pr.state === "draft") return `${pr.githubPrNumber}:opened`;
    return null;
  }
  return reportedPrNumber != null && reportedPrNumber > 0 ? `${reportedPrNumber}:opened` : null;
}

/** Orphans kept in memory, oldest dropped first. A restart forgets them: at most one extra wake each. */
const ORPHANS_KEPT = 300;
/** PR events kept per orphan. */
const EVENTS_KEPT_PER_ORPHAN = 20;

export type CtoOrphanWakeGate = {
  /**
   * Whether this orphan turn's report wakes the CTO: a failed turn, or a PR
   * event the CTO has not been woken for. Records the event as told when it wakes.
   */
  shouldWake: (childSessionId: string, turn: { failed: boolean; prEventKey: string | null }) => boolean;
};

export function createCtoOrphanWakeGate(): CtoOrphanWakeGate {
  const told = new Map<string, string[]>();
  return {
    shouldWake: (childSessionId, { failed, prEventKey }) => {
      const events = told.get(childSessionId) ?? [];
      // A PR the CTO already heard about in any state was already opened.
      const prNumber = prEventKey?.split(":")[0];
      const newPrEvent = prEventKey !== null && (prEventKey.endsWith(":opened")
        ? !events.some((key) => key.split(":")[0] === prNumber)
        : !events.includes(prEventKey));
      if (!failed && !newPrEvent) return false;
      if (newPrEvent) {
        told.delete(childSessionId);
        told.set(childSessionId, [...events, prEventKey].slice(-EVENTS_KEPT_PER_ORPHAN));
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
