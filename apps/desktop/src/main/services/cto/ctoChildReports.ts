import { readSpawnCompletedNotice, type AgentChatEventEnvelope, type SpawnCompletedNotice } from "../../../shared/types/chat";

/**
 * Whether a CTO child's last turn already reached the CTO as a report, read
 * from the CTO's in-memory event ring. The stall judge stays quiet about an
 * idle child only when this is true.
 *
 * A `spawn_completed` notice alone does not show the CTO was told: a peer
 * child's notice, a quietly routed subagent's, and the one left on a CTO that
 * moved to another machine all come with no wake. So a report counts only
 * when the same ring holds both the `cto_child_report` wake for that child
 * turn and its notice, and the notice says a `subagent` turn that completed.
 *
 * One quiet notice counts with no wake: a chat relinked to the CTO because
 * the chat that started it is gone, whose turn neither failed nor carried a
 * PR event (`ctoQuiet: "orphan"`, `ctoOrphanReports.ts`). That line is all
 * the CTO is meant to get for such a turn, so its idle chat is not nudged for
 * it either. Its PR, card and hung-turn stalls are still nudged.
 */

type ChildReportIndex = {
  /** The newest `spawn_completed` notice per child, and when it was written. */
  notices: Map<string, { notice: SpawnCompletedNotice; atMs: number }>;
  /** Child turns a `cto_child_report` wake carried, as `child\0turn`. */
  wakes: Set<string>;
};

const wakeKey = (childSessionId: string, childTurnId: string): string => `${childSessionId}\0${childTurnId}`;

/**
 * Built in one walk of a ring and kept until the ring changes: a push grows
 * the same array, a trim replaces it. So a judge pass reads each CTO's ring at
 * most once. Weak, so a released ring is not kept alive.
 */
const indexByRing = new WeakMap<readonly AgentChatEventEnvelope[], { length: number; index: ChildReportIndex }>();

function indexRing(ring: readonly AgentChatEventEnvelope[]): ChildReportIndex {
  const cached = indexByRing.get(ring);
  if (cached && cached.length === ring.length) return cached.index;
  const index: ChildReportIndex = { notices: new Map(), wakes: new Set() };
  for (const envelope of ring) {
    const event = envelope.event;
    if (event.type === "user_message") {
      const continuation = event.metadata?.hostContinuation;
      const childSessionId = continuation?.childSessionId?.trim();
      const childTurnId = continuation?.childTurnId?.trim();
      if (continuation?.reason === "cto_child_report" && childSessionId && childTurnId) {
        index.wakes.add(wakeKey(childSessionId, childTurnId));
      }
      continue;
    }
    const notice = readSpawnCompletedNotice(event);
    if (notice?.childSessionId && notice.childTurnId) {
      index.notices.set(notice.childSessionId, { notice, atMs: Date.parse(envelope.timestamp) });
    }
  }
  indexByRing.set(ring, { length: ring.length, index });
  return index;
}

/**
 * True when the CTO's ring shows the child's report for `childTurnId` reached
 * the CTO: the child's newest notice there is for that turn, of a `subagent`,
 * with status `completed`, written no earlier than `movedAt` (an older one is
 * about an earlier state), and the ring also holds the wake that carried it,
 * or the notice is a quiet orphan line. False whenever that cannot be shown
 * (no ring, no turn id, a ring trimmed past the report, a brain restart).
 */
export function ctoChildReportDelivered(args: {
  ring: readonly AgentChatEventEnvelope[] | null | undefined;
  childSessionId: string;
  childTurnId: string | null | undefined;
  movedAt: string;
}): boolean {
  const turnId = args.childTurnId?.trim();
  if (!args.ring || !turnId) return false;
  const index = indexRing(args.ring);
  const report = index.notices.get(args.childSessionId);
  return Boolean(
    report
      && report.notice.childTurnId === turnId
      && report.notice.spawnKind === "subagent"
      && report.notice.status === "completed"
      && report.atMs >= Date.parse(args.movedAt)
      && (report.notice.ctoQuiet === "orphan" || index.wakes.has(wakeKey(args.childSessionId, turnId))),
  );
}
