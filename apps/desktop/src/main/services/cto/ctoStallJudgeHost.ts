import type { AgentChatProvider, AgentChatSessionSummary, PendingInputRequest } from "../../../shared/types/chat";
import type { CtoNeedsSnapshot } from "../../../shared/types/cto";
import type { PrSummary } from "../../../shared/types/prs";
import type { TerminalSessionDetail } from "../../../shared/types/sessions";
import type { FeatureAnalytics } from "../analytics/featureProductAnalytics";
import { reportCtoStall } from "../analytics/ctoStallProductAnalytics";
import type { Logger } from "../logging/logger";
import { getErrorMessage, nowIso } from "../shared/utils";
import {
  createCtoStallJudge,
  ctoChildMovedAt,
  type CtoChildFacts,
  type CtoNeedChild,
  type CtoStallJudge,
  type KvDb,
} from "./ctoStallJudge";
import { createCtoRemoteChildren, type CtoRemoteChild, type CtoRemoteChildNote } from "./ctoRemoteChildren";

/**
 * The chat service's side of the CTO stall judge: it reads the CTO's children
 * out of the chat service (loaded chats, saved rows, summaries, the PR cache)
 * as the judge's facts, and answers the CTO's `setNeed` and the clients'
 * `getNeeds`. The judge watches children on this machine only: a chat the CTO
 * started on another machine has no parent link here and keeps its check-back
 * schedule. A "Waiting on you" line is the CTO's own record, so it may name a
 * chat on another machine too, when the CTO's record of remote launches
 * (`ctoRemoteChildren.ts`) shows the CTO started it.
 */

/** The kv store the CTO's kv-backed parts use (`KvDb`). */
export type BotKvDb = { getJson: (key: string) => unknown; setJson: (key: string, value: unknown) => void };

/**
 * The kv store with every key suffixed (`kvSuffix`): one scout's
 * `cto:follows:v1:<botId>` beside another's. An empty suffix is the store as is.
 */
export function suffixedKv<T extends BotKvDb | null>(db: T, suffix: string | null | undefined): T {
  if (!db || !suffix) return db;
  const inner: BotKvDb = db;
  return {
    getJson: (key: string) => inner.getJson(`${key}${suffix}`),
    setJson: (key: string, value: unknown) => inner.setJson(`${key}${suffix}`, value),
  } as T;
}

/** What the host reads about a chat loaded in this brain. Memory only, so it is cheap on every chat event. */
export type CtoHostLoadedChat = {
  parentId: string | null;
  identityKey: string | null;
  deleted: boolean;
  /**
   * The loaded chat's last committed event timestamp (ISO), updated on real
   * provider output across all providers (unlike the persisted SQLite row,
   * which can stay stale during long active turns, and unlike `summary`,
   * whose fallback moves on saved-state rewrites).
   */
  lastActivityAt?: string | null;
  /**
   * Live-only mid-turn activity timestamp (ISO, e.g. retries/heartbeats);
   * never initialized from disk load, so idle chats never look freshly active.
   */
  lastLiveActivityAt?: string | null;
};

/**
 * Resolves a child chat's real last activity timestamp from its persisted
 * SQLite row plus the loaded runtime's live-only event clock.
 *
 * Across all 13 providers, live committed and mid-turn events advance
 * `loaded.lastLiveActivityAt` in memory even while `row.lastActivityAt` in
 * SQLite stays stale during a long turn. `loaded.lastActivityAt` is NOT used
 * here because reload initializes it from `persisted.updatedAt`, which also
 * moves on metadata-only saves (e.g. releasing a runtime). `lastLiveActivityAt`
 * is only set on real events and only counted while a turn is active so idle
 * or reloaded chats never falsely reset.
 */
export function resolveCtoChildLastActivityAt(
  rowLastActivityAt: string | null | undefined,
  loaded: Pick<CtoHostLoadedChat, "lastActivityAt" | "lastLiveActivityAt"> | null | undefined,
  turnActive: boolean,
  fallback: string,
): string {
  const candidates = [
    rowLastActivityAt,
    turnActive ? loaded?.lastLiveActivityAt : null,
  ];
  let bestMs = Number.NaN;
  let bestIso: string | null = null;
  for (const time of candidates) {
    const trimmed = time?.trim();
    if (!trimmed) continue;
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms) && !(ms <= bestMs)) {
      bestMs = ms;
      bestIso = trimmed;
    }
  }
  return bestIso ?? fallback;
}

export type CtoStallJudgeHostDeps = {
  logger: Pick<Logger, "info" | "warn">;
  db: KvDb | null;
  /**
   * DAEX Scouts: appended to every kv key this host and its judge write
   * (`BotServiceSet.kvSuffix`). Empty in a project runtime, so a project's
   * CTO keeps `cto:stall-nudges:v1`, `cto:needs:v1`, `cto:stall-last-nudge:v1`
   * and `cto:remote-children:v1`.
   */
  kvSuffix?: string | null;
  /** Coarse product analytics: a nudge sent or refused, a line set. */
  analytics?: FeatureAnalytics | null;
  /** A chat loaded in this brain, or null. */
  loadedChat: (sessionId: string) => CtoHostLoadedChat | null;
  loadedChatIds: () => Iterable<string>;
  /** The cards a loaded chat shows; undefined when the chat is not loaded here. */
  pendingRequests: (sessionId: string) => readonly PendingInputRequest[] | undefined;
  /** The CTO is mid-turn or blocked on the person. */
  ctoBusy: (ctoSessionId: string) => boolean;
  /** The chat's saved row. */
  sessionRow: (sessionId: string) => TerminalSessionDetail | null;
  summary: (sessionId: string) => Promise<AgentChatSessionSummary | null>;
  /** Every unarchived chat, for the one-time list of the CTO's children. */
  listChats: () => Promise<AgentChatSessionSummary[]>;
  /**
   * This scout's CTO threads, newest first, for the one-time list of CTOs.
   * One host serves one scout (`kvSuffix`): never another scout's threads,
   * or its judge would nudge for them and `getCtoNeeds` could read theirs.
   * `loadedChat` likewise reports another scout's thread as no CTO.
   */
  listCtoChats: () => Promise<AgentChatSessionSummary[]>;
  /** Another live brain runs this chat. */
  ownedByAnotherBrain: (sessionId: string) => boolean;
  prForLane: (laneId: string) => PrSummary | null;
  /**
   * The child (a subagent) completed its last finished turn and its report for
   * that turn woke this CTO no earlier than `movedAt` (`ctoChildReports.ts`).
   * Memory only and cheap; false when that cannot be shown here.
   */
  childReportDelivered: (ctoSessionId: string, childSessionId: string, movedAt: string) => boolean;
  defaultTitle: (provider: AgentChatProvider) => string;
  wakeCto: (ctoSessionId: string, text: string) => Promise<void>;
  /**
   * A chat on another machine as this machine last saw it (the cross-machine
   * bridge's read of that machine, started at CTO turn starts and status
   * reads), by its machine id. Reads no network.
   * Null when that read did not see it, or the CTO cannot reach other machines.
   */
  peekRemoteChat?: (machineId: string, sessionId: string) => { done: boolean; restedAt: string | null } | null;
};

/** The machine a CTO tool call named, resolved. */
export type CtoNamedMachine = { machineId: string; name: string };

export type CtoStallJudgeHost = {
  judge: CtoStallJudge;
  /** The CTO's "Waiting on you" lines. Read-only. */
  getCtoNeeds: () => Promise<CtoNeedsSnapshot>;
  /**
   * The CTO's `setNeed`. Refused for a chat this CTO did not start: a chat
   * here must name the CTO as its parent, and a chat on another machine must
   * be in the CTO's record of remote launches.
   */
  setCtoNeed: (args: {
    ctoSessionId: string;
    childSessionId: string;
    line: string | null;
    /** The machine the tool call named; null or absent for this machine. */
    machine?: CtoNamedMachine | null;
  }) => Promise<{ set: boolean; line: string | null }>;
  /** `spawnChat` started a chat on another machine (or on DAEX Cloud, machine not known yet). */
  noteRemoteChild: (child: CtoRemoteChildNote & { ctoSessionId: string }) => void;
  /** The CTO's row for a chat it started on another machine, or null (`ctoRemoteChildren.ts`). */
  findRemoteChild: (ctoSessionId: string, childSessionId: string) => CtoRemoteChild | null;
};

/** A chat silent this long that is not loaded is history; its summary is not read. */
const HISTORY_MS = 25 * 60 * 60_000;

export function createCtoStallJudgeHost(deps: CtoStallJudgeHostDeps): CtoStallJudgeHost {
  const db = suffixedKv(deps.db, deps.kvSuffix);
  /** The CTO thread a loaded chat reports to, when both are loaded here. */
  const ctoParentOf = (sessionId: string): string | null => {
    const parentId = deps.loadedChat(sessionId)?.parentId?.trim();
    if (!parentId || parentId === sessionId) return null;
    return deps.loadedChat(parentId)?.identityKey === "cto" ? parentId : null;
  };

  /**
   * A list read once and kept (it costs a summary per chat), retried after a
   * failure. The loaded chats add whatever came later.
   */
  const onceList = <T>(read: () => Promise<T[]>, what: string) => {
    let cached: Promise<T[]> | null = null;
    return async (): Promise<T[]> => {
      cached ??= read().catch((error: unknown) => {
        cached = null;
        deps.logger.warn("cto.stall_judge.list_failed", { what, error: getErrorMessage(error) });
        throw error;
      });
      return await cached;
    };
  };
  const seededChildLinks = onceList(async () => (await deps.listChats()).flatMap((row) => {
    const parentId = row.orchestrationParentSessionId?.trim();
    return parentId ? [{ parentId, childId: row.sessionId }] : [];
  }), "children");
  const seededCtoIds = onceList(async () => (await deps.listCtoChats()).map((cto) => cto.sessionId), "ctos");

  /**
   * The CTO threads the judge watches: loaded ones, and the ones the one-time
   * list found that still have an unarchived row (a deleted or archived CTO
   * drops out without listing again).
   */
  const ctoIds = async (): Promise<string[]> => {
    const ids = new Set<string>();
    for (const id of deps.loadedChatIds()) {
      const chat = deps.loadedChat(id);
      if (chat && !chat.deleted && chat.identityKey === "cto") ids.add(id);
    }
    for (const id of await seededCtoIds()) ids.add(id);
    return [...ids].filter((id) => {
      const row = deps.sessionRow(id);
      return Boolean(row && !row.archivedAt);
    });
  };

  /** The CTO's children: the ones the one-time list found, plus every loaded one. */
  const ctoChildIds = async (ctoSessionId: string): Promise<string[]> => {
    const ids = new Set<string>();
    for (const link of await seededChildLinks()) {
      if (link.parentId === ctoSessionId) ids.add(link.childId);
    }
    for (const id of deps.loadedChatIds()) {
      const chat = deps.loadedChat(id);
      if (chat && !chat.deleted && chat.parentId?.trim() === ctoSessionId) ids.add(id);
    }
    ids.delete(ctoSessionId);
    return [...ids];
  };

  /** The first card a loaded chat shows, or null; undefined when the chat is not loaded here. */
  const loadedCard = (sessionId: string): { key: string; kind: "question" | "permission"; text: string | null } | null | undefined => {
    const requests = deps.pendingRequests(sessionId);
    if (requests === undefined) return undefined;
    const request = requests[0];
    if (!request) return null;
    const kind = request.kind === "approval" || request.kind === "permissions" ? "permission" : "question";
    const text = request.title?.trim() || request.questions[0]?.question?.trim() || request.description?.trim() || null;
    return { key: request.itemId ?? request.requestId, kind, text };
  };

  /** When the judge first saw each child's current card. Memory only: it times the wait, never a key. */
  const cardFirstSeen = new Map<string, { key: string; at: string }>();
  const cardSeenAt = (sessionId: string, key: string | null | undefined): string | null => {
    if (!key) {
      cardFirstSeen.delete(sessionId);
      return null;
    }
    const seen = cardFirstSeen.get(sessionId);
    if (seen?.key === key) return seen.at;
    const at = nowIso();
    cardFirstSeen.set(sessionId, { key, at });
    return at;
  };

  /**
   * What every reader of a child agrees on: its title, last output, running
   * turn, failed turn, and the card it waits on. The card's key is the saved
   * `pendingInputItemId` first, so a restart (child not loaded) reads the same
   * key; else the loaded card's. Null when it waits on nothing; undefined when
   * that is not known here.
   */
  const childBasics = (sessionId: string, row: TerminalSessionDetail, summary: AgentChatSessionSummary) => {
    const awaitingInput = Boolean(summary.awaitingInput || summary.pendingInputItemId);
    const card = awaitingInput ? loadedCard(sessionId) : null;
    const savedKey = summary.pendingInputItemId?.trim();
    const pendingKey: string | null | undefined = !awaitingInput ? null
      : savedKey ? savedKey
        : card === undefined ? undefined : (card?.key ?? null);
    const loaded = deps.loadedChat(sessionId);
    const turnActive = summary.status === "active" || Boolean(summary.currentTurnStartedAt) || Boolean(summary.turnAcceptedAt);
    return {
      title: summary.title?.trim() || row.title?.trim() || deps.defaultTitle(summary.provider),
      lastActivityAt: resolveCtoChildLastActivityAt(
        row.lastActivityAt,
        loaded,
        turnActive,
        row.startedAt ?? summary.startedAt,
      ),
      // A turn start is a move even before any output.
      turnStartedAt: summary.currentTurnStartedAt?.trim() || summary.turnAcceptedAt?.trim() || null,
      lastTurnFailedAt: row.lastTurnFailedAt ?? null,
      awaitingInput,
      card,
      pendingKey,
    };
  };

  const readChildFacts = async (ctoSessionId: string, childSessionId: string, nowMs: number): Promise<CtoChildFacts | null> => {
    const row = deps.sessionRow(childSessionId);
    if (!row || row.archivedAt) return null;
    // Cheap skip before a summary: a chat that has not moved in a day is history.
    const rowSeenMs = Date.parse(row.lastActivityAt ?? row.startedAt ?? "");
    if (Number.isFinite(rowSeenMs) && nowMs - rowSeenMs > HISTORY_MS && !deps.loadedChat(childSessionId)) return null;
    let summary: AgentChatSessionSummary | null;
    try {
      summary = await deps.summary(childSessionId);
    } catch (error) {
      deps.logger.warn("cto.stall_judge.child_read_failed", { childSessionId, error: getErrorMessage(error) });
      return null;
    }
    if (!summary) return null;
    const basics = childBasics(childSessionId, row, summary);
    const snoozedUntilMs = row.snoozedUntil ? Date.parse(row.snoozedUntil) : Number.NaN;
    const pr = deps.prForLane(summary.laneId);
    const prIsThisChats = Boolean(pr && (!pr.chatSessionIds?.length || pr.chatSessionIds.includes(childSessionId)));
    const turnActive = summary.status === "active" || Boolean(summary.currentTurnStartedAt) || Boolean(summary.turnAcceptedAt);
    return {
      sessionId: childSessionId,
      title: basics.title,
      lastActivityAt: basics.lastActivityAt,
      turnStartedAt: basics.turnStartedAt,
      lastTurnFailedAt: basics.lastTurnFailedAt,
      ended: Boolean(summary.archivedAt),
      turnActive,
      awaitingInput: basics.awaitingInput,
      pendingKind: basics.card?.kind ?? null,
      pendingText: basics.card?.text ?? null,
      pendingKey: basics.pendingKey,
      pendingSeenAt: cardSeenAt(childSessionId, basics.pendingKey),
      quietOnPurpose: Boolean(row.settledAt)
        || (Number.isFinite(snoozedUntilMs) && snoozedUntilMs > nowMs)
        || Boolean(summary.usageLimitParkedUntil)
        || Boolean(summary.awaitingOwnWorkAt)
        || Boolean(summary.nextWakeAt)
        || Boolean(summary.activePrWatch)
        || (summary.activeBackgroundTaskCount ?? 0) > 0,
      // Only an idle child can be told by its report; a running or waiting one is not asked.
      lastTurnReported: !turnActive && !basics.awaitingInput
        && deps.childReportDelivered(ctoSessionId, childSessionId, ctoChildMovedAt(basics)),
      pr: pr && prIsThisChats && (pr.state === "open" || pr.state === "draft")
        ? {
            number: pr.githubPrNumber,
            state: pr.state,
            mergeConflicts: pr.mergeConflicts === true,
            checks: pr.checksStatus,
            behindBaseBy: pr.behindBaseBy ?? null,
            review: pr.reviewStatus,
            headSha: pr.headSha ?? null,
          }
        : null,
      lastWords: summary.lastOutputPreview?.trim() || summary.summary?.trim() || null,
    };
  };

  /** What a need reads about its child. Null only when the chat is gone; a failed read throws. */
  const readNeedChild = async (childSessionId: string): Promise<CtoNeedChild | null> => {
    const row = deps.sessionRow(childSessionId);
    if (!row) return null;
    const summary = await deps.summary(childSessionId);
    if (!summary) return null;
    const basics = childBasics(childSessionId, row, summary);
    return {
      title: basics.title,
      laneId: summary.laneId ?? null,
      movedAt: ctoChildMovedAt(basics),
      ended: Boolean(row.archivedAt || summary.archivedAt),
      pendingKey: basics.pendingKey,
    };
  };

  /**
   * A remote child as its need reads it, from this machine's last read of that
   * machine (the pin is the machine id). Undefined when that read did not see
   * it: the need is kept, never dropped as gone.
   */
  const readRemoteNeedChild = (machineId: string, childSessionId: string): CtoNeedChild | undefined => {
    const seen = deps.peekRemoteChat?.(machineId, childSessionId);
    if (!seen) return undefined;
    return {
      title: "",
      laneId: null,
      // It rested after a turn: a turn after the need is a move. A chat still
      // working or waiting has not rested, and its need holds.
      movedAt: seen.restedAt,
      ended: seen.done,
    };
  };

  const remoteChildren = createCtoRemoteChildren({ db, logger: deps.logger });

  const judge = createCtoStallJudge({
    logger: deps.logger,
    db,
    // A CTO another live brain runs is that brain's to nudge, or both would.
    listCtoSessionIds: async () => (await ctoIds()).filter((sessionId) => !deps.ownedByAnotherBrain(sessionId)),
    readChildren: async (ctoSessionId) => {
      const nowMs = Date.now();
      const facts: CtoChildFacts[] = [];
      for (const childSessionId of await ctoChildIds(ctoSessionId)) {
        const child = await readChildFacts(ctoSessionId, childSessionId, nowMs);
        if (child) facts.push(child);
      }
      return facts;
    },
    readNeedChild,
    readRemoteNeedChild,
    ctoBusy: deps.ctoBusy,
    wakeCto: async (ctoSessionId, text) => {
      try {
        await deps.wakeCto(ctoSessionId, text);
      } catch (error) {
        reportCtoStall(deps.analytics, "cto_stall_nudge", "failed");
        throw error;
      }
      reportCtoStall(deps.analytics, "cto_stall_nudge", "completed");
    },
    ctoParentOf,
    isCtoSession: (sessionId) => deps.loadedChat(sessionId)?.identityKey === "cto",
  });

  return {
    judge,
    getCtoNeeds: async () => {
      // This scout's thread as every reader picks it (newest first, as
      // ensureIdentitySession and the attention badge do), so the card shows
      // the thread the person opens. `listCtoChats` lists this scout's only.
      const ctoSessionId = (await deps.listCtoChats())[0]?.sessionId;
      if (!ctoSessionId) return { needs: [] };
      return { needs: await judge.listNeeds(ctoSessionId) };
    },
    noteRemoteChild: (child) => remoteChildren.note(child),
    findRemoteChild: (ctoSessionId, childSessionId) => remoteChildren.find(ctoSessionId, childSessionId),
    setCtoNeed: async (args) => {
      const childSessionId = args.childSessionId.trim();
      const notStarted = () => new Error(`Chat '${childSessionId}' was not started by this CTO, so it cannot have a "Waiting on you" line.`);
      /**
       * A chat on another machine: the CTO's record of its remote launches is
       * the proof. The line is the CTO's own, so it is kept here; only its
       * child lives there. A row with no machine (a DAEX Cloud launch) takes
       * the machine the call names.
       */
      const setRemote = (machine: CtoNamedMachine | null) => {
        const launched = remoteChildren.find(args.ctoSessionId, childSessionId);
        if (!launched) throw notStarted();
        if (machine && launched.machineId && launched.machineId !== machine.machineId) {
          throw new Error(`Chat '${childSessionId}' runs on ${launched.machineName ?? "another machine"}, not on ${machine.name}.`);
        }
        const machineId = launched.machineId ?? machine?.machineId ?? null;
        if (!machineId) {
          throw new Error(`Pass machine: the name of the DAEX Cloud computer chat '${childSessionId}' runs on (listMachines).`);
        }
        const result = judge.setNeed({
          ctoSessionId: args.ctoSessionId,
          childSessionId,
          line: args.line,
          childTitle: launched.title ?? undefined,
          laneId: null,
          machineId,
          machineName: launched.machineName ?? machine?.name ?? null,
        });
        if (result.set) reportCtoStall(deps.analytics, "cto_need", "started");
        return result;
      };
      if (args.machine) return setRemote(args.machine);
      // A read that fails is an error, not "not your chat".
      const summary = await deps.summary(childSessionId);
      const parentId = deps.loadedChat(childSessionId)?.parentId?.trim() || summary?.orchestrationParentSessionId?.trim() || null;
      if (parentId !== args.ctoSessionId) {
        // Not a chat of this CTO's here: one it started on another machine
        // is still its own, by its record.
        if (!summary && remoteChildren.find(args.ctoSessionId, childSessionId)) return setRemote(null);
        throw notStarted();
      }
      const row = deps.sessionRow(childSessionId);
      const basics = summary && row ? childBasics(childSessionId, row, summary) : null;
      const result = judge.setNeed({
        ctoSessionId: args.ctoSessionId,
        childSessionId,
        line: args.line,
        // A need set on a card ends when that card is answered.
        pendingKey: basics?.pendingKey ?? null,
        childTitle: basics?.title,
        laneId: summary?.laneId ?? null,
      });
      if (result.set) reportCtoStall(deps.analytics, "cto_need", "started");
      return result;
    },
  };
}
