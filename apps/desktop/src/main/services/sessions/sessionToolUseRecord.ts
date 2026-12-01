import {
  compareSessionToolUse,
  isSessionToolUseLive,
  sessionToolUseKey,
  type SessionToolUse,
  type SessionToolUseDesktopKind,
  type SessionToolUseTool,
  type SessionToolUseTurn,
} from "../../../shared/sessionToolUse";

/**
 * The brain's record of which tools each session uses (`shared/sessionToolUse.ts`).
 *
 * Two parts, and neither needs a timer:
 *
 * - **Uses**, noted where the brain sees an agent's tool call: the action
 *   dispatch point (simulator, emulator, screen, App Control, browser, cloud
 *   iPhone) and the `machines.call` forward point (work on another machine).
 *   Kept in memory only: a use counts for the turn it happened in, and a
 *   brain restart ends every turn.
 * - **Holds**, read from the services that hold a tool for a session (a device
 *   lease, the screen's input lease, the cloud iPhone's holder) every time a
 *   summary is built. A hold is never copied here, so a mark lasts exactly as
 *   long as the claim it reads: it survives a brain restart only when the
 *   claim does, and it goes with a released claim at the next read.
 *
 * A session's marks are its holds plus the uses of the turn that runs now
 * (`isSessionToolUseLive`). A session's uses go when it ends or is deleted.
 */

export type SessionToolHold = {
  sessionId: string;
  tool: SessionToolUseTool;
  machineKey?: string | null;
  machineName?: string | null;
  machinePlatform?: string | null;
  desktopKind?: SessionToolUseDesktopKind | null;
  /** The held device's name, when the source knows it. */
  target?: string | null;
  /** When the hold began (ISO), when the source knows. */
  since?: string | null;
};

/** One service's current holds. Must be cheap and synchronous: it runs on every summary build. */
export type SessionToolHoldSource = () => readonly SessionToolHold[];

export type SessionToolUseNote = {
  sessionId: string;
  tool: SessionToolUseTool;
  /** Another machine the tool ran on (`--machine`). */
  machine?: { key: string; name: string | null; platform: string | null } | null;
  desktopKind?: SessionToolUseDesktopKind | null;
  /**
   * When the call began (ms), when that was before it reached the record (a
   * call to another machine that waited on a wake or a clone). The use counts
   * for the turn it began in, never a later one. Default: now.
   */
  usedAt?: number | null;
};

/** What a read needs of the session: whether it still runs, and its turn. */
export type SessionToolUseRow = SessionToolUseTurn & {
  id: string;
  /** Ended: the session no longer runs, so its uses go. */
  ended?: boolean;
  /** Archived: shows no marks, but its uses stay (unarchived mid-turn, they show again). */
  hidden?: boolean;
};

/** No turn of the session runs: its runtime is not running or waiting on the person mid-turn. */
const turnRuns = (runtimeState: string | null | undefined): boolean =>
  runtimeState === "running" || runtimeState === "waiting-input";

export type SessionToolUseRecord = ReturnType<typeof createSessionToolUseRecord>;

/** Sessions kept at most; the oldest-noted ones go first. Bounds the memory of a long-lived brain. */
export const SESSION_TOOL_USE_MAX_SESSIONS = 500;

const noSettle = (_ok: boolean): void => {};

export function createSessionToolUseRecord(args: {
  now?: () => number;
  /** The live marks of these sessions may have changed: push their rows and headers. */
  onChanged?: (sessionIds: string[]) => void;
  logger?: { warn(event: string, data: Record<string, unknown>): void } | null;
} = {}) {
  const now = args.now ?? Date.now;
  /**
   * Each session's uses, one entry per tool and machine. An entry keeps the
   * calls that worked (their earliest and latest start) apart from the calls
   * still running (each with its own start), and its use is read from both:
   * so the order calls start and end in never changes what it shows, and a
   * call that fails leaves no trace.
   */
  const uses = new Map<string, Map<string, UseEntry>>();
  const sources = new Map<string, SessionToolHoldSource>();
  /** The hold keys each session had at the last `refreshHolds`, to tell which rows to push. */
  let holdSnapshot = new Map<string, string>();
  /** The keys each session's last read showed, so a use that adds a key pushes the row. */
  const shownKeys = new Map<string, string>();
  /** Names each running call within its entry. */
  let callSeq = 0;
  /** True for a session whose stamped calls may come from another session (`setCallerGuard`). */
  let callerGuard: ((sessionId: string) => boolean) | null = null;
  /** The guard threw once: said once, not on every read. */
  let guardFailureLogged = false;

  /**
   * A session the record cannot tell apart from another shows nothing: no
   * mark beats a wrong one. A guard that throws answers nothing about the
   * session, so it does not hide the marks of every session (most never share
   * a process): the session counts as its own, and the failure is logged once.
   */
  const callerIsAmbiguous = (sessionId: string): boolean => {
    if (!callerGuard) return false;
    try {
      return callerGuard(sessionId) === true;
    } catch (error) {
      if (!guardFailureLogged) {
        guardFailureLogged = true;
        args.logger?.warn("session_tool_use.caller_guard_failed", { sessionId, error: error instanceof Error ? error.message : String(error) });
      }
      return false;
    }
  };

  const readHolds = (): Map<string, SessionToolHold[]> => {
    const bySession = new Map<string, SessionToolHold[]>();
    for (const [name, source] of sources) {
      let holds: readonly SessionToolHold[];
      try {
        holds = source();
      } catch (error) {
        args.logger?.warn("session_tool_use.hold_source_failed", { source: name, error: error instanceof Error ? error.message : String(error) });
        continue;
      }
      for (const hold of holds) {
        const sessionId = hold.sessionId?.trim();
        if (!sessionId) continue;
        const list = bySession.get(sessionId);
        if (list) list.push(hold);
        else bySession.set(sessionId, [hold]);
      }
    }
    return bySession;
  };

  const keysOf = (entries: Iterable<Pick<SessionToolUse, "tool" | "machineKey">>): string =>
    [...entries].map((entry) => sessionToolUseKey(entry)).sort().join("|");

  const notify = (sessionIds: string[]) => {
    if (!sessionIds.length || !args.onChanged) return;
    try {
      args.onChanged(sessionIds);
    } catch (error) {
      args.logger?.warn("session_tool_use.notify_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  };

  /** The session's marks: its holds, then the uses still live, merged per tool and machine. */
  const marksOf = (row: SessionToolUseRow, holds: readonly SessionToolHold[] | undefined): SessionToolUse[] => {
    const sessionUses = uses.get(row.id);
    if (row.ended) {
      uses.delete(row.id);
      shownKeys.delete(row.id);
      return [];
    }
    if (row.hidden) {
      shownKeys.set(row.id, "");
      return [];
    }
    // Skipped, not deleted: the next read decides again once the doubt is gone.
    if (callerIsAmbiguous(row.id)) {
      shownKeys.set(row.id, "");
      return [];
    }
    const merged = new Map<string, SessionToolUse>();
    // A use that is not live now is skipped, never deleted: a read whose turn
    // state is a guess (a chat with no summary reads idle) must not erase the
    // marks of a turn that still runs. One entry per tool and machine, and the
    // session cap, bound what stays.
    for (const [key, entry] of sessionUses ?? []) {
      const use = entryUse(entry);
      if (use && isSessionToolUseLive(use, row)) merged.set(key, use);
    }
    const at = new Date(now()).toISOString();
    for (const hold of holds ?? []) {
      const key = sessionToolUseKey(hold);
      const used = merged.get(key);
      const since = used?.since ?? hold.since ?? at;
      merged.set(key, {
        tool: hold.tool,
        ...(hold.machineKey ? { machineKey: hold.machineKey, machineName: hold.machineName ?? null, machinePlatform: hold.machinePlatform ?? null } : {}),
        ...(hold.desktopKind ?? used?.desktopKind ? { desktopKind: hold.desktopKind ?? used?.desktopKind ?? null } : {}),
        ...(hold.target?.trim() ? { target: hold.target.trim() } : {}),
        since,
        lastUsedAt: used?.lastUsedAt ?? since,
        held: true,
      });
    }
    const marks = [...merged.values()].sort(compareSessionToolUse);
    shownKeys.set(row.id, keysOf(marks));
    return marks;
  };

  /**
   * The use of a call that starts now: it shows while the call runs. Answers
   * `settle`, called once when the call ends: a call that worked (`true`)
   * counts from its own start; one that failed (`false`) is gone, and the
   * entry reads as the other calls make it, whatever their order.
   */
  const startUse = (note: SessionToolUseNote): ((ok: boolean) => void) => {
    const sessionId = note.sessionId?.trim();
    if (!sessionId) return noSettle;
    const machineKey = note.machine?.key?.trim() || null;
    if (note.tool === "machine" && !machineKey) return noSettle;
    if (callerIsAmbiguous(sessionId)) return noSettle;
    const nowMs = now();
    const at = new Date(typeof note.usedAt === "number" && Number.isFinite(note.usedAt) ? Math.min(note.usedAt, nowMs) : nowMs).toISOString();
    let sessionUses = uses.get(sessionId);
    if (!sessionUses) {
      sessionUses = new Map();
      uses.set(sessionId, sessionUses);
      while (uses.size > SESSION_TOOL_USE_MAX_SESSIONS) {
        const oldest = uses.keys().next().value as string;
        uses.delete(oldest);
        shownKeys.delete(oldest);
      }
    }
    const key = sessionToolUseKey({ tool: note.tool, machineKey });
    let entry = sessionUses.get(key);
    if (!entry) {
      entry = { tool: note.tool, machineKey, machineName: null, machinePlatform: null, desktopKind: null, okSince: null, okLast: null, running: new Map() };
      sessionUses.set(key, entry);
    }
    if (machineKey) {
      entry.machineName = note.machine?.name ?? entry.machineName;
      entry.machinePlatform = note.machine?.platform ?? entry.machinePlatform;
    }
    entry.desktopKind = note.desktopKind ?? entry.desktopKind;
    const call = ++callSeq;
    entry.running.set(call, at);
    const shown = shownKeys.get(sessionId) ?? "";
    const addedMark = !shown.split("|").includes(key);
    if (addedMark) {
      // Shown from now on; a second use in the same turn pushes nothing.
      shownKeys.set(sessionId, shown ? `${shown}|${key}` : key);
      notify([sessionId]);
    }
    const started = entry;
    let settled = false;
    return (ok: boolean) => {
      if (settled) return;
      settled = true;
      // The session ended, was forgotten or capped out since: nothing to settle.
      if (uses.get(sessionId)?.get(key) !== started) return;
      const before = entryUse(started)?.lastUsedAt ?? null;
      started.running.delete(call);
      if (ok) {
        if (!started.okSince || at < started.okSince) started.okSince = at;
        if (!started.okLast || at > started.okLast) started.okLast = at;
        return;
      }
      if (!started.okLast && !started.running.size) uses.get(sessionId)?.delete(key);
      const after = entryUse(started)?.lastUsedAt ?? null;
      if (after === before) return;
      const shownNow = (shownKeys.get(sessionId) ?? "").split("|");
      if (!shownNow.includes(key)) return;
      // The next read decides the mark again; push so the row drops it now.
      shownKeys.set(sessionId, shownNow.filter((shownKey) => shownKey && shownKey !== key).join("|"));
      notify([sessionId]);
    };
  };

  return {
    /**
     * An agent of this session used a tool (a call that is done, or one whose
     * answer is not awaited). Pushes the session's row when the use adds a mark.
     */
    noteUse(note: SessionToolUseNote): void {
      startUse(note)(true);
    },

    /** A call that uses a tool starts: its mark shows while it runs (`startUse`). */
    startUse,

    /**
     * Says which sessions' stamped calls may really come from another session
     * (a shared agent process). Those show no marks and note no uses. `null`
     * removes it.
     */
    setCallerGuard(guard: ((sessionId: string) => boolean) | null): void {
      callerGuard = guard;
    },

    /** A service that holds tools for sessions. `null` removes it. */
    setHoldSource(name: string, source: SessionToolHoldSource | null): void {
      if (source) sources.set(name, source);
      else sources.delete(name);
    },

    /**
     * A hold may have been taken or let go (a lease call, a phone read, a
     * screen event): pushes the rows whose holds changed since the last time.
     */
    refreshHolds(): void {
      const next = new Map<string, string>();
      for (const [sessionId, holds] of readHolds()) next.set(sessionId, keysOf(holds));
      const changed: string[] = [];
      for (const [sessionId, keys] of next) if (holdSnapshot.get(sessionId) !== keys) changed.push(sessionId);
      for (const sessionId of holdSnapshot.keys()) if (!next.has(sessionId)) changed.push(sessionId);
      holdSnapshot = next;
      notify(changed);
    },

    /** One session's live marks, or null when it has none. */
    forSession(row: SessionToolUseRow): SessionToolUse[] | null {
      const marks = marksOf(row, readHolds().get(row.id));
      return marks.length ? marks : null;
    },

    /**
     * Each row with its live marks on `toolUse` (absent when none). Reads the
     * holds once for the whole list. A row's object is kept when it had no
     * marks and still has none.
     */
    withToolUse<T extends { id: string; status?: string | null; archivedAt?: string | null; runtimeState?: string | null; currentTurnStartedAt?: string | null; toolUse?: SessionToolUse[] }>(rows: T[]): T[] {
      if (!rows.length) return rows;
      const holds = sources.size ? readHolds() : new Map<string, SessionToolHold[]>();
      if (!uses.size && !holds.size) return rows;
      return rows.map((row) => {
        if (!uses.has(row.id) && !holds.has(row.id)) return row.toolUse ? withoutToolUse(row) : row;
        const marks = marksOf({
          id: row.id,
          // A row whose status left `running` (a dispose by id) while its turn
          // still runs has not ended: the chat's runtime says so, not the row.
          ended: row.status != null && row.status !== "running" && !turnRuns(row.runtimeState),
          hidden: Boolean(row.archivedAt),
          runtimeState: row.runtimeState ?? null,
          currentTurnStartedAt: row.currentTurnStartedAt ?? null,
        }, holds.get(row.id));
        if (marks.length) return { ...row, toolUse: marks };
        return row.toolUse ? withoutToolUse(row) : row;
      });
    },

    /** The session was deleted: forget its uses. */
    forgetSession(sessionId: string): void {
      uses.delete(sessionId);
      shownKeys.delete(sessionId);
    },
  };
}

/** The kind of desktop this host's lane screens are: the mark's glyph. */
export function hostDesktopKind(platform: NodeJS.Platform = process.platform): SessionToolUseDesktopKind {
  return platform === "win32" ? "windows" : platform === "linux" ? "linux" : "mac";
}

/** One tool on one machine for a session: the calls that worked, and those still running. */
type UseEntry = {
  tool: SessionToolUseTool;
  machineKey: string | null;
  machineName: string | null;
  machinePlatform: string | null;
  desktopKind: SessionToolUseDesktopKind | null;
  /** The earliest and latest start (ISO) of the calls that worked; null when none has. */
  okSince: string | null;
  okLast: string | null;
  /** Each running call's own start (ISO). */
  running: Map<number, string>;
};

/** The entry's use: from its worked calls and its running ones; null when it has neither. */
function entryUse(entry: UseEntry): SessionToolUse | null {
  let since = entry.okSince;
  let last = entry.okLast;
  for (const at of entry.running.values()) {
    if (!since || at < since) since = at;
    if (!last || at > last) last = at;
  }
  if (!since || !last) return null;
  return {
    tool: entry.tool,
    ...(entry.machineKey ? { machineKey: entry.machineKey, machineName: entry.machineName, machinePlatform: entry.machinePlatform } : {}),
    ...(entry.desktopKind ? { desktopKind: entry.desktopKind } : {}),
    since,
    lastUsedAt: last,
    held: false,
  };
}

function withoutToolUse<T extends { toolUse?: SessionToolUse[] }>(row: T): T {
  const { toolUse: _dropped, ...rest } = row;
  return rest as T;
}
