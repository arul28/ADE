import {
  mcpChatSource,
  mcpDeletedChat,
  onMcpEvent,
  QUIET_SETTLE_MS,
  type McpChatIdentity,
  type McpEventName,
  type McpHubEntry,
} from "../../../../../ade-cli/src/services/remoteMcp/remoteMcpEventHub";
import { eventSummary } from "../../../../../ade-cli/src/services/remoteMcp/remoteMcpEventSummary";
import { FOLLOW_GROUPS } from "../../../../../ade-cli/src/services/remoteMcp/remoteMcpEventCatalog";
import type { CtoFollowChatsDeps } from "../ai/tools/ctoFollowTools";
import type { Logger } from "../logging/logger";
import { getErrorMessage } from "../shared/utils";
import type { KvDb } from "./ctoStallJudge";
import { suffixedKv } from "./ctoStallJudgeHost";

/**
 * The CTO's follows: "tell me what happens in chat X, in lane Y, or in this
 * project", for chats the CTO did not start. The in-process twin of DAEX MCP's
 * `follow` (`remoteMcpFollow.ts`): it listens to the same event hub
 * (`remoteMcpEventHub.ts`), names the same groups, and writes the same
 * one-line summaries (`remoteMcpEventSummary.ts`). It adds no poll or timer
 * of its own beyond one short batch wait while events are queued.
 *
 * - Scope: this machine's chats of this project. The hub on this machine
 *   holds only its own chats' events, so a chat on another machine cannot be
 *   followed (the tool says so).
 * - No double notice: the CTO's own thread is never followed, and a chat
 *   whose parent is this CTO (one it started, or an orphan relinked to it)
 *   already reports each turn (`cto_child_report`, `ctoOrphanReports.ts`) and
 *   its cards (the stall judge). For such a chat a follow leaves out turn
 *   ends, questions and their answers; its notices, proof, usage limits,
 *   deletion and PR changes still come.
 * - Calm: events wait 5 s and go to the CTO as one wake with a short list.
 *   While the CTO is mid-turn or waits on the person they keep waiting, and
 *   go after its turn ends or its card is answered (the hub's events for the
 *   CTO's own thread), like the stall judge holds a nudge while the CTO is busy.
 * - Quiet turns (no reply on purpose, or a scheduled or DAEX-started turn with
 *   no reply) are left out unless the follow asks for them.
 * - Stored in the project's kv (`cto:follows:v1`, at most 50; a new follow
 *   past that ends the oldest, and `followChat` names it). A follow ends
 *   when the CTO stops it or its chat is deleted. Events queued when the brain
 *   stops are lost; the follows themselves are kept.
 */

const FOLLOWS_STATE_KEY = "cto:follows:v1";
export const CTO_FOLLOWS_CAP = 50;
/** Events wait this long, so a burst from one chat is one wake. */
const BATCH_WAIT_MS = 5_000;
/** After the CTO's own turn ends, a held batch goes this soon. */
const AFTER_CTO_TURN_MS = 2_000;
/** Events held per CTO while it is busy; older ones beyond this are counted, not kept. */
const QUEUE_CAP = 50;
/** Lines in one wake; the rest are counted. */
const WAKE_MAX_LINES = 8;

export const CTO_FOLLOW_GROUPS = Object.keys(FOLLOW_GROUPS);

/** Turn ends, questions and answers: a CTO child already reports these. */
const CHILD_REPORTED = new Set<McpEventName>(["chat.turn_ended", "chat.needs_input", "chat.input_resolved"]);
/** Events of the CTO's own thread that can end its busy state. */
const CTO_SETTLED = new Set<McpEventName>(["chat.turn_ended", "chat.input_resolved"]);

type StoredFollow = {
  id: string;
  ctoSessionId: string;
  /** One chat, one lane, or (both null) the whole project. */
  sessionId: string | null;
  laneId: string | null;
  /** The chat's or lane's name when followed, for the list. */
  label: string | null;
  what: string[];
  includeQuiet: boolean;
  createdAt: string;
};

export type CtoFollowView = {
  following: string;
  sessionId: string | null;
  laneId: string | null;
  what: string[];
  includeQuiet: boolean;
  since: string;
};

export type CtoChatFollows = {
  follow: (args: {
    ctoSessionId: string;
    sessionId?: string | null;
    laneId?: string | null;
    label?: string | null;
    what?: readonly string[] | null;
    includeQuiet?: boolean;
  }) => { follow: CtoFollowView; replaced: boolean; evicted: CtoFollowView[] };
  /** Null when nothing followed that scope. */
  stop: (args: { ctoSessionId: string; sessionId?: string | null; laneId?: string | null }) => CtoFollowView | null;
  list: (ctoSessionId: string) => CtoFollowView[];
  dispose: () => void;
};

export type CtoChatFollowsDeps = {
  db: KvDb | null;
  /**
   * DAEX Scouts: appended to the kv key (`BotServiceSet.kvSuffix`). Empty in
   * a project runtime, so a project's CTO keeps `cto:follows:v1`.
   */
  kvSuffix?: string | null;
  logger: Pick<Logger, "info" | "warn">;
  /**
   * The id this project's events carry in the event hub (a brain hub serves
   * every project). Null: no hub feeds this project, so nothing is heard.
   */
  hubProjectId: string | null;
  /**
   * A chat's lane when this brain holds it in memory, else undefined (known
   * only after the identity read). Cheap and synchronous: no database read.
   */
  laneOfChat?: (sessionId: string) => string | null | undefined;
  /** This chat is a CTO thread. Cheap and synchronous. */
  isCtoSession: (sessionId: string) => boolean;
  /** The CTO is mid-turn or blocked on the person: events wait. */
  ctoBusy: (ctoSessionId: string) => boolean;
  /** Another live brain runs this CTO: that brain tells it. */
  ownedByAnotherBrain: (sessionId: string) => boolean;
  wakeCto: (ctoSessionId: string, text: string) => Promise<void>;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

const isStoredFollow = (value: unknown): value is StoredFollow => {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<StoredFollow>;
  return typeof row.id === "string"
    && typeof row.ctoSessionId === "string"
    && (row.sessionId === null || typeof row.sessionId === "string")
    && (row.laneId === null || typeof row.laneId === "string")
    && Array.isArray(row.what)
    && typeof row.createdAt === "string";
};

const followId = (ctoSessionId: string, sessionId: string | null, laneId: string | null): string =>
  `${ctoSessionId}\n${sessionId ?? ""}\n${laneId ?? ""}`;

function describe(follow: StoredFollow): string {
  const name = follow.label ? `"${follow.label}"` : null;
  if (follow.sessionId) return `chat ${name ?? follow.sessionId}`;
  if (follow.laneId) return `lane ${name ?? follow.laneId}`;
  return "every chat in this project";
}

const view = (follow: StoredFollow): CtoFollowView => ({
  following: describe(follow),
  sessionId: follow.sessionId,
  laneId: follow.laneId,
  what: [...follow.what],
  includeQuiet: follow.includeQuiet,
  since: follow.createdAt,
});

const namesOf = (follow: StoredFollow): Set<McpEventName> => {
  const names = new Set<McpEventName>(follow.what.flatMap((group) => FOLLOW_GROUPS[group] ?? []));
  // A chat's deletion always comes: it ends that chat's follow.
  names.add("chat.deleted");
  return names;
};

export function createCtoChatFollows(deps: CtoChatFollowsDeps): CtoChatFollows {
  const db = suffixedKv(deps.db, deps.kvSuffix);
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => {
    const handle = setTimeout(fn, ms);
    (handle as { unref?: () => void }).unref?.();
    return handle;
  });
  const clearTimer = deps.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  const read = (): StoredFollow[] => {
    try {
      const raw = db?.getJson(FOLLOWS_STATE_KEY);
      return Array.isArray(raw) ? raw.filter(isStoredFollow) : [];
    } catch (error) {
      deps.logger.warn("cto.follows.read_failed", { error: getErrorMessage(error) });
      return [];
    }
  };
  let follows: StoredFollow[] = read();
  const save = (): void => {
    follows = follows.slice(-CTO_FOLLOWS_CAP);
    try {
      db?.setJson(FOLLOWS_STATE_KEY, follows);
    } catch (error) {
      deps.logger.warn("cto.follows.save_failed", { error: getErrorMessage(error) });
    }
  };

  const hubProjectId = deps.hubProjectId;
  /** `unsure`: queued events whose lane a lane follow needs is known only after the identity read. */
  type Queue = { entries: McpHubEntry[]; unsure: Set<McpHubEntry>; dropped: number; timer: unknown; flushing: boolean };
  const queues = new Map<string, Queue>();
  let disposed = false;

  const arm = (ctoSessionId: string, ms: number): void => {
    const queue = queues.get(ctoSessionId);
    if (!queue || disposed) return;
    if (queue.timer != null) clearTimer(queue.timer);
    queue.timer = setTimer(() => {
      queue.timer = null;
      void flush(ctoSessionId);
    }, ms);
  };

  /** Whether an event, as read now, is one this follow tells. */
  const matches = (follow: StoredFollow, entry: McpHubEntry, identity: McpChatIdentity | null): boolean => {
    if (!namesOf(follow).has(entry.name)) return false;
    const parentId = identity?.parentSessionId ?? null;
    // A chat that reports to this CTO already tells it its turns and cards.
    if (parentId === follow.ctoSessionId && CHILD_REPORTED.has(entry.name)) return false;
    if (follow.sessionId) return entry.sessionId === follow.sessionId;
    const laneId = entry.sessionId ? identity?.laneId ?? null : (typeof entry.data.laneId === "string" ? entry.data.laneId : null);
    if (follow.laneId && laneId !== follow.laneId) return false;
    // A lane or the project: chats another chat started report to that chat, except this CTO's own.
    return !parentId || parentId === follow.ctoSessionId;
  };

  const lineFor = async (entry: McpHubEntry, identity: McpChatIdentity | null, includeQuiet: boolean): Promise<string | null> => {
    let reply: string | null | undefined;
    if (entry.name === "chat.turn_ended" && entry.sessionId) {
      // A read that failed is not "no reply": the turn is told, without its reply.
      let readFailed = false;
      const found = await mcpChatSource(entry.projectId)
        ?.finalReply(entry.sessionId, entry.turnId, entry.turnStartedAt, entry.at, entry.nextTurnStartedAt)
        .catch((error: unknown) => {
          readFailed = true;
          deps.logger.warn("cto.follow_reply_read_failed", { sessionId: entry.sessionId, error: getErrorMessage(error) });
          return null;
        });
      // Not read: the line says only that the turn ended, never "nothing to report".
      reply = readFailed ? undefined : found?.text?.trim() || null;
      if (entry.quietIfNoReply && !reply && !readFailed && !includeQuiet) return null;
    }
    const summary = eventSummary(entry.name, { title: identity?.title ?? null, ...entry.data }, reply);
    const proofId = entry.name === "chat.proof" && typeof entry.data.artifactId === "string" ? ` (proof ${entry.data.artifactId})` : "";
    return `- ${summary}${proofId}${entry.sessionId ? ` [chat ${entry.sessionId}]` : ""}`;
  };

  const flush = async (ctoSessionId: string): Promise<void> => {
    const queue = queues.get(ctoSessionId);
    if (!queue || queue.flushing || disposed) return;
    if (deps.ownedByAnotherBrain(ctoSessionId)) {
      queues.delete(ctoSessionId);
      return;
    }
    // Held: the CTO's turn end or answered card (hub events for its thread) sends it.
    if (deps.ctoBusy(ctoSessionId)) return;
    const youngest = queue.entries.reduce((at, entry) => (entry.quietIfNoReply ? Math.max(at, entry.at) : at), 0);
    if (youngest && now() - youngest < QUIET_SETTLE_MS) {
      arm(ctoSessionId, QUIET_SETTLE_MS - (now() - youngest));
      return;
    }
    const entries = queue.entries;
    const dropped = queue.dropped;
    queue.entries = [];
    queue.unsure = new Set();
    queue.dropped = 0;
    queue.flushing = true;
    try {
      const lines: string[] = [];
      const ended: string[] = [];
      for (const entry of entries) {
        const identity = entry.sessionId
          ? (await mcpChatSource(entry.projectId)?.identity(entry.sessionId).catch((error: unknown) => {
            deps.logger.warn("cto.follow_identity_read_failed", { sessionId: entry.sessionId, error: getErrorMessage(error) });
            return null;
          })) ?? mcpDeletedChat(entry.sessionId)
          : null;
        const told = follows.filter((follow) => follow.ctoSessionId === ctoSessionId && matches(follow, entry, identity));
        if (!told.length) continue;
        const line = await lineFor(entry, identity, told.some((follow) => follow.includeQuiet));
        if (line && !lines.includes(line)) lines.push(line);
        if (entry.name === "chat.deleted") {
          for (const follow of told) if (follow.sessionId === entry.sessionId) ended.push(follow.id);
        }
      }
      if (ended.length) {
        follows = follows.filter((follow) => !ended.includes(follow.id));
        save();
      }
      if (!lines.length) return;
      const more = lines.length - WAKE_MAX_LINES + dropped;
      const text = [
        "Followed chats (followChat):",
        ...lines.slice(0, WAKE_MAX_LINES),
        ...(more > 0 ? [`- and ${more} more.`] : []),
        ...(ended.length ? [`Stopped following ${ended.length === 1 ? "a deleted chat" : `${ended.length} deleted chats`}.`] : []),
        "Pass on only what matters to the person; otherwise end with noReply.",
      ].join("\n");
      try {
        await deps.wakeCto(ctoSessionId, text);
        deps.logger.info("cto.follows.woke", { ctoSessionId, events: lines.length });
      } catch (error) {
        deps.logger.warn("cto.follows.wake_failed", { ctoSessionId, error: getErrorMessage(error) });
      }
    } finally {
      queue.flushing = false;
      if (queue.entries.length) arm(ctoSessionId, BATCH_WAIT_MS);
      else if (queue.timer == null) queues.delete(ctoSessionId);
    }
  };

  const unsubscribe = onMcpEvent((entry) => {
    if (!follows.length || disposed) return;
    const sessionId = entry.sessionId;
    // Another project's event (or no hub for this one): nothing to read.
    if (!hubProjectId || entry.projectId !== hubProjectId) return;
    if (sessionId && deps.isCtoSession(sessionId)) {
      // The CTO's own thread: never followed. Its turn end frees a held batch.
      if (queues.has(sessionId) && CTO_SETTLED.has(entry.name)) arm(sessionId, AFTER_CTO_TURN_MS);
      return;
    }
    // The event's lane without a read: a PR event carries it, a chat's comes
    // from memory (or a CLI turn's own data); undefined when only the identity read knows it.
    const dataLane = typeof entry.data.laneId === "string" ? entry.data.laneId : null;
    const lane: string | null | undefined = sessionId
      ? deps.laneOfChat?.(sessionId) ?? (dataLane ?? undefined)
      : dataLane;
    // Per CTO: true when a follow matches on what is known now, "maybe" when only the lane is still unknown.
    const ctoMatches = new Map<string, true | "maybe">();
    for (const follow of follows) {
      if (!namesOf(follow).has(entry.name)) continue;
      let match: true | "maybe" | false;
      if (follow.sessionId) match = follow.sessionId === sessionId;
      else if (!follow.laneId) match = true;
      else if (lane === undefined) match = "maybe";
      else match = lane === follow.laneId;
      if (match === false) continue;
      if (ctoMatches.get(follow.ctoSessionId) !== true) ctoMatches.set(follow.ctoSessionId, match);
    }
    for (const [ctoSessionId, match] of ctoMatches) {
      let queue = queues.get(ctoSessionId);
      if (!queue) {
        queue = { entries: [], unsure: new Set(), dropped: 0, timer: null, flushing: false };
        queues.set(ctoSessionId, queue);
      }
      queue.entries.push(entry);
      if (match === "maybe") queue.unsure.add(entry);
      if (queue.entries.length > QUEUE_CAP) {
        // Past the cap, an event whose lane is not known yet goes before one that matched.
        const [oldestUnsure] = queue.unsure;
        const index = oldestUnsure ? queue.entries.indexOf(oldestUnsure) : 0;
        const [gone] = queue.entries.splice(Math.max(0, index), 1);
        if (gone) queue.unsure.delete(gone);
        queue.dropped += 1;
      }
      if (queue.timer == null && !queue.flushing) arm(ctoSessionId, BATCH_WAIT_MS);
    }
  });

  return {
    follow: ({ ctoSessionId, sessionId, laneId, label, what, includeQuiet }) => {
      const session = sessionId?.trim() || null;
      const lane = session ? null : laneId?.trim() || null;
      const groups = what?.length ? CTO_FOLLOW_GROUPS.filter((group) => what.includes(group)) : [...CTO_FOLLOW_GROUPS];
      const id = followId(ctoSessionId, session, lane);
      const existing = follows.find((follow) => follow.id === id);
      const next: StoredFollow = {
        id,
        ctoSessionId,
        sessionId: session,
        laneId: lane,
        label: label?.trim() || existing?.label || null,
        what: groups,
        includeQuiet: includeQuiet === true,
        createdAt: existing?.createdAt ?? new Date(now()).toISOString(),
      };
      follows = [...follows.filter((follow) => follow.id !== id), next];
      // The oldest follows past the cap end here; the tool names them.
      const evicted = follows.slice(0, Math.max(0, follows.length - CTO_FOLLOWS_CAP));
      save();
      return { follow: view(next), replaced: Boolean(existing), evicted: evicted.map(view) };
    },
    stop: ({ ctoSessionId, sessionId, laneId }) => {
      const session = sessionId?.trim() || null;
      const id = followId(ctoSessionId, session, session ? null : laneId?.trim() || null);
      const found = follows.find((follow) => follow.id === id);
      if (!found) return null;
      follows = follows.filter((follow) => follow.id !== id);
      save();
      return view(found);
    },
    list: (ctoSessionId) => follows.filter((follow) => follow.ctoSessionId === ctoSessionId).map(view),
    dispose: () => {
      disposed = true;
      unsubscribe();
      for (const queue of queues.values()) if (queue.timer != null) clearTimer(queue.timer);
      queues.clear();
    },
  };
}

/**
 * `followChat`'s view of the follows, bound to one CTO thread. `follows` is
 * read only when a tool runs, so a tool map built before the service exists
 * is safe.
 */
export function bindFollowTools(
  follows: () => CtoChatFollows | null,
  ctoSessionId: string,
  lookups: {
    /** A chat of this project on this machine, or null; `isCto` when it is a CTO thread. */
    chatHere: (sessionId: string) => { title: string | null; isCto: boolean } | null;
    /** The machine's name a chat this CTO started elsewhere runs on, or null. */
    remoteChildMachine: (ctoSessionId: string, sessionId: string) => string | null;
  },
): CtoFollowChatsDeps {
  const service = (): CtoChatFollows => {
    const found = follows();
    if (!found) throw new Error("Following chats is not ready yet.");
    return found;
  };
  return {
    follow: (args) => service().follow({ ctoSessionId, ...args }),
    stop: (args) => service().stop({ ctoSessionId, ...args }),
    list: () => service().list(ctoSessionId),
    chatHere: (sessionId) => {
      const chat = lookups.chatHere(sessionId);
      return chat ? { title: chat.title, isCto: chat.isCto || sessionId === ctoSessionId } : null;
    },
    remoteChildMachine: (sessionId) => lookups.remoteChildMachine(ctoSessionId, sessionId),
  };
}
