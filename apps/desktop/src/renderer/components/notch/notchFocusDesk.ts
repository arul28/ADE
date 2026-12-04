import type { TerminalSessionSummary } from "../../../shared/types";
import type { NotchEventKind } from "../../../shared/notch";
import { buildWorkNesting, parentsWithBusySubagents } from "../../../shared/sessionSpawnNesting";
import { canonicalInputFromSummary, effectiveSessionFilingBuckets, sessionCanonicalUiState } from "../../lib/terminalAttention";
import { summarizeLaneFocus, workFocusQueueBuckets } from "../terminals/workLaneFocus";

/**
 * Focus's top area for one machine, by Focus's own rules (`workLaneFocus`),
 * over the same rows Work lists. `atRest` is the same area with no lane folded:
 * a chat that rests in a busy lane is not on the desk yet, but it has not
 * started anything new either.
 */
export function focusDesk(args: {
  sessions: readonly TerminalSessionSummary[];
  isPinned: (laneId: string) => boolean;
  seenAtBySessionId: Readonly<Record<string, string>>;
  /** Launches with no chat row yet, per lane. */
  launching: ReadonlyMap<string, number>;
  nowMs: number;
}): { desk: ReadonlySet<string>; atRest: ReadonlySet<string> } {
  const { sessions, seenAtBySessionId, nowMs } = args;
  const filingBuckets = effectiveSessionFilingBuckets(sessions, nowMs);
  const nestedSessionIds = buildWorkNesting(sessions, { nowMs }).excludedTopLevelIds;
  const busySubagentParentIds = parentsWithBusySubagents(sessions, nowMs);
  const byLane = new Map<string, TerminalSessionSummary[]>();
  for (const session of sessions) {
    const lane = byLane.get(session.laneId);
    if (lane) lane.push(session);
    else byLane.set(session.laneId, [session]);
  }
  const shared = { filingBuckets, seenAtBySessionId, nestedSessionIds, busySubagentParentIds, nowMs };
  const foldedLaneIds = new Set<string>();
  for (const [laneId, lane] of byLane) {
    if (args.isPinned(laneId)) continue;
    // A lane's PR wait only tells Working from Waiting, and both fold alike.
    if (summarizeLaneFocus({ ...shared, sessions: lane, laneWaiting: false, launching: args.launching.get(laneId) ?? 0 }).folds) {
      foldedLaneIds.add(laneId);
    }
  }
  const area = (folded: ReadonlySet<string>): ReadonlySet<string> => {
    const buckets = workFocusQueueBuckets({ ...shared, sessions, foldedLaneIds: folded, laneWaiting: () => false });
    return new Set([...buckets.urgent, ...buckets.done]);
  };
  return { desk: area(foldedLaneIds), atRest: foldedLaneIds.size === 0 ? area(foldedLaneIds) : area(new Set()) };
}

/** What a chat on the desk asks for; null for one that says nothing new (stopped by the person, never started, a silent run). */
function deskKind(session: TerminalSessionSummary): Exclude<NotchEventKind, "settled"> | null {
  switch (sessionCanonicalUiState(canonicalInputFromSummary(session)).phase) {
    case "needs_you": return "needs_you";
    case "failed": return "failed";
    case "ready":
    case "idle":
    case "ended": return session.awaitingFirstPrompt || session.lastTurnInterrupted ? null : "done";
    default: return null;
  }
}

export type DeskEntry = { session: TerminalSessionSummary; kind: Exclude<NotchEventKind, "settled">; entry: string };

function lastEventMs(session: TerminalSessionSummary): number {
  return Math.max(...[session.lastActivityAt, session.endedAt, session.lastTurnFailedAt, session.attentionRequestedAt, session.startedAt]
    .map((at) => (at ? Date.parse(at) : Number.NaN))
    .filter(Number.isFinite), 0);
}

/**
 * Remembers what was on the desk, so a chat is reported once, when it gets
 * there. A chat that starts working again, is snoozed or is settled is
 * forgotten; one whose lane only folds is not.
 */
export function createDeskMemory(sinceMs: number) {
  const markBySessionId = new Map<string, string>();
  /** The chats last read on each machine that is read without a gap: every change on one is news. */
  const followed = new Map<string, ReadonlySet<string>>();
  return {
    /** A machine that cannot be read now: when it is back, only what happened since `sinceMs` is news. */
    lost(machineKey: string): void {
      followed.delete(machineKey);
    },
    /**
     * `baseline`: what the person could see in DAEX a moment ago, so none of
     * it is news.
     */
    observe(
      machineKey: string,
      sessions: readonly TerminalSessionSummary[],
      area: { desk: ReadonlySet<string>; atRest: ReadonlySet<string> },
      baseline: boolean,
    ): { entered: DeskEntry[]; left: string[] } {
      const before = followed.get(machineKey);
      const gap = !before;
      const now = new Set(sessions.map((session) => session.id));
      followed.set(machineKey, now);
      const entered: DeskEntry[] = [];
      // Archived or deleted. Its mark stays: a chat missing from one read is not news when it is back.
      const left = [...before ?? []].filter((id) => !now.has(id) && markBySessionId.has(id));
      for (const session of sessions) {
        if (!area.atRest.has(session.id)) {
          if (markBySessionId.delete(session.id)) left.push(session.id);
          continue;
        }
        if (!baseline && !area.desk.has(session.id)) continue;
        const kind = deskKind(session);
        const stamp = kind === "needs_you" ? session.pendingInputItemId ?? session.attentionRequestedAt : kind === "failed" ? session.lastTurnFailedAt : null;
        const mark = `${kind ?? "quiet"}:${stamp ?? ""}`;
        if (markBySessionId.get(session.id) === mark) continue;
        markBySessionId.set(session.id, mark);
        if (baseline || !kind || (gap && lastEventMs(session) < sinceMs)) continue;
        entered.push({ session, kind, entry: `${session.id}:${mark}` });
      }
      return { entered, left };
    },
  };
}
