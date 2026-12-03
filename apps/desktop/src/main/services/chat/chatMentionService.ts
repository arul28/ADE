// Suggestion + expansion backend for composer @-mentions of chats, lanes,
// terminals, pull requests, account machines and the account's scouts.
//
// Two responsibilities, deliberately split by cost:
//   1. `listChatMentionSuggestions` — menu-time. Roster reads only (session
//      list, lane list, terminal list, local PR rows, a cached machine
//      directory read). No transcript or PTY reads happen here, so
//      keystroke-rate calls stay cheap.
//   2. `resolveChatMentionDetails` — send-time, once per message. Adds the
//      bounded preview (last exchange / lane branch+PR / PTY tail / machine
//      snapshot).
//
// Everything is injected so the module is testable without Electron, and so the
// desktop main process and the `ade` runtime share one implementation.

import { maskBrowserTabMentions } from "../../../shared/browserTabMention";
import {
  CHAT_MENTION_KINDS,
  appendChatMentionBlocks,
  chatMentionTitle,
  collectChatMentionTargets,
  isMentionablePr,
  laneMentionSuggestion,
  mentionEpoch,
  mentionFirstLine,
  parseChatMentionKindFilter,
  parsePersonMentionId,
  personMentionId,
  personMentionSourceLabel,
  prMentionSuggestion,
  rankChatMentionMenu,
  renderChatMentionBlock,
  renderUnresolvedChatMentionBlock,
} from "../../../shared/chatMentions";
import {
  accountMachineMentionSuggestion,
  buildAccountMachineSnapshot,
  describeAccountMachinePresence,
  findMachineByMentionId,
  formatAccountMachineSnapshotText,
  machineMentionId,
} from "../../../shared/accountMachineSnapshot";
import type { AdeAccountMachine, AdeAccountMachinesResult } from "../../../shared/types/account";
import type { AttentionSnapshot } from "../../../shared/types/attention";
import {
  buildModelMentionDetail,
  parseModelMentions,
  type ModelMentionModelInfo,
} from "../../../shared/modelMentions";
import type {
  ChatMentionDetail,
  ChatMentionKind,
  ChatMentionPersonSource,
  ChatMentionSuggestArgs,
  ChatMentionSuggestResult,
  ChatMentionSuggestion,
} from "../../../shared/types/chatMentions";
import type { AgentChatSessionSummary, AgentChatTranscriptEntry } from "../../../shared/types/chat";
import type { LaneSummary } from "../../../shared/types/lanes";
import type { PrSummary } from "../../../shared/types/prs";
import type { ChatTerminalPreviewResult, ChatTerminalSession } from "../../../shared/types/sessions";
import type { McpRegistryServer, McpRegistryState } from "../../../shared/mcpRegistry";
import { laneDisplayName } from "../../../shared/laneDisplayName";
import { BRAND } from "../../../shared/brand";
import type { BotRegistryParse, BotSummary } from "../../../shared/types/bots";

/** Transcript entries pulled for one chat preview. Kept tiny on purpose. */
const CHAT_PREVIEW_ENTRY_LIMIT = 6;
const CHAT_PREVIEW_MAX_CHARS = 1200;
/** PTY tail: last N lines, per the locked design. */
const TERMINAL_PREVIEW_LINES = 15;
const TERMINAL_PREVIEW_MAX_BYTES = 4096;
/**
 * How long one roster read is reused across calls.
 *
 * The @-menu fires per keystroke and the chat roster is a synchronous
 * per-session JSON read on the main process, so an uncached menu could cost
 * hundreds of file reads per query. 1.5s is long enough to cover a burst of
 * typing and short enough that a lane or terminal created in another window
 * shows up on the user's next pause.
 */
const ROSTER_CACHE_TTL_MS = 1500;
/**
 * The machine directory and Activity feed are network reads (account Worker,
 * push relay), so the menu reuses one read for longer than the local roster.
 * Send time always reads fresh: an expansion is a snapshot of "now".
 */
const MACHINE_CACHE_TTL_MS = 30_000;
/** Upper bound on one directory/Activity read, so a hung relay never blocks the menu or a send. */
const MACHINE_READ_TIMEOUT_MS = 4_000;
/** How long one menu query waits for a cold machine read before answering without it. */
const MACHINE_MENU_WAIT_MS = 800;
/**
 * People change rarely, and each source is a network read (Linear, GitHub),
 * so one good read is reused for minutes. A failed or disconnected source is
 * asked again only after a pause, so typing never fans out into API calls.
 */
const PEOPLE_CACHE_TTL_MS = 5 * 60_000;
const PEOPLE_RETRY_PAUSE_MS = 60_000;

/** One person a mention can name. Never carries an email. */
export type ChatMentionPerson = {
  source: ChatMentionPersonSource;
  /** The source's own id: the Linear user id, the GitHub login. */
  key: string;
  name: string;
  /** Linear display name, GitHub login. */
  handle: string | null;
  /** GitHub only: `owner/name` of the repository they can be assigned in. */
  repo?: string | null;
};

/** One source's people, or null when the integration is not connected here. */
export type ChatMentionPeopleReader = () => Promise<ChatMentionPerson[] | null>;

export type ChatMentionServiceDeps = {
  /** Project-scoped chat roster. Archived/personal rows are filtered here. */
  listChatSessions: () => Promise<AgentChatSessionSummary[]>;
  /** Bounded tail read of one chat transcript. */
  readChatTranscript: (args: {
    sessionId: string;
    limit: number;
    maxChars: number;
  }) => Promise<{ entries: AgentChatTranscriptEntry[] }>;
  listLanes: () => Promise<LaneSummary[]>;
  /** Optional: PR number/state per lane. Absent in runtimes without prService. */
  listPrs?: (() => PrSummary[]) | null;
  /** Optional: terminal roster. Absent when the runtime has no ptyService. */
  listTerminals?: (() => ChatTerminalSession[]) | null;
  /** Optional: bounded PTY snapshot/transcript tail. */
  previewTerminal?:
    | ((args: { terminalId: string; maxBytes: number }) => Promise<ChatTerminalPreviewResult | null>)
    | null;
  /**
   * Optional: the ADE account machine directory, read inside the brain. This
   * is deliberately NOT the CTO-only `account.listMachines` action: the
   * mention service only ever reads presence through it, so a chat-role
   * caller can mention a machine without being granted that action.
   */
  listAccountMachines?: (() => Promise<AdeAccountMachinesResult>) | null;
  /** Optional: account-wide Activity, the only cross-machine source of projects, lanes and chats. */
  getAccountActivity?: (() => Promise<AttentionSnapshot | null>) | null;
  /** Optional: this machine's directory key, so its row reads "this machine". */
  getLocalMachineKey?: (() => string | null) | null;
  logger?: { warn?: (message: string, meta?: Record<string, unknown>) => void } | null;
  /**
   * Optional: coarse product-analytics hook, invoked once per send whose text
   * actually gained expansion blocks. Carries identity only — never text.
   */
  onMentionsExpanded?: ((event: { sessionId: string | null }) => void) | null;
  /**
   * Optional: look up a model for an `@model:` chip. Absent means model chips
   * expand as unavailable, which tells the agent to ask instead of guess.
   */
  describeModel?: ((modelId: string) => ModelMentionModelInfo | null) | null;
  /**
   * People per source, read on this brain through its own Linear and GitHub
   * connections. A source left out offers no person rows.
   */
  listPeople?: Partial<Record<ChatMentionPersonSource, ChatMentionPeopleReader>> | null;
  /**
   * The account's scouts (`shared/botRegistry.ts`), read from the account
   * settings store this brain keeps. Null when the account cannot be read.
   * Absent: no scout rows, and a scout chip expands as unresolved.
   */
  listBots?: (() => Promise<BotRegistryParse | null>) | null;
  /** MCP servers as configured on this brain. Never returns secret values. */
  listMcpServers?: (() => Array<{
    server: McpRegistryServer;
    state: McpRegistryState;
    needsSignIn?: boolean;
    toolNames?: string[];
    toolCount?: number | null;
    lastError?: string | null;
    lastErrorAt?: number | null;
  }>) | null;
};

/** Cap on model blocks per message, like `CHAT_MENTION_MAX_PER_MESSAGE`. */
const MODEL_MENTION_MAX_PER_MESSAGE = 6;

/** A chat is mentionable when it belongs to this project and is not archived. */
function isMentionableSession(session: AgentChatSessionSummary): boolean {
  if (session.archivedAt) return false;
  // Personal chats are machine-owned, outside the project registry.
  if (session.surface === "personal") return false;
  return true;
}

function sessionTitle(session: AgentChatSessionSummary): string {
  return chatMentionTitle({ id: session.sessionId, title: session.title, goal: session.goal, lastOutputPreview: session.lastOutputPreview });
}

function terminalTitle(terminal: ChatTerminalSession): string {
  return mentionFirstLine(terminal.title) ?? mentionFirstLine(terminal.goal) ?? `Terminal ${terminal.terminalId.slice(0, 8)}`;
}

/**
 * Private marker stamped on args whose text already carries expansion blocks.
 *
 * A symbol, not a field: symbols do not survive structured clone, so nothing
 * arriving over IPC or the sync wire can set it, and it adds nothing to the
 * chat wire contract iOS marshals. Sniffing the block header
 * instead would let a user who merely pastes that sentence silently lose their
 * own mention expansion.
 */
const CHAT_MENTIONS_EXPANDED = Symbol("ade.chatMentionsExpanded");

/** Stamp the marker on a copy of `args` (spreads carry it; literals do not). */
export function markChatMentionsExpanded<T extends object>(args: T): T {
  return Object.assign({}, args, { [CHAT_MENTIONS_EXPANDED]: true }) as T;
}

function hasChatMentionsExpandedMark(args: object): boolean {
  return (args as { [CHAT_MENTIONS_EXPANDED]?: boolean })[CHAT_MENTIONS_EXPANDED] === true;
}

/** One shared roster read. Per-source failures are captured, not thrown, so a
 * dead PTY surface cannot blank the chat and lane sections of the menu. */
type MentionRoster = {
  sessions: AgentChatSessionSummary[];
  sessionsError: unknown;
  lanes: LaneSummary[];
  lanesById: Map<string, LaneSummary>;
  lanesError: unknown;
  terminals: ChatTerminalSession[];
  terminalsError: unknown;
};

/** A terminal's lane as the UI names it ("Main checkout"); its stored name when the lane list has no row for it. */
function terminalLaneLabel(terminal: ChatTerminalSession, roster: MentionRoster): string {
  const lane = roster.lanesById.get(terminal.laneId);
  return lane ? laneDisplayName(lane) : terminal.laneName;
}

/** One directory read plus the Activity items that describe each machine's work. */
type MachineRoster = {
  state: AdeAccountMachinesResult["state"] | "unsupported";
  machines: AdeAccountMachine[];
  message: string | null;
  /** Null when Activity could not be read (unknown, not empty). */
  activity: AttentionSnapshot["items"] | null;
};

export function createChatMentionService(deps: ChatMentionServiceDeps) {
  // Single in-flight roster read shared by every caller inside the TTL: a burst
  // of keystrokes collapses to one session/lane/terminal read, and send-time
  // resolution reuses whatever the menu just loaded.
  let rosterCache: { at: number; promise: Promise<MentionRoster> } | null = null;

  // Settle one roster source: capture the failure (sync throw included), never
  // reject, so a dead source degrades its own section only.
  const settle = async <T,>(read: () => T | Promise<T>, fallback: T): Promise<{ value: T; error: unknown }> => {
    try {
      return { value: await read(), error: null };
    } catch (error: unknown) {
      return { value: fallback, error: error ?? new Error("unknown") };
    }
  };

  const readRoster = async (): Promise<MentionRoster> => {
    const [sessions, lanes, terminals] = await Promise.all([
      settle(() => deps.listChatSessions(), [] as AgentChatSessionSummary[]),
      settle(() => deps.listLanes(), [] as LaneSummary[]),
      settle(() => deps.listTerminals?.() ?? [], [] as ChatTerminalSession[]),
    ]);
    return {
      sessions: sessions.value,
      sessionsError: sessions.error,
      lanes: lanes.value,
      lanesById: new Map(lanes.value.map((lane) => [lane.id, lane])),
      lanesError: lanes.error,
      terminals: terminals.value,
      terminalsError: terminals.error,
    };
  };

  const loadRoster = (): Promise<MentionRoster> => {
    const now = Date.now();
    if (rosterCache && now - rosterCache.at < ROSTER_CACHE_TTL_MS) return rosterCache.promise;
    const promise = readRoster();
    rosterCache = { at: now, promise };
    // A rejected read must not be cached, or one transient failure blanks the
    // menu for a whole TTL.
    promise.catch(() => {
      if (rosterCache?.promise === promise) rosterCache = null;
    });
    return promise;
  };

  // ---- Account machines (network; separate cache so they never slow chats) ----

  let machineCache: { at: number; promise: Promise<MachineRoster> } | null = null;

  const withTimeout = <T,>(promise: Promise<T>, label: string): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`${label} timed out after ${MACHINE_READ_TIMEOUT_MS}ms`)),
        MACHINE_READ_TIMEOUT_MS,
      );
      promise.then(
        (value) => { clearTimeout(timer); resolve(value); },
        (error: unknown) => { clearTimeout(timer); reject(error); },
      );
    });

  const readMachineRoster = async (): Promise<MachineRoster> => {
    const list = deps.listAccountMachines;
    if (!list) return { state: "unsupported", machines: [], message: null, activity: null };
    const activityRead = deps.getAccountActivity
      ? withTimeout(deps.getAccountActivity(), "account activity read")
        .then((snapshot) => snapshot?.items ?? null)
        .catch((error: unknown) => {
          deps.logger?.warn?.("chat mention activity read failed", { error });
          return null;
        })
      : Promise.resolve(null);
    const [listed, activity] = await Promise.all([
      withTimeout(list(), "machine directory read").catch((error: unknown): AdeAccountMachinesResult => ({
        state: "unavailable",
        machines: [],
        message: error instanceof Error ? error.message : String(error),
      })),
      activityRead,
    ]);
    return { state: listed.state, machines: listed.machines ?? [], message: listed.message, activity };
  };

  /** `fresh` bypasses the menu cache (send time) and refreshes it for the menu. */
  const loadMachineRoster = (fresh = false): Promise<MachineRoster> => {
    const now = Date.now();
    if (!fresh && machineCache && now - machineCache.at < MACHINE_CACHE_TTL_MS) return machineCache.promise;
    const promise = readMachineRoster();
    machineCache = { at: now, promise };
    promise.then((roster) => {
      // Only a good read is worth reusing; a failure retries on the next keystroke burst.
      if (roster.state !== "ok" && machineCache?.promise === promise) machineCache = null;
    }, () => {
      if (machineCache?.promise === promise) machineCache = null;
    });
    return promise;
  };

  const localMachineKey = (): string | null => {
    try {
      return deps.getLocalMachineKey?.()?.trim() || null;
    } catch {
      return null;
    }
  };

  const buildChatCandidates = async (
    excludeSessionId?: string,
  ): Promise<ChatMentionSuggestion[]> => {
    const roster = await loadRoster();
    if (roster.sessionsError) throw roster.sessionsError;
    return roster.sessions
      .filter(isMentionableSession)
      .filter((session) => session.sessionId !== excludeSessionId)
      .map((session) => {
        const lane = roster.lanesById.get(session.laneId);
        const parts = [lane ? laneDisplayName(lane) : null, session.provider, session.status].filter(Boolean);
        return {
          kind: "chat" as const,
          id: session.sessionId,
          title: sessionTitle(session),
          subtitle: parts.join(" · "),
          lastActivityAt: mentionEpoch(session.lastActivityAt) ?? mentionEpoch(session.startedAt),
        };
      });
  };

  const buildLaneCandidates = async (): Promise<ChatMentionSuggestion[]> => {
    const roster = await loadRoster();
    if (roster.lanesError) throw roster.lanesError;
    return roster.lanes.filter((lane) => !lane.archivedAt).map(laneMentionSuggestion);
  };

  const buildTerminalCandidates = async (): Promise<ChatMentionSuggestion[]> => {
    const roster = await loadRoster();
    if (roster.terminalsError) throw roster.terminalsError;
    return roster.terminals.map((terminal) => ({
      kind: "terminal" as const,
      id: terminal.terminalId,
      title: terminalTitle(terminal),
      subtitle: [terminalLaneLabel(terminal, roster), terminal.active ? "running" : terminal.status]
        .filter(Boolean)
        .join(" · "),
      // Running terminals sort above ended ones of the same age.
      lastActivityAt:
        (mentionEpoch(terminal.endedAt) ?? mentionEpoch(terminal.startedAt) ?? 0)
        + (terminal.active ? 1 : 0),
    }));
  };

  const buildPrCandidates = async (): Promise<ChatMentionSuggestion[]> => {
    const listPrs = deps.listPrs;
    if (!listPrs) return [];
    // Local DB rows only: the menu never waits on GitHub.
    const prs = listPrs().filter(isMentionablePr);
    const roster = prs.length ? await loadRoster() : null;
    return prs.map((pr) => {
      const lane = roster?.lanesById.get(pr.laneId);
      return prMentionSuggestion(pr, lane ? laneDisplayName(lane) : null);
    });
  };

  const buildMachineCandidates = async (): Promise<ChatMentionSuggestion[]> => {
    if (!deps.listAccountMachines) return [];
    // The menu waits only briefly for a cold network read: the read keeps
    // going and fills the cache, so the machine rows join on the next
    // keystroke instead of holding the chat and lane rows back.
    let budgetTimer: ReturnType<typeof setTimeout> | null = null;
    const roster = await Promise.race([
      loadMachineRoster(),
      new Promise<null>((resolve) => {
        budgetTimer = setTimeout(() => resolve(null), MACHINE_MENU_WAIT_MS);
      }),
    ]).finally(() => {
      if (budgetTimer) clearTimeout(budgetTimer);
    });
    if (!roster || roster.state !== "ok") return [];
    const localKey = localMachineKey();
    const nowMs = Date.now();
    return roster.machines.map((machine) => accountMachineMentionSuggestion(machine, {
      activityItems: roster.activity,
      localMachineKey: localKey,
      nowMs,
    }));
  };

  const buildMcpCandidates = async (): Promise<ChatMentionSuggestion[]> =>
    (deps.listMcpServers?.() ?? []).map(({ server, state, needsSignIn, toolNames = [], toolCount, lastError = null, lastErrorAt = null }) => ({
      kind: "mcp" as const,
      id: server.name,
      title: server.name,
      subtitle: `${needsSignIn && state === "on" ? "needs sign-in" : state} · ${server.transport}`,
      mcp: {
        state: needsSignIn && state === "on" ? "needs-sign-in" : state,
        transport: server.transport,
        toolNames: toolNames.slice(0, 32),
        ...(toolCount != null ? { toolCount } : {}),
        lastError,
        ...(lastErrorAt != null ? { lastErrorAt } : {}),
      },
    }));

  // ---- People (network, per source; separate caches so one slow source never holds another) ----

  type PeopleRead = { ok: true; people: ChatMentionPerson[] } | { ok: false; reason: "disconnected" | "failed" };
  const peopleCache = new Map<ChatMentionPersonSource, { at: number; ttl: number; promise: Promise<PeopleRead> }>();

  const peopleSources = (): Array<[ChatMentionPersonSource, ChatMentionPeopleReader]> =>
    Object.entries(deps.listPeople ?? {}).filter(
      (entry): entry is [ChatMentionPersonSource, ChatMentionPeopleReader] => typeof entry[1] === "function",
    );

  const loadPeople = (source: ChatMentionPersonSource, read: ChatMentionPeopleReader): Promise<PeopleRead> => {
    const now = Date.now();
    const cached = peopleCache.get(source);
    if (cached && now - cached.at < cached.ttl) return cached.promise;
    const entry = { at: now, ttl: PEOPLE_CACHE_TTL_MS, promise: Promise.resolve<PeopleRead>({ ok: false, reason: "failed" }) };
    entry.promise = withTimeout(read(), `${source} people read`).then(
      (people): PeopleRead => {
        if (people) return { ok: true, people };
        entry.ttl = PEOPLE_RETRY_PAUSE_MS;
        return { ok: false, reason: "disconnected" };
      },
      (error: unknown): PeopleRead => {
        entry.ttl = PEOPLE_RETRY_PAUSE_MS;
        deps.logger?.warn?.("chat mention people read failed", { source, error });
        return { ok: false, reason: "failed" };
      },
    );
    peopleCache.set(source, entry);
    return entry.promise;
  };

  const personSuggestion = (person: ChatMentionPerson): ChatMentionSuggestion | null => {
    const id = personMentionId(person.source, person.key);
    const title = mentionFirstLine(person.name) ?? mentionFirstLine(person.handle);
    if (!id || !title) return null;
    const handle = mentionFirstLine(person.handle);
    return {
      kind: "person",
      id,
      title,
      // The source is always in the subtitle, so `@linear` or `@github` finds
      // that source's people and every row says where it comes from.
      subtitle: [handle && handle !== title ? handle : null, personMentionSourceLabel(person.source), person.repo]
        .filter(Boolean)
        .join(" · "),
      person: { source: person.source, handle },
    };
  };

  const buildPersonCandidates = async (args: ChatMentionSuggestArgs, full = false): Promise<ChatMentionSuggestion[]> => {
    const sources = peopleSources();
    if (!sources.length) return [];
    // Only a bare `@` gives a cold source a short wait, like machines: an
    // empty query is a browse the composer never dismisses, and the rows join
    // on the next keystroke. Anything typed (`@people`, a name) or an exact
    // lookup waits for the read itself (bounded by its timeout): an answer
    // without people there would read as "no matches", and the composer closes
    // the menu on that and keeps it closed while the user keeps typing.
    const fullRead = full || Boolean(args.ids?.length) || (args.query ?? "").trim().length > 0;
    const reads = await Promise.all(sources.map(async ([source, read]) => {
      if (fullRead) return await loadPeople(source, read);
      let budgetTimer: ReturnType<typeof setTimeout> | null = null;
      return await Promise.race([
        loadPeople(source, read),
        new Promise<null>((resolve) => {
          budgetTimer = setTimeout(() => resolve(null), MACHINE_MENU_WAIT_MS);
        }),
      ]).finally(() => {
        if (budgetTimer) clearTimeout(budgetTimer);
      });
    }));
    return reads.flatMap((read) => (read?.ok ? read.people : []))
      .map(personSuggestion)
      .filter((row): row is ChatMentionSuggestion => row != null);
  };

  // ---- Scouts (the account's registry; its own cache, like machines) ----

  type BotRoster = { state: "ok"; bots: BotSummary[]; deleted: Set<string> } | { state: "unavailable" | "unsupported" };
  let botCache: { at: number; promise: Promise<BotRoster> } | null = null;

  const readBotRoster = async (): Promise<BotRoster> => {
    const list = deps.listBots;
    if (!list) return { state: "unsupported" };
    try {
      const parsed = await withTimeout(list(), "scout registry read");
      if (!parsed) return { state: "unavailable" };
      return { state: "ok", bots: parsed.bots, deleted: new Set(parsed.deleted.map((entry) => entry.id)) };
    } catch (error) {
      deps.logger?.warn?.("chat mention scout read failed", { error });
      return { state: "unavailable" };
    }
  };

  /** `fresh` bypasses the menu cache (send time). Only a good read is reused. */
  const loadBotRoster = (fresh = false): Promise<BotRoster> => {
    const now = Date.now();
    if (!fresh && botCache && now - botCache.at < MACHINE_CACHE_TTL_MS) return botCache.promise;
    const promise = readBotRoster();
    botCache = { at: now, promise };
    promise.then((roster) => {
      if (roster.state !== "ok" && botCache?.promise === promise) botCache = null;
    }, () => {
      if (botCache?.promise === promise) botCache = null;
    });
    return promise;
  };

  /** Where a scout lives, as lists say it: DAEX Cloud never reads as asleep or offline. */
  const botHomeLabel = (bot: BotSummary): string | null => {
    if (!bot.home) return null;
    if (bot.home.kind === "cloud") return BRAND.CLOUD_NAME;
    return bot.home.name?.trim() || null;
  };

  const botStateLabel = (bot: BotSummary): string => {
    if (bot.status?.needsYou) return "needs you";
    if (bot.status?.working) return "working";
    return "idle";
  };

  const buildBotCandidates = async (): Promise<ChatMentionSuggestion[]> => {
    if (!deps.listBots) return [];
    // Like machines: a cold read gets a short wait, then joins on the next keystroke.
    let budgetTimer: ReturnType<typeof setTimeout> | null = null;
    const roster = await Promise.race([
      loadBotRoster(),
      new Promise<null>((resolve) => {
        budgetTimer = setTimeout(() => resolve(null), MACHINE_MENU_WAIT_MS);
      }),
    ]).finally(() => {
      if (budgetTimer) clearTimeout(budgetTimer);
    });
    if (!roster || roster.state !== "ok") return [];
    return roster.bots.map((bot) => ({
      kind: "bot" as const,
      id: bot.id,
      title: mentionFirstLine(bot.name) ?? bot.id,
      subtitle: [bot.project?.name ?? null, botHomeLabel(bot), botStateLabel(bot)].filter(Boolean).join(" · "),
      lastActivityAt: mentionEpoch(bot.status?.lastReplyAt ?? null) ?? mentionEpoch(bot.createdAt),
      bot: { look: { animal: bot.look.animal, color: bot.look.color }, homeKind: bot.home?.kind ?? null },
    }));
  };

  const candidateBuildersByKind: Record<
    ChatMentionKind,
    (args: ChatMentionSuggestArgs) => Promise<ChatMentionSuggestion[]>
  > = {
    chat: (args) => buildChatCandidates(args.excludeSessionId),
    lane: () => buildLaneCandidates(),
    terminal: () => buildTerminalCandidates(),
    pr: () => buildPrCandidates(),
    machine: () => buildMachineCandidates(),
    mcp: () => buildMcpCandidates(),
    person: (args) => buildPersonCandidates(args),
    bot: () => buildBotCandidates(),
  };

  /**
   * Menu-time suggestions.
   *
   * - A leading kind word (`pr`, `mac`, `chat`, `lane`, `term`) narrows the
   *   result to that kind and searches the rest of the query.
   * - An empty query is a browse: each kind's most recent rows, capped per
   *   kind, so a client can show them in sections without one busy kind
   *   crowding the others out.
   * - Otherwise every kind is collected and ranked as one list by match
   *   quality (not by kind). Each source is still capped before the mix so a
   *   huge chat roster cannot starve the other kinds of candidates.
   *
   * Kinds are read in parallel and each failure is contained, so a slow
   * machine directory can never blank (or hold up) the chat and lane rows for
   * longer than its own timeout.
   */
  const listChatMentionSuggestions = async (
    args: ChatMentionSuggestArgs = {},
  ): Promise<ChatMentionSuggestResult> => {
    const rawQuery = typeof args.query === "string" ? args.query : "";
    const filter = parseChatMentionKindFilter(rawQuery);
    const kinds = filter.kind ? [filter.kind] : CHAT_MENTION_KINDS;
    const perKind = await Promise.all(kinds.map(async (kind) => {
      try {
        return await candidateBuildersByKind[kind](args);
      } catch (error) {
        // One failing roster must not blank the whole menu.
        deps.logger?.warn?.("chat mention suggestions failed for kind", { kind, error });
        return [] as ChatMentionSuggestion[];
      }
    }));
    if (args.ids?.length) {
      const wanted = new Set(args.ids);
      return { suggestions: perKind.flat().filter((row) => wanted.has(row.id)) };
    }
    return { suggestions: rankChatMentionMenu(perKind, rawQuery) };
  };

  /**
   * Every candidate of each kind but machines and scouts, unranked: the rows an ADE Cloud
   * computer saves before it rests (`cloudMentionSnapshot.ts`), so its chats'
   * menus read the same while it sleeps. People get a full read (the rest save
   * can wait). A kind whose read throws (the chat, lane or terminal roster) is
   * left out and the answer is `complete: false`, so the rest save keeps the
   * menu it saved before. A people source that answers "failed" is left out
   * as the live menu leaves it out: a broken sign-in fails every read, and
   * would otherwise hold the whole saved menu back.
   */
  const listMentionSnapshotRows = async (): Promise<{ rows: ChatMentionSuggestion[]; complete: boolean }> => {
    // Machines and scouts are the account's, readable with no computer awake: not saved.
    const kinds = CHAT_MENTION_KINDS.filter((kind) => kind !== "machine" && kind !== "bot");
    let complete = true;
    const perKind = await Promise.all(kinds.map(async (kind) => {
      try {
        return kind === "person" ? await buildPersonCandidates({}, true) : await candidateBuildersByKind[kind]({});
      } catch (error) {
        complete = false;
        deps.logger?.warn?.("chat mention snapshot rows failed for kind", { kind, error });
        return [] as ChatMentionSuggestion[];
      }
    }));
    return { rows: perKind.flat(), complete };
  };

  // -------------------------------------------------------------------------
  // Send-time detail resolution
  // -------------------------------------------------------------------------

  const chatPreview = async (sessionId: string): Promise<string | null> => {
    try {
      const transcript = await deps.readChatTranscript({
        sessionId,
        limit: CHAT_PREVIEW_ENTRY_LIMIT,
        maxChars: CHAT_PREVIEW_MAX_CHARS,
      });
      const entries = transcript.entries ?? [];
      // Keep transcript order: the preview is labeled "most recent exchange",
      // so a trailing unanswered user message must render AFTER the earlier
      // assistant reply (or alone) — never as if it had been answered.
      const lastUser = [...entries].reverse().find((entry) => entry.role === "user");
      const lastAssistant = [...entries].reverse().find((entry) => entry.role === "assistant");
      const picked = [lastUser, lastAssistant]
        .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
        .sort((a, b) => entries.indexOf(a) - entries.indexOf(b));
      const lines = picked.map(
        (entry) => `${entry.role}: ${(entry.displayText || entry.text || "").trim()}`,
      );
      // Truncation is renderChatMentionBlock's job (it is the single owner of
      // the cap and of CRLF normalization); this path only bounds the read.
      const joined = lines.join("\n").trim();
      return joined.length ? joined : null;
    } catch (error) {
      deps.logger?.warn?.("chat mention preview failed", { sessionId, error });
      return null;
    }
  };

  const terminalPreview = async (terminalId: string): Promise<string | null> => {
    const preview = deps.previewTerminal;
    if (!preview) return null;
    try {
      const result = await preview({ terminalId, maxBytes: TERMINAL_PREVIEW_MAX_BYTES });
      if (!result) return null;
      const rows = result.snapshot?.visibleRows
        ?.map((row) => (typeof row?.text === "string" ? row.text : ""))
        ?.filter((text) => text.trim().length > 0);
      const body = rows?.length
        ? rows.slice(-TERMINAL_PREVIEW_LINES).join("\n")
        : (result.transcript ?? "")
            .split("\n")
            .filter((line) => line.trim().length > 0)
            .slice(-TERMINAL_PREVIEW_LINES)
            .join("\n");
      const trimmed = body.trim();
      return trimmed.length ? trimmed : null;
    } catch (error) {
      deps.logger?.warn?.("terminal mention preview failed", { terminalId, error });
      return null;
    }
  };

  const resolveChatDetail = async (
    sessionId: string,
    roster: MentionRoster,
  ): Promise<ChatMentionDetail | null> => {
    const session = roster.sessions.find((entry) => entry.sessionId === sessionId);
    if (!session || !isMentionableSession(session)) return null;
    const lane = roster.lanesById.get(session.laneId);
    return {
      kind: "chat",
      id: session.sessionId,
      title: sessionTitle(session),
      attributes: [
        ["lane", lane?.name ?? session.laneId],
        ["provider", session.provider],
        ["model", session.model],
        ["state", session.status],
        ["lastActivity", session.lastActivityAt],
      ].filter((pair): pair is [string, string] => typeof pair[1] === "string"),
      hint:
        "Pointer to another DAEX chat on this machine. Read its transcript with the daex CLI "
        + "(silent and bounded): "
        + `\`daex chat read ${session.sessionId} --limit 20 --max-chars 8000 --text\`. `
        + `Page older content with \`daex chat read ${session.sessionId} --page --cursor <n>\`. `
        + `Search inside it with \`daex search "session:${session.sessionId} <terms>" --text\`. `
        + "Do not assume anything beyond the preview below.",
      previewLabel: "Preview (most recent exchange, truncated):",
      preview: await chatPreview(session.sessionId),
    };
  };

  const resolveLaneDetail = async (
    laneId: string,
    roster: MentionRoster,
  ): Promise<ChatMentionDetail | null> => {
    const lane = roster.lanesById.get(laneId);
    if (!lane) return null;
    const prs = deps.listPrs?.() ?? [];
    const pr = prs.find((entry) => entry.laneId === lane.id);
    return {
      kind: "lane",
      id: lane.id,
      title: lane.name,
      attributes: [
        ["branch", lane.branchRef],
        ["base", lane.baseRef],
        // No `state` attribute: lanes are listed without a status probe here,
        // and laneService fills an indistinguishable default when unprobed —
        // emitting "clean" would assert something never measured.
        // Raw path on purpose: it must stay copy-pasteable on Windows and
        // macOS alike. Display shortening happens in the renderer, not here.
        ["worktree", lane.worktreePath],
        // Omitted rather than asserted when the roster was listed without
        // status: "true" would be a claim we never checked.
        ...(typeof lane.worktreeAvailable === "boolean"
          ? ([["worktreeAvailable", lane.worktreeAvailable ? "true" : "false"]] as Array<[string, string]>)
          : []),
        ...(pr?.githubPrNumber != null
          ? ([
              ["pr", `#${pr.githubPrNumber}`],
              ["prState", pr.state ?? ""],
              ["prChecks", pr.checksStatus ?? ""],
            ] as Array<[string, string]>)
          : []),
        ...(lane.linearIssue?.identifier
          ? ([["linearIssue", lane.linearIssue.identifier]] as Array<[string, string]>)
          : []),
      ].filter((pair): pair is [string, string] => typeof pair[1] === "string" && pair[1].length > 0),
      hint:
        "Pointer to a DAEX lane (git worktree + branch) in this project. Inspect it with "
        + `\`daex lanes show ${lane.id} --text\`, list its chats with `
        + `\`daex chat list --lane ${lane.id} --text\`, and search its history with `
        // Id + `--lane` flag rather than the in-query `lane:<name>` filter: lane
        // names may contain spaces or quotes, and the flag form stays
        // copy-pasteable in sh, PowerShell, and cmd without any escaping.
        + `\`daex search "<terms>" --lane ${lane.id} --text\`. `
        + "Read files under the worktree path above rather than guessing.",
      preview: pr?.title ? `PR: ${pr.title}` : null,
      previewLabel: pr?.title ? "Linked pull request:" : null,
    };
  };

  const resolveTerminalDetail = async (
    terminalId: string,
    roster: MentionRoster,
  ): Promise<ChatMentionDetail | null> => {
    const terminal = roster.terminals.find((entry) => entry.terminalId === terminalId);
    if (!terminal) return null;
    return {
      kind: "terminal",
      id: terminal.terminalId,
      title: terminalTitle(terminal),
      attributes: [
        ["lane", terminal.laneName],
        ["tool", terminal.toolType ?? ""],
        ["state", terminal.active ? "running" : terminal.status],
        ["startedAt", terminal.startedAt],
      ].filter((pair): pair is [string, string] => typeof pair[1] === "string" && pair[1].length > 0),
      hint:
        "Pointer to a terminal session in this project. Read its scrollback with "
        + `\`daex terminal read --terminal ${terminal.terminalId} --text\`. `
        + `Search it with \`daex search "kind:terminal <terms>" --text\`.`,
      previewLabel: `Preview (last ${TERMINAL_PREVIEW_LINES} lines of scrollback, truncated):`,
      preview: await terminalPreview(terminal.terminalId),
    };
  };

  /**
   * Status only, from the local PR row: no GitHub call happens at send time.
   * The hint names the `ade prs` reads for anything deeper.
   */
  const resolvePrDetail = async (
    prId: string,
    roster: MentionRoster,
  ): Promise<ChatMentionDetail | null> => {
    const pr = deps.listPrs?.().find((entry) => entry.id === prId);
    if (!pr) return null;
    const lane = roster.lanesById.get(pr.laneId);
    const checks = pr.checksReason?.trim()
      ? `${pr.checksStatus} (${pr.checksReason.trim()})`
      : pr.checksStatus;
    return {
      kind: "pr",
      id: pr.id,
      title: mentionFirstLine(pr.title) ?? `Pull request #${pr.githubPrNumber}`,
      attributes: [
        ["number", `#${pr.githubPrNumber}`],
        ["repo", pr.repoOwner && pr.repoName ? `${pr.repoOwner}/${pr.repoName}` : ""],
        ["state", pr.state],
        ["review", pr.reviewStatus],
        ["checks", checks],
        ["lines", `+${pr.additions}/-${pr.deletions}`],
        ...(typeof pr.mergeConflicts === "boolean"
          ? ([["conflicts", pr.mergeConflicts ? "true" : "false"]] as Array<[string, string]>)
          : []),
        ...(typeof pr.behindBaseBy === "number"
          ? ([["behindBase", String(pr.behindBaseBy)]] as Array<[string, string]>)
          : []),
        ["head", pr.headBranch],
        ["base", pr.baseBranch],
        ["lane", lane?.name ?? ""],
        ["url", pr.githubUrl],
        ["lastSynced", pr.lastSyncedAt ?? ""],
      ].filter((pair): pair is [string, string] => typeof pair[1] === "string" && pair[1].length > 0),
      hint:
        "Pointer to a pull request tracked by DAEX. The status above is DAEX's last sync, not a live read. "
        + `Read more with \`daex prs show ${pr.id} --text\`, `
        + `\`daex prs checks ${pr.id} --text\` (CI rollup and per-check rows), and `
        + `\`daex prs comments ${pr.id} --text\` (unresolved review work).`,
    };
  };

  const machineUnresolvedReason = (roster: MachineRoster): string | null => {
    switch (roster.state) {
      case "ok":
        return null;
      case "signed_out":
        return "The DAEX account is signed out on this machine, so account machines cannot be read.";
      case "auth_expired":
        return "The DAEX account session on this machine expired, so account machines cannot be read.";
      case "not_configured":
        return "The DAEX account machine directory is not configured on this machine.";
      case "unsupported":
        return "This DAEX runtime cannot read account machines.";
      default:
        return "The DAEX account machine directory could not be reached.";
    }
  };

  const resolveMachineDetail = async (
    id: string,
    machines: MachineRoster,
    unresolvedReasons: Map<string, string>,
  ): Promise<ChatMentionDetail | null> => {
    const reason = machineUnresolvedReason(machines);
    if (reason) {
      unresolvedReasons.set(`machine:${id}`, reason);
      return null;
    }
    const machine = findMachineByMentionId(machines.machines, id);
    if (!machine) return null;
    const snapshot = buildAccountMachineSnapshot({
      machine,
      activityItems: machines.activity,
      localMachineKey: localMachineKey(),
    });
    return {
      kind: "machine",
      id: machineMentionId(machine),
      title: snapshot.name,
      attributes: [
        ["machineKey", snapshot.machineKey],
        ["platform", snapshot.platform ?? ""],
        ["status", describeAccountMachinePresence(snapshot)],
        ["thisMachine", snapshot.isThisMachine ? "true" : ""],
        ["snapshotAt", new Date().toISOString()],
      ].filter((pair): pair is [string, string] => typeof pair[1] === "string" && pair[1].length > 0),
      hint:
        "The user referenced this machine connected through DAEX. "
        + `Read its status, projects, lanes and recent chats with \`daex machines show ${snapshot.machineKey} --text\`. `
        + "Change nothing there unless the user asks. When the user asks for work there: "
        + `to run a command (tests, a build, a CLI signed in there), run \`daex shell start --machine ${snapshot.machineKey} --wait -- <command>\` from this chat; `
        + "it runs in your code there, so push your commit first (uncommitted changes go along). "
        + `For a whole task, start a chat there (\`daex chat create --machine ${snapshot.machineKey} --provider <p> --model <id>\`); `
        + `to move this chat, \`daex chat handoff <this chat> --to ${snapshot.machineKey}\`. `
        + "Projects, lanes and chats below come from DAEX Activity (recent work only, not a full listing).",
      previewLabel: "Snapshot at send time:",
      preview: formatAccountMachineSnapshotText(snapshot, Date.now(), { compact: true }),
    };
  };

  const resolveMcpDetail = async (name: string): Promise<ChatMentionDetail | null> => {
    const record = deps.listMcpServers?.().find(({ server }) => server.name === name);
    if (!record) return null;
    const tools = record.toolNames?.slice(0, 32) ?? [];
    const toolCount = record.toolCount ?? (record.toolNames ? record.toolNames.length : null);
    return {
      kind: "mcp",
      id: record.server.name,
      title: record.server.name,
      attributes: [
        ["state", record.needsSignIn && record.state === "on" ? "needs sign-in" : record.state],
        ["transport", record.server.transport],
        ["toolCount", toolCount != null ? String(toolCount) : "not reported"],
        ["lastError", record.lastError ?? "not reported"],
      ],
      hint: "Pointer to an MCP server configured in DAEX on this machine. This snapshot does not attach tools or authorize a tool call. Check the named server and available tools before using it.",
      previewLabel: toolCount != null ? "Available tool names:" : "Available tool names (not reported):",
      preview: tools.length ? tools.join("\n") : null,
    };
  };

  /**
   * A person, from their source's cached roster: people change rarely, so a
   * send reuses the menu's read. Context only: the hint tells the agent that
   * a mention by itself asks it to do nothing.
   */
  const resolvePersonDetail = async (
    id: string,
    unresolvedReasons: Map<string, string>,
  ): Promise<ChatMentionDetail | null> => {
    const parsed = parsePersonMentionId(id);
    const read = parsed ? deps.listPeople?.[parsed.source] : null;
    if (!parsed || !read) return null;
    const roster = await loadPeople(parsed.source, read);
    const label = personMentionSourceLabel(parsed.source);
    if (!roster.ok) {
      unresolvedReasons.set(
        `person:${id}`,
        roster.reason === "disconnected"
          ? `${label} is not connected on this machine, so this person cannot be looked up.`
          : `${label} could not be reached, so this person cannot be looked up.`,
      );
      return null;
    }
    const person = roster.people.find((entry) => entry.key === parsed.key);
    if (!person) return null;
    const title = mentionFirstLine(person.name) ?? person.key;
    const context = "This names a person for context only. It is not a request: "
      + "do not assign, comment, review-request or notify anyone unless the user asks.";
    if (person.source === "linear") {
      return {
        kind: "person",
        id,
        title,
        attributes: [
          ["source", "linear"],
          ["displayName", person.handle ?? ""],
          ["linearUserId", person.key],
        ].filter((pair): pair is [string, string] => pair[1].length > 0),
        hint: `A member of the user's Linear workspace. ${context} `
          + `To assign a Linear issue to them when asked: \`daex linear assign <issue> ${person.key}\`.`,
      };
    }
    return {
      kind: "person",
      id,
      title,
      attributes: [
        ["source", "github"],
        ["login", person.key],
        ["repo", person.repo ?? ""],
      ].filter((pair): pair is [string, string] => pair[1].length > 0),
      hint: `A GitHub user who can be assigned in ${person.repo ?? "this project's repository"}. ${context} `
        + `Writing @${person.key} in a GitHub issue, pull request or comment notifies them, so write it only when the user wants them notified.`,
    };
  };

  /**
   * A scout: who it is and how to ask it. The agent asks with the CLI, and
   * the answer comes back into this chat as a message from the scout, so the
   * agent never waits on a terminal for it. Context, not a request: the
   * mention alone asks the scout nothing.
   */
  const resolveBotDetail = async (
    id: string,
    roster: BotRoster,
    unresolvedReasons: Map<string, string>,
  ): Promise<ChatMentionDetail | null> => {
    const noun = BRAND.BOT_NOUN;
    if (roster.state !== "ok") {
      unresolvedReasons.set(
        `bot:${id}`,
        roster.state === "unsupported"
          ? `This ${BRAND.NAME} runtime cannot read the account's ${BRAND.BOTS_NOUN}.`
          : `The ${BRAND.NAME} account's ${BRAND.BOTS_NOUN} could not be read on this machine.`,
      );
      return null;
    }
    if (roster.deleted.has(id)) {
      unresolvedReasons.set(`bot:${id}`, `That ${noun} was deleted.`);
      return null;
    }
    const bot = roster.bots.find((entry) => entry.id === id);
    if (!bot) return null;
    const title = mentionFirstLine(bot.name) ?? bot.id;
    const cli = BRAND.CLI;
    return {
      kind: "bot",
      id: bot.id,
      title,
      attributes: [
        ["botId", bot.id],
        ["project", bot.project?.name ?? ""],
        ["home", botHomeLabel(bot) ?? ""],
        ["state", botStateLabel(bot)],
      ].filter((pair): pair is [string, string] => pair[1].length > 0),
      hint:
        `A ${BRAND.NAME} ${noun} on the person's account: an agent with its own never-ending chat, memory and tools. `
        + "Mentioning it asks it nothing. When the person wants its help, ask it with "
        + `\`${cli} ${BRAND.BOTS_NOUN} ask ${bot.id} --text "<the question, complete on its own>"\` `
        + `(\`${cli} bots ask\` is the same command). `
        + `Its answer arrives in this chat later as a message from ${title}; do not wait or poll for it. `
        + `From a terminal with no chat, add \`--wait\` to print the answer there.`,
    };
  };

  const detailResolversByKind: Record<
    Exclude<ChatMentionKind, "machine" | "mcp" | "person" | "bot">,
    (id: string, roster: MentionRoster) => Promise<ChatMentionDetail | null>
  > = {
    chat: resolveChatDetail,
    lane: resolveLaneDetail,
    terminal: resolveTerminalDetail,
    pr: resolvePrDetail,
  };

  /**
   * Resolve every mention target for one outgoing message. Roster reads are
   * shared across all targets; only previews are per-target. The machine
   * directory is read once, fresh, and only when the message mentions one.
   */
  const resolveDetailsWithReasons = async (
    targets: Array<{ kind: ChatMentionKind; id: string }>,
  ): Promise<{
    details: Map<string, ChatMentionDetail | null>;
    /** Why a target did not resolve, when that says more than "not found". */
    reasons: Map<string, string>;
  }> => {
    const out = new Map<string, ChatMentionDetail | null>();
    const reasons = new Map<string, string>();
    if (!targets.length) return { details: out, reasons };
    const roster = await loadRoster().catch((): MentionRoster => ({
      sessions: [],
      sessionsError: null,
      lanes: [],
      lanesById: new Map(),
      lanesError: null,
      terminals: [],
      terminalsError: null,
    }));
    let machines: Promise<MachineRoster> | null = null;
    // Read once, fresh, and only when the message names a scout.
    let bots: Promise<BotRoster> | null = null;
    for (const target of targets) {
      const key = `${target.kind}:${target.id}`;
      try {
        if (target.kind === "machine") {
          machines ??= loadMachineRoster(true).catch((): MachineRoster => ({
            state: "unavailable",
            machines: [],
            message: null,
            activity: null,
          }));
          out.set(key, await resolveMachineDetail(target.id, await machines, reasons));
        } else if (target.kind === "mcp") {
          out.set(key, await resolveMcpDetail(target.id));
        } else if (target.kind === "person") {
          out.set(key, await resolvePersonDetail(target.id, reasons));
        } else if (target.kind === "bot") {
          bots ??= loadBotRoster(true);
          out.set(key, await resolveBotDetail(target.id, await bots, reasons));
        } else {
          out.set(key, await detailResolversByKind[target.kind](target.id, roster));
        }
      } catch (error) {
        deps.logger?.warn?.("chat mention resolution failed", { target, error });
        out.set(key, null);
      }
    }
    return { details: out, reasons };
  };

  const resolveChatMentionDetails = async (
    targets: Array<{ kind: ChatMentionKind; id: string }>,
  ): Promise<Map<string, ChatMentionDetail | null>> =>
    (await resolveDetailsWithReasons(targets)).details;

  /**
   * Expand `@chat:` / `@lane:` / `@term:` / `@pr:` / `@mac:` chips into
   * `<ade-mention>` pointer blocks. Only ever touches the prompt text — the
   * transcript keeps the raw chips the user typed.
   */
  const expandChatMentionsForSend = async (text: string): Promise<string> => {
    const userText = maskBrowserTabMentions(text);
    const targets = collectChatMentionTargets(userText);
    const modelBlocks = renderModelMentionBlocks(userText);
    if (!targets.length && !modelBlocks.length) return text;
    const { details, reasons } = await resolveDetailsWithReasons(targets);
    const blocks = targets.map((target) => {
      const key = `${target.kind}:${target.id}`;
      const detail = details.get(key);
      return detail
        ? renderChatMentionBlock(detail)
        : renderUnresolvedChatMentionBlock(target.kind, target.id, reasons.get(key));
    });
    return appendChatMentionBlocks(text, [...blocks, ...modelBlocks]);
  };

  /** One block per distinct model chip. Needs no roster, only the model catalog. */
  const renderModelMentionBlocks = (text: string): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const mention of parseModelMentions(text)) {
      if (seen.has(mention.token)) continue;
      seen.add(mention.token);
      let info: ModelMentionModelInfo | null = null;
      try {
        info = deps.describeModel?.(mention.modelId) ?? null;
      } catch (error) {
        deps.logger?.warn?.("model mention lookup failed", { modelId: mention.modelId, error });
      }
      out.push(renderChatMentionBlock(buildModelMentionDetail(mention, info)));
      if (out.length >= MODEL_MENTION_MAX_PER_MESSAGE) break;
    }
    return out;
  };

  /**
   * Rewrite send/steer args so the provider receives the expanded prompt while
   * the transcript keeps the user's literal chips. `displayText` is pinned to
   * the original text when the caller did not supply one of its own.
   *
   * Idempotent: the send path can reroute into the steer path, and both expand,
   * so the result carries a private marker (see `markChatMentionsExpanded`).
   */
  const applyChatMentionExpansion = async <
    T extends { text: string; displayText?: string },
  >(args: T): Promise<T> => {
    const original = args.text;
    if (typeof original !== "string" || !original.length) return args;
    if (hasChatMentionsExpandedMark(args)) return args;
    let expanded: string;
    try {
      expanded = await expandChatMentionsForSend(original);
    } catch (error) {
      // A failed expansion must never block the send; the raw chip text still
      // names the entity and the agent can look it up itself.
      deps.logger?.warn?.("chat mention expansion failed", { error });
      return args;
    }
    if (expanded === original) return args;
    // Coarse adoption fact, fired only when blocks were actually appended (not
    // on no-mention sends or the idempotent second pass). Failures never block
    // the send.
    try {
      deps.onMentionsExpanded?.({
        sessionId: (args as { sessionId?: string }).sessionId ?? null,
      });
    } catch {
      // Analytics is best-effort by contract.
    }
    return markChatMentionsExpanded({
      ...args,
      text: expanded,
      displayText: args.displayText ?? original,
    });
  };

  return {
    listChatMentionSuggestions,
    listMentionSnapshotRows,
    resolveChatMentionDetails,
    expandChatMentionsForSend,
    applyChatMentionExpansion,
  };
}

export type ChatMentionService = ReturnType<typeof createChatMentionService>;
