import type { OpenProjectBinding, RemoteRuntimeConnectionStatus, TerminalSessionSummary } from "../../shared/types";
import type { TerminalSessionChangedEvent } from "../../shared/types/sessions";
import { isSameLiveConnection } from "../../shared/remoteConnectionPhase";
import { isAdeAvailable } from "../lib/adeAvailability";
import { shouldRefreshSessionListForChatEvent } from "../lib/chatSessionEvents";
import { isChatToolType } from "../../shared/sessionSpawnNesting";
import type { CrossMachineMachineLanes } from "./appStore";

/**
 * The event feeds of the other machines the cross-machine union reads
 * (`crossMachineLanes.ts`), and the narrow session reads they make possible.
 *
 * - **Chat lifecycle** (a turn started or ended, an approval, a new chat;
 *   `shouldRefreshSessionListForChatEvent`) reads that machine again within
 *   the coalescing window instead of waiting for the next cadence tick.
 * - **Session lifecycle**, for every kind of session and every provider's CLI:
 *   ADE's own `terminal_session_changed` (created, deleted, meta-updated: a
 *   rename, an archive, a settle or snooze, an end, a status or activity change
 *   the brain wrote from whatever signal the CLI gave it). The named sessions
 *   are read one by one (`readSessionsById`) and patched into the slice. PTY
 *   output and resizes ride another stream and are never heard here.
 * - **Health**: while a machine's feed is healthy, the cadence tick reads only
 *   that machine's running rows (`readRunningSessions`); the whole session page
 *   stays the safety net (`fullSessionListDue`).
 *
 * Each listener rides the copy's shared event pump: every online copy of the
 * project already has one for its PR events (`usePrEventToasts`), so a remote
 * copy pays no new poll for it. A copy no other listener pumps gets one (5 s
 * idle poll for a remote copy, a 45 s keep-alive for a local one). The cadence
 * poll stays as the safety net.
 */

/** What the feeds need of the union (`crossMachineLanes.ts`). */
type SessionFeedDeps = {
  /** Whether any surface lists other machines (the union is attached). */
  attached: () => boolean;
  visible: () => boolean;
  generation: () => number;
  connection: (targetId: string) => RemoteRuntimeConnectionStatus | undefined;
  slice: (machineId: string) => CrossMachineMachineLanes | undefined;
  /** Writes a machine's patched session list into its slice. */
  mergeSessions: (machineId: string, machineName: string, binding: OpenProjectBinding, sessions: TerminalSessionSummary[]) => void;
  callInFlight: (machineId: string) => boolean;
  trackCall: <T>(machineId: string, promise: Promise<T>) => Promise<T>;
  withTimeout: <T>(promise: Promise<T>, ms: number, label: string) => Promise<T>;
  readTimeoutMs: (binding: OpenProjectBinding) => number;
  /** The pin a union slot is read through, or null when the scope no longer reads that slot. */
  bindingForSlot: (slotId: string) => OpenProjectBinding | null;
  /** The machine's normal read (its session page, its lanes when due). */
  readSlot: (slotId: string, generation: number) => void;
  coalesceMs: number;
};

/**
 * Whether a machine's session events can be trusted to carry its session
 * lifecycle. The renderer cannot see its event pump's polls, so health is what
 * it can prove:
 * - a `terminal_session_changed` listener is held on that copy (dropped with
 *   the feed);
 * - the connection is the same live connection (`isSameLiveConnection`) the
 *   last full page was read on: a reconnect, or a drop that lost events, reads
 *   the whole page again at once;
 * - a full page was read since the listener started (`verifiedAtMs`), and the
 *   last full page agreed with what the events had said. A running row that
 *   ended, or one that appeared, without an event (older than
 *   `SESSION_EVENT_GRACE_MS`) means the feed missed it: unhealthy until the next
 *   event from that machine proves it delivers again.
 * A feed that stops delivering silently is caught by the next full page, which
 * comes at most `HEALTHY_FULL_SESSION_LIST_MS` after the last one.
 */
type SessionFeedHealth = {
  verifiedAtMs: number | null;
  connectedAt: string;
  missedAtMs: number | null;
  lastEventAtMs: number | null;
};
/**
 * The whole session page, while the feed is healthy: once a minute, as the
 * Work list's own safety read of a remote machine
 * (`REMOTE_RUNNING_SESSION_REFRESH_INTERVAL_MS`). It bounds how stale a row can
 * be if the feed silently stops, and it is what a printing shell costs: its
 * rows change on every read, so the page never comes back "not modified".
 */
const HEALTHY_FULL_SESSION_LIST_MS = 60_000;
/** A change younger than this may still have its event on the way. */
const SESSION_EVENT_GRACE_MS = 5_000;
/** Running rows a cadence tick re-reads at most, oldest read first. */
const MAX_RUNNING_SESSION_READS = 4;
/** More sessions than this changed at once: one list read costs less than as many single reads. */
const MAX_SESSION_READS_PER_WINDOW = 6;

/**
 * A slice's session list with the sessions read by id written into it: a
 * gone or archived one leaves (the slice lists no archived rows, as its page
 * does), a known one is replaced in place, a new shell or CLI goes first. Also says
 * when the machine's own list must be read instead (a session on a lane the
 * slice does not know), and which chats it read that the slice does not list.
 *
 * A chat is never added from a single read. `session.get` answers for any
 * chat by id, including the ones `session.list` hides from Work (a scout's
 * own chat, a side chat), and its row carries nothing that tells them apart
 * on any brain version. The machine's list decides whether a new chat is a
 * Work row.
 */
function patchSessions(
  current: readonly TerminalSessionSummary[],
  lanes: readonly { id: string }[],
  read: ReadonlyMap<string, TerminalSessionSummary | null>,
): { sessions: TerminalSessionSummary[]; needsListRead: boolean; unlistedChats: TerminalSessionSummary[] } {
  const knownLaneIds = new Set(lanes.map((lane) => lane.id));
  const added: TerminalSessionSummary[] = [];
  const replaced = new Map<string, TerminalSessionSummary | null>();
  const currentIds = new Set(current.map((session) => session.id));
  let needsListRead = false;
  const unlistedChats: TerminalSessionSummary[] = [];
  for (const [sessionId, session] of read) {
    const keep = session && !session.archivedAt ? session : null;
    if (keep && !currentIds.has(sessionId) && isChatToolType(keep.toolType)) {
      unlistedChats.push(keep);
      continue;
    }
    if (keep?.laneId && !knownLaneIds.has(keep.laneId)) needsListRead = true;
    if (currentIds.has(sessionId)) replaced.set(sessionId, keep);
    else if (keep) added.push(keep);
  }
  const sessions = [...added];
  for (const session of current) {
    if (!replaced.has(session.id)) {
      sessions.push(session);
      continue;
    }
    const next = replaced.get(session.id);
    if (next) sessions.push(next);
  }
  return { sessions, needsListRead, unlistedChats };
}

/** The feed API the union holds (`createSessionFeeds`). */
export type SessionFeeds = {
  /** A list of a machine's sessions came back that does not vouch for its feed (This computer's checkouts). */
  noteListedSessions: (machineId: string, next: readonly TerminalSessionSummary[]) => void;
  /** Whether this cadence tick must read the machine's whole session page. */
  fullSessionListDue: (machineId: string, targetId: string) => boolean;
  /** A full page came back: it re-verifies the feed, or shows it missed a change. */
  noteFullSessionList: (
    machineId: string,
    targetId: string,
    previous: readonly TerminalSessionSummary[] | undefined,
    next: readonly TerminalSessionSummary[],
  ) => void;
  /** The machine's running rows, read one by one; null when the whole page must be read instead. */
  readRunningSessions: (
    machineId: string,
    binding: OpenProjectBinding,
    track: <T>(promise: Promise<T>) => Promise<T>,
  ) => Promise<TerminalSessionSummary[] | null>;
  /** Holds one feed per wanted copy (pin key → its union slot) and drops the rest. */
  syncSessionFeeds: (wanted: ReadonlyMap<string, { slotId: string; binding: OpenProjectBinding }>) => void;
  /** Forgets which chats each machine's list leaves out (the account signed out or changed). */
  forgetUnlistedChats: () => void;
  /** Drops every feed, its health and its pending reads (the union detached). */
  disposeSessionFeeds: () => void;
};

/** The feeds of one union, over what it gives them; the union holds the instance. */
export function createSessionFeeds(deps: SessionFeedDeps): SessionFeeds {

  const healthByMachineId = new Map<string, SessionFeedHealth>();
  const runningRowReadAtMs = new Map<string, number>();
  /**
   * Per machine: chats a change event named that its slice did not list (sent
   * to the machine's list), and the ones that list then left out too (a
   * scout's chat, a side chat, a settled chat past the page's limit), each
   * with its `settledAt` then. A busy scout's chat changes on every turn: once
   * its machine's list has left it out, its changes read only the chat, and
   * the list again only when its settled state moved (a chat unsettled back
   * into the page). A list that returns it takes it off.
   */
  const unlistedChatsByMachineId = new Map<string, { asked: Map<string, string | null>; hidden: Map<string, string | null> }>();
  const unlistedChatsOf = (machineId: string) => {
    let entry = unlistedChatsByMachineId.get(machineId);
    if (!entry) {
      entry = { asked: new Map(), hidden: new Map() };
      unlistedChatsByMachineId.set(machineId, entry);
    }
    return entry;
  };

  function noteFeedEvent(machineId: string): void {
    const health = healthByMachineId.get(machineId);
    if (health) health.lastEventAtMs = Date.now();
  }

  function feedHealthy(machineId: string, targetId: string): boolean {
    const health = healthByMachineId.get(machineId);
    if (!health || health.verifiedAtMs == null) return false;
    if (!isSameLiveConnection(deps.connection(targetId), health.connectedAt)) return false;
    if (health.missedAtMs != null && (health.lastEventAtMs ?? 0) <= health.missedAtMs) return false;
    return true;
  }

  function noteListedSessions(machineId: string, next: readonly TerminalSessionSummary[]): void {
    const unlisted = unlistedChatsByMachineId.get(machineId);
    if (!unlisted) return;
    const listed = new Set(next.map((session) => session.id));
    for (const sessionId of unlisted.hidden.keys()) if (listed.has(sessionId)) unlisted.hidden.delete(sessionId);
    for (const [sessionId, settledAt] of unlisted.asked) if (!listed.has(sessionId)) unlisted.hidden.set(sessionId, settledAt);
    unlisted.asked.clear();
    if (unlisted.hidden.size > 1_000) unlisted.hidden.clear();
  }

  function fullSessionListDue(machineId: string, targetId: string): boolean {
    if (!feedHealthy(machineId, targetId)) return true;
    const verifiedAtMs = healthByMachineId.get(machineId)?.verifiedAtMs ?? 0;
    return Date.now() - verifiedAtMs >= HEALTHY_FULL_SESSION_LIST_MS;
  }

  function noteFullSessionList(
    machineId: string,
    targetId: string,
    previous: readonly TerminalSessionSummary[] | undefined,
    next: readonly TerminalSessionSummary[],
  ): void {
    noteListedSessions(machineId, next);
    const health = healthByMachineId.get(machineId);
    if (!health) return;
    const nowMs = Date.now();
    if (health.verifiedAtMs != null && previous) {
      const olderThanGrace = (iso: string | null | undefined) => {
        const ms = iso ? Date.parse(iso) : Number.NaN;
        return Number.isFinite(ms) && nowMs - ms > SESSION_EVENT_GRACE_MS;
      };
      const nextById = new Map(next.map((session) => [session.id, session] as const));
      const previousIds = new Set(previous.map((session) => session.id));
      const missed = previous.some((session) => {
        if (session.status !== "running") return false;
        const now = nextById.get(session.id);
        // A running row that ended without an event (ends announce themselves).
        return now != null && now.status !== "running" && olderThanGrace(now.endedAt);
      }) || next.some((session) => !previousIds.has(session.id) && session.status === "running" && olderThanGrace(session.startedAt));
      if (missed) health.missedAtMs = nowMs;
    }
    health.verifiedAtMs = nowMs;
    health.connectedAt = String(deps.connection(targetId)?.connectedAt ?? "");
  }

  /* ---- Narrow reads ---- */

  /**
   * `session.get` for each id (the same chat projection as `session.list`,
   * without its hiding of scout and side chats: `patchSessions`), on
   * the machine's own timeout: a session, or null for one that is gone. Rejects
   * when any read fails.
   */
  async function readSessionsById(
    machineId: string,
    binding: OpenProjectBinding,
    sessionIds: readonly string[],
    machineName: string,
    track: <T>(promise: Promise<T>) => Promise<T>,
  ): Promise<Map<string, TerminalSessionSummary | null>> {
    const getSession = window.ade?.sessions?.get;
    if (!isAdeAvailable(getSession)) throw new Error("session.get is not available");
    const { withTimeout } = deps;
    const timeoutMs = deps.readTimeoutMs(binding);
    const fresh = await Promise.all(sessionIds.map((sessionId) => withTimeout(
      track(getSession(sessionId, binding)),
      timeoutMs,
      `session.get on ${machineName}`,
    ).then((session) => (session ?? null) as TerminalSessionSummary | null)));
    return new Map(sessionIds.map((sessionId, index) => [sessionId, fresh[index] ?? null] as const));
  }

  /**
   * The volatile part of a machine's running rows (the preview line and the
   * activity time a card shows): those rows only, at most
   * `MAX_RUNNING_SESSION_READS`, oldest read first. Their lifecycle comes by
   * event. With no running row nothing is read. Null when a read failed: the
   * caller reads the whole page instead.
   */
  async function readRunningSessions(
    machineId: string,
    binding: OpenProjectBinding,
    track: <T>(promise: Promise<T>) => Promise<T>,
  ): Promise<TerminalSessionSummary[] | null> {
    const slice = deps.slice(machineId);
    // No `session.get` on this build: only the whole page can read sessions.
    if (!slice || !isAdeAvailable(window.ade?.sessions?.get)) return null;
    const running = slice.sessions.filter((session) => session.status === "running" && !session.archivedAt);
    if (running.length === 0) return slice.sessions;
    const rowKey = (sessionId: string) => `${machineId}\u0000${sessionId}`;
    const picked = running
      .map((session) => ({ id: session.id, readAtMs: runningRowReadAtMs.get(rowKey(session.id)) ?? 0 }))
      .sort((a, b) => a.readAtMs - b.readAtMs)
      .slice(0, MAX_RUNNING_SESSION_READS)
      .map(({ id }) => id);
    let read: Map<string, TerminalSessionSummary | null>;
    try {
      read = await readSessionsById(machineId, binding, picked, slice.machineName, track);
    } catch {
      return null;
    }
    const nowMs = Date.now();
    if (runningRowReadAtMs.size > 1_000) runningRowReadAtMs.clear();
    for (const sessionId of picked) runningRowReadAtMs.set(rowKey(sessionId), nowMs);
    const current = deps.slice(machineId) ?? slice;
    return patchSessions(current.sessions, current.lanes, read).sessions;
  }

  /**
   * The sessions a machine named in `terminal_session_changed`, read by id and
   * patched into its slice, instead of its whole session page. A read that
   * fails, or a session on a lane the slice does not know, falls back to the
   * machine's normal read.
   */
  async function readChangedSessions(
    machineId: string,
    binding: OpenProjectBinding,
    changes: ReadonlyMap<string, TerminalSessionChangedEvent["reason"]>,
    generation: number,
  ): Promise<void> {
    const slice = deps.slice(machineId);
    if (!slice) {
      requestSlotRead(machineId);
      return;
    }
    const feedDeps = deps;
    const toRead = [...changes].filter(([, reason]) => reason !== "deleted").map(([sessionId]) => sessionId);
    let read: Map<string, TerminalSessionSummary | null>;
    try {
      read = await readSessionsById(machineId, binding, toRead, slice.machineName, (promise) => feedDeps.trackCall(machineId, promise));
    } catch {
      if (generation === feedDeps.generation()) requestSlotRead(machineId);
      return;
    }
    if (generation !== feedDeps.generation()) return;
    for (const [sessionId, reason] of changes) if (reason === "deleted") read.set(sessionId, null);
    const current = feedDeps.slice(machineId);
    if (!current) return;
    const patched = patchSessions(current.sessions, current.lanes, read);
    const { sessions } = patched;
    let needsListRead = patched.needsListRead;
    if (patched.unlistedChats.length > 0) {
      const memory = unlistedChatsOf(machineId);
      for (const chat of patched.unlistedChats) {
        const settledAt = chat.settledAt ?? null;
        if (memory.hidden.has(chat.id) && memory.hidden.get(chat.id) === settledAt) continue;
        memory.asked.set(chat.id, settledAt);
        needsListRead = true;
      }
    }
    feedDeps.mergeSessions(machineId, current.machineName, binding, sessions);
    // A new chat, or a session on a lane this slice has never listed: the
    // machine's own read names it (and leaves out the chats Work hides).
    if (needsListRead) requestSlotRead(machineId);
  }

  /* ---- Feeds and event reads ---- */

  const feeds = new Map<string, { slotId: string; dispose: () => void }>();
  const slotReadIds = new Set<string>();
  const sessionChangesByMachineId = new Map<string, Map<string, TerminalSessionChangedEvent["reason"]>>();
  let eventReadTimer: ReturnType<typeof setTimeout> | null = null;

  function syncSessionFeeds(wanted: ReadonlyMap<string, { slotId: string; binding: OpenProjectBinding }>): void {
    const subscribeChat = window.ade?.agentChat?.onEvent;
    const subscribeSessions = window.ade?.sessions?.onChanged;
    for (const [key, feed] of feeds) {
      if (wanted.get(key)?.slotId === feed.slotId) continue;
      try {
        feed.dispose();
      } catch {
        // A subscription that already tore itself down is not an error here.
      }
      feeds.delete(key);
      // No listener, no trust: the next tick reads that machine's whole page.
      healthByMachineId.delete(feed.slotId);
      unlistedChatsByMachineId.delete(feed.slotId);
    }
    for (const [key, { slotId, binding }] of wanted) {
      if (feeds.has(key)) continue;
      const disposers: Array<() => void> = [];
      if (isAdeAvailable(subscribeChat)) {
        disposers.push(subscribeChat((envelope) => {
          if (!shouldRefreshSessionListForChatEvent(envelope)) return;
          noteFeedEvent(slotId);
          requestSlotRead(slotId);
        }, binding, { forcePinned: true }));
      }
      if (isAdeAvailable(subscribeSessions)) {
        disposers.push(subscribeSessions((event) => {
          noteFeedEvent(slotId);
          requestSessionChange(slotId, event);
        }, binding));
        // Not trusted until a whole page has been read with it listening.
        healthByMachineId.set(slotId, { verifiedAtMs: null, connectedAt: "", missedAtMs: null, lastEventAtMs: null });
      }
      feeds.set(key, {
        slotId,
        dispose: () => {
          for (const dispose of disposers) dispose();
        },
      });
    }
  }

  function disposeSessionFeeds(): void {
    healthByMachineId.clear();
    unlistedChatsByMachineId.clear();
    for (const feed of feeds.values()) {
      try {
        feed.dispose();
      } catch {
        // A subscription that already tore itself down is not an error here.
      }
    }
    feeds.clear();
    if (eventReadTimer) {
      clearTimeout(eventReadTimer);
      eventReadTimer = null;
    }
    slotReadIds.clear();
    sessionChangesByMachineId.clear();
  }

  /** Reads one machine's sessions (and its lanes, when its cadence says so) after an event there. */
  function requestSlotRead(slotId: string): void {
    if (!deps.attached()) return;
    slotReadIds.add(slotId);
    scheduleEventReads();
  }

  function requestSessionChange(slotId: string, event: TerminalSessionChangedEvent): void {
    if (!deps.attached() || !event?.sessionId) return;
    const changes = sessionChangesByMachineId.get(slotId) ?? new Map<string, TerminalSessionChangedEvent["reason"]>();
    // A delete is final; any other change of the same session is one re-read.
    if (changes.get(event.sessionId) !== "deleted") changes.set(event.sessionId, event.reason);
    sessionChangesByMachineId.set(slotId, changes);
    scheduleEventReads();
  }

  function scheduleEventReads(): void {
    if (eventReadTimer) return;
    eventReadTimer = setTimeout(runEventReads, deps.coalesceMs);
  }

  function runEventReads(): void {
    eventReadTimer = null;
    if (!deps.attached() || !deps.visible()) {
      // Hidden: the visibility refresh reads every machine on the way back.
      slotReadIds.clear();
      sessionChangesByMachineId.clear();
      return;
    }
    const generation = deps.generation();
    // Session changes: a few named sessions are read by id; many, or a machine
    // already due a normal read, take that read below.
    for (const [machineId, changes] of [...sessionChangesByMachineId]) {
      if (slotReadIds.has(machineId)) {
        sessionChangesByMachineId.delete(machineId);
        continue;
      }
      // A read of this machine is out: these wait for it.
      if (deps.callInFlight(machineId)) continue;
      sessionChangesByMachineId.delete(machineId);
      const binding = deps.bindingForSlot(machineId);
      if (!binding) continue;
      if (changes.size > MAX_SESSION_READS_PER_WINDOW) {
        slotReadIds.add(machineId);
        continue;
      }
      void readChangedSessions(machineId, binding, changes, generation);
    }
    const machineIds = [...slotReadIds];
    slotReadIds.clear();
    for (const machineId of machineIds) {
      // A read of this machine is already out; it may have started before the
      // event, so the event waits for it and reads once more.
      if (deps.callInFlight(machineId)) {
        requestSlotRead(machineId);
        continue;
      }
      deps.readSlot(machineId, generation);
    }
    // Session changes held back behind a read that was out: once more after it.
    if (sessionChangesByMachineId.size > 0) scheduleEventReads();
  }

  const forgetUnlistedChats = () => unlistedChatsByMachineId.clear();

  return { fullSessionListDue, noteFullSessionList, noteListedSessions, forgetUnlistedChats, readRunningSessions, syncSessionFeeds, disposeSessionFeeds };
}
