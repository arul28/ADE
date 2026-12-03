/**
 * DAEX Scouts: the way back for an ask.
 *
 * A chat, a scout or a terminal CLI asks a scout something (`BotAskArgs`).
 * The scout's home takes it as a queued turn; when that turn settles, its
 * answer has to land in the asking chat, even when either machine restarted
 * in between or the two are different machines.
 *
 * There is one delivery path for that already: the brain's durable
 * cross-scope outbox that child reports use (`crossScopeChats` in the CLI,
 * `externalChats.ts` here), with `machines.deliverWake` and its token rule
 * for another machine. The answer travels as one child completion of a
 * per-ask child id (`botAskChildSessionId`), so:
 *
 * - the asking machine accepts it only when its brain recorded that ask
 *   (`crossScopeChats.recordRemoteChild` with the same child id, parent and
 *   token) before sending it, exactly as for a child it started there;
 * - each ask has its own token and dedupe key, so two chats asking the same
 *   scout at once never take each other's answer;
 * - the parent transcript dedupes a repeat by `childTurnId` (the request id).
 *
 * This module keeps what the outbox cannot know yet: which asks a scout
 * session owes an answer to, between the ask and the end of its turn. That
 * list is on disk (`bot-asks.json`), so a restart in between loses nothing.
 *
 * The outcome rides the completion: `answered` is status `completed` with
 * the answer as the summary, `no_reply` is `completed` with an empty
 * summary, `failed` is status `failed`.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  BOT_ASK_MAX_HOPS,
  BOT_ASK_MAX_TEXT_CHARS,
  BOT_ASKS_PER_BOT_PER_DAY,
  isBotId,
  type BotAskArgs,
  type BotAskResult,
  type BotId,
} from "../../../shared/types/bots";
import { foreignCallerSessionId } from "../../../shared/runtimeClientNames";
import { cutTextAtCodePoint } from "../../../shared/codePointText";
import { writeFileAtomic } from "../state/durableFile";
import {
  externalChatContext,
  rememberChildWakeToken,
  rememberExternalChat,
  type ExternalParentRouter,
  type ExternalParentWake,
  type ExternalWakeDeliveryResult,
} from "./externalChats";

type Logger = {
  info?: (event: string, meta?: Record<string, unknown>) => void;
  warn: (event: string, meta?: Record<string, unknown>) => void;
};

/** How the scout's turn for an ask ended. */
export type BotAskOutcome = "answered" | "no_reply" | "failed";

export type BotAskRelayDeps = {
  /** Where pending asks are kept across a restart (one JSON file in it). */
  outboxDir: string;
  /** This machine's account machine key; null before it signed in. */
  thisMachineKey: () => string | null;
  /** The brain's durable cross-scope outbox (`getExternalParentRouter`). Null: no router (desktop-only, tests). */
  router: () => ExternalParentRouter | null;
  /** Is the asking chat in this chat service? Then the reply is queued locally. */
  hasLocalChat: (sessionId: string) => boolean;
  /** With no router: deliver straight into a chat of this service (`deliverExternalChildCompletion`). */
  deliverWake: (wake: Omit<ExternalParentWake, "childProjectRoot">) => Promise<ExternalWakeDeliveryResult>;
  /** The scout's name, for the reply's title. */
  botName: (botId: BotId) => string;
  /** The project root of the service the scout's chat runs in (or the bots scope's root). */
  projectRoot: string;
  logger: Logger;
  now?: () => number;
};

export type BotAskRelay = {
  /**
   * May this ask be taken? Null: yes (and it is counted against the scout's
   * day). A refusal is the `BotAskResult` to answer with. The same request id
   * again is admitted without counting twice.
   */
  admit(ask: BotAskArgs): Extract<BotAskResult, { accepted: false }> | null;
  /**
   * The scout's chat is taking an ask as a queued turn: remember who waits
   * for its answer. False when that could not be saved; nothing is kept then,
   * and the ask must be refused so the asker can send it again.
   */
  noteAsk(sessionId: string, ask: BotAskArgs): boolean;
  /** Takes back an ask `noteAsk` kept, when the chat could not keep its turn after all. */
  forgetAsk(sessionId: string, requestId: string): void;
  /**
   * The scout's turn settled. `requestId` names the ask the turn answered
   * (its `sentBy.requestId`); without it, the oldest pending ask of the session.
   */
  onTurnSettled(sessionId: string, finalText: string | null, outcome: BotAskOutcome, requestId?: string | null): void;
  /** Pending asks of one scout session (for diagnostics and the status line). */
  pendingFor(sessionId: string): BotAskArgs[];
  dispose(): void;
};

/* ── The per-ask child id ── */

const CHILD_PREFIX = "botask.";
const REQUEST_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;

function requestSegment(requestId: string): string {
  const trimmed = requestId.trim();
  return REQUEST_SEGMENT.test(trimmed) ? trimmed : `h${createHash("sha256").update(trimmed).digest("hex").slice(0, 40)}`;
}

/**
 * The child id one ask's answer travels under: `botask.<botId>.<request>`.
 * Both brains compute it from the ask, so the asking brain can record it
 * (`recordRemoteChild`) before the scout's home ever answers.
 */
export function botAskChildSessionId(botId: BotId, requestId: string): string {
  return `${CHILD_PREFIX}${botId}.${requestSegment(requestId)}`;
}

export function parseBotAskChildSessionId(childSessionId: string): { botId: BotId; requestId: string } | null {
  if (!childSessionId.startsWith(CHILD_PREFIX)) return null;
  const rest = childSessionId.slice(CHILD_PREFIX.length);
  const dot = rest.indexOf(".");
  if (dot <= 0) return null;
  const botId = rest.slice(0, dot);
  const requestId = rest.slice(dot + 1);
  if (!isBotId(botId) || !REQUEST_SEGMENT.test(requestId)) return null;
  return { botId, requestId };
}

export function isBotAskChildSessionId(childSessionId: string): boolean {
  return parseBotAskChildSessionId(childSessionId) !== null;
}

/** A machine key as a segment of a `remote:` caller id (those allow only `[A-Za-z0-9._-]`). */
function machineSegment(machineKey: string): string {
  return /^[A-Za-z0-9._-]{1,128}$/.test(machineKey)
    ? machineKey
    : `m${createHash("sha256").update(machineKey).digest("hex").slice(0, 32)}`;
}

/* ── State on disk ── */

type PendingAsk = { sessionId: string; ask: BotAskArgs; notedAt: number };
type RelayState = {
  pending: PendingAsk[];
  /** Asks admitted per scout on one UTC day: `{ day, counts: { botId: n }, seen: [requestId…] }`. */
  day: string;
  counts: Record<string, number>;
  seen: string[];
};

const STATE_FILE = "bot-asks.json";
const MAX_PENDING = 500;
/** An ask whose turn never settled (the session was deleted) is dropped after a week. */
const PENDING_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const SUMMARY_MAX_CHARS = 4_000;
const WAKE_TEXT_MAX_CHARS = 6_000;
const SEEN_MAX = 4_000;

function readAsk(value: unknown): BotAskArgs | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const from = record.from && typeof record.from === "object" ? record.from as Record<string, unknown> : null;
  const replyTo = record.replyTo && typeof record.replyTo === "object" ? record.replyTo as Record<string, unknown> : null;
  if (!isBotId(record.botId) || typeof record.text !== "string" || typeof record.requestId !== "string" || !record.requestId.trim()) return null;
  if (typeof record.hops !== "number" || !Number.isFinite(record.hops) || !from) return null;
  if (from.kind !== "chat" && from.kind !== "bot" && from.kind !== "cli") return null;
  if (typeof from.machineKey !== "string") return null;
  const reply = replyTo
    && typeof replyTo.machineKey === "string" && replyTo.machineKey
    && typeof replyTo.sessionId === "string" && replyTo.sessionId
    && typeof replyTo.wakeToken === "string" && replyTo.wakeToken
    ? { machineKey: replyTo.machineKey, sessionId: replyTo.sessionId, wakeToken: replyTo.wakeToken }
    : null;
  return {
    botId: record.botId,
    text: record.text,
    requestId: record.requestId,
    hops: record.hops,
    from: {
      kind: from.kind,
      sessionId: typeof from.sessionId === "string" ? from.sessionId : null,
      machineKey: from.machineKey,
      ...(isBotId(from.botId) ? { botId: from.botId } : {}),
      ...(typeof from.title === "string" ? { title: from.title } : {}),
    },
    replyTo: reply,
  };
}

function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function createBotAskRelay(deps: BotAskRelayDeps): BotAskRelay {
  const now = deps.now ?? Date.now;
  const logger = deps.logger;
  const statePath = path.join(deps.outboxDir, STATE_FILE);
  let disposed = false;

  const load = (): RelayState => {
    const empty: RelayState = { pending: [], day: utcDay(now()), counts: {}, seen: [] };
    let text: string;
    try {
      text = fs.readFileSync(statePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
        logger.warn("bots.ask_relay_unreadable", { error: error instanceof Error ? error.message : String(error) });
      }
      return empty;
    }
    try {
      const raw = JSON.parse(text) as Record<string, unknown>;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("not a relay state object");
      const pending = Array.isArray(raw.pending)
        ? raw.pending.flatMap((entry): PendingAsk[] => {
          const record = entry && typeof entry === "object" ? entry as Record<string, unknown> : null;
          const ask = readAsk(record?.ask);
          const sessionId = typeof record?.sessionId === "string" ? record.sessionId : "";
          const notedAt = typeof record?.notedAt === "number" ? record.notedAt : 0;
          return ask && sessionId && now() - notedAt < PENDING_MAX_AGE_MS ? [{ sessionId, ask, notedAt }] : [];
        })
        : [];
      const day = typeof raw.day === "string" ? raw.day : empty.day;
      const counts = raw.counts && typeof raw.counts === "object"
        ? Object.fromEntries(Object.entries(raw.counts as Record<string, unknown>).filter((pair): pair is [string, number] => typeof pair[1] === "number"))
        : {};
      const seen = Array.isArray(raw.seen) ? raw.seen.filter((item): item is string => typeof item === "string") : [];
      return { pending, day, counts, seen };
    } catch (error) {
      // Its asks' routes are lost: said so, and the file kept aside rather
      // than written over by the next save.
      const aside = `${statePath}.corrupt-${now()}`;
      let movedTo: string | null = aside;
      try {
        fs.renameSync(statePath, aside);
      } catch {
        movedTo = null;
      }
      logger.warn("bots.ask_relay_corrupt", { error: error instanceof Error ? error.message : String(error), movedTo });
      return empty;
    }
  };

  let state = load();

  const save = (): boolean => {
    try {
      fs.mkdirSync(deps.outboxDir, { recursive: true, mode: 0o700 });
      writeFileAtomic(statePath, JSON.stringify(state), { mode: 0o600 });
      return true;
    } catch (error) {
      logger.warn("bots.ask_relay_save_failed", { error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  };

  const rollDay = (): void => {
    const today = utcDay(now());
    if (state.day === today) return;
    state = { ...state, day: today, counts: {}, seen: [] };
  };

  const refuse = (code: Extract<BotAskResult, { accepted: false }>["code"], message: string): Extract<BotAskResult, { accepted: false }> =>
    ({ accepted: false, code, message });

  const admit: BotAskRelay["admit"] = (ask) => {
    if (ask.from.botId && ask.from.botId === ask.botId) {
      return refuse("self", "A scout can't ask itself. Answer it in this turn instead.");
    }
    if (!Number.isFinite(ask.hops) || ask.hops > BOT_ASK_MAX_HOPS) {
      return refuse("hops", `This ask was passed on ${ask.hops} times; the limit is ${BOT_ASK_MAX_HOPS}. Answer it yourself or ask the person.`);
    }
    rollDay();
    const seenKey = `${ask.botId}:${ask.requestId}`;
    if (state.seen.includes(seenKey)) return null;
    const count = state.counts[ask.botId] ?? 0;
    if (count >= BOT_ASKS_PER_BOT_PER_DAY) {
      return refuse("rate_limited", `This scout already took ${BOT_ASKS_PER_BOT_PER_DAY} asks today. Try again tomorrow.`);
    }
    state.counts[ask.botId] = count + 1;
    state.seen.push(seenKey);
    if (state.seen.length > SEEN_MAX) state.seen = state.seen.slice(-SEEN_MAX);
    save();
    return null;
  };

  const sameMachine = (machineKey: string): boolean => {
    const mine = deps.thisMachineKey()?.trim();
    return Boolean(mine && mine === machineKey.trim());
  };

  /** The parent id the outbox routes this ask's answer to, with its route recorded (idempotent). */
  const routeParent = (ask: BotAskArgs): { parentSessionId: string; local: boolean } | null => {
    const replyTo = ask.replyTo;
    if (!replyTo) return null;
    if (sameMachine(replyTo.machineKey)) {
      if (deps.hasLocalChat(replyTo.sessionId)) return { parentSessionId: replyTo.sessionId, local: true };
      // A chat in another scope here: the brain usually recorded where it
      // lives (`rememberLocalCaller`); without that, the outbox looks in the
      // open scopes.
      if (!externalChatContext(replyTo.sessionId)) {
        rememberExternalChat(replyTo.sessionId, { scope: null, machineKey: null, machineName: null, permissionLevel: null });
      }
      return { parentSessionId: replyTo.sessionId, local: false };
    }
    const parentSessionId = foreignCallerSessionId(machineSegment(replyTo.machineKey), replyTo.sessionId);
    if (!parentSessionId) return null;
    rememberExternalChat(parentSessionId, {
      scope: null,
      machineKey: replyTo.machineKey,
      machineName: ask.from.title?.trim() || null,
      permissionLevel: null,
    });
    rememberChildWakeToken(botAskChildSessionId(ask.botId, ask.requestId), replyTo.wakeToken);
    return { parentSessionId, local: false };
  };

  const noteAsk: BotAskRelay["noteAsk"] = (sessionId, ask) => {
    if (disposed) return false;
    if (!ask.replyTo) return true;
    if (state.pending.some((entry) => entry.ask.requestId === ask.requestId && entry.ask.botId === ask.botId)) return true;
    const clipped = ask.text.length > BOT_ASK_MAX_TEXT_CHARS ? { ...ask, text: cutTextAtCodePoint(ask.text, BOT_ASK_MAX_TEXT_CHARS) } : ask;
    routeParent(clipped);
    const before = state.pending;
    state.pending = [...before, { sessionId, ask: clipped, notedAt: now() }];
    if (state.pending.length > MAX_PENDING) state.pending = state.pending.slice(-MAX_PENDING);
    if (save()) return true;
    // Not on disk: a restart would lose who waits, so it is not kept at all.
    state.pending = before;
    return false;
  };

  const forgetAsk: BotAskRelay["forgetAsk"] = (sessionId, requestId) => {
    const left = state.pending.filter((entry) => !(entry.sessionId === sessionId && entry.ask.requestId === requestId));
    if (left.length === state.pending.length) return;
    state.pending = left;
    save();
  };

  const buildWake = (ask: BotAskArgs, parentSessionId: string, finalText: string | null, outcome: BotAskOutcome): ExternalParentWake => {
    const childSessionId = botAskChildSessionId(ask.botId, ask.requestId);
    const name = deps.botName(ask.botId).trim() || "Scout";
    const answer = outcome === "answered" ? (finalText ?? "").trim() : "";
    const status = outcome === "failed" ? "failed" as const : "completed" as const;
    const summary = cutTextAtCodePoint(answer, SUMMARY_MAX_CHARS);
    const wakeText = outcome === "answered"
      ? cutTextAtCodePoint(`${name} answered your ask:\n\n${answer}`, WAKE_TEXT_MAX_CHARS)
      : outcome === "no_reply"
        ? `${name} finished its turn on your ask without a reply.`
        : `${name} could not answer your ask: its turn failed.`;
    return {
      parentSessionId,
      childSessionId,
      childTitle: name,
      childProvider: "bot",
      spawnKind: "subagent",
      resultStatus: status,
      summary,
      wakeText,
      childProjectRoot: deps.projectRoot,
      spawnCompletion: {
        childSessionId,
        childTitle: name,
        spawnKind: "subagent",
        status,
        childTurnId: requestSegment(ask.requestId),
        ...(summary ? { summary } : {}),
      },
    };
  };

  const deliverWithoutRouter = (wake: ExternalParentWake, attempt = 1): void => {
    const { childProjectRoot: _root, ...rest } = wake;
    void deps.deliverWake(rest).then((result) => {
      if (result === "delivered" || result === "parent_gone" || result === "refused") {
        logger.info?.("bots.ask_reply_settled", { childSessionId: wake.childSessionId, result });
        return;
      }
      if (attempt >= 3 || disposed) {
        logger.warn("bots.ask_reply_undelivered", { childSessionId: wake.childSessionId, result });
        return;
      }
      const timer = setTimeout(() => deliverWithoutRouter(wake, attempt + 1), 30_000 * attempt);
      timer.unref?.();
    }).catch((error: unknown) => {
      logger.warn("bots.ask_reply_failed", { childSessionId: wake.childSessionId, error: error instanceof Error ? error.message : String(error) });
    });
  };

  const onTurnSettled: BotAskRelay["onTurnSettled"] = (sessionId, finalText, outcome, requestId) => {
    if (disposed) return;
    const index = state.pending.findIndex((entry) => entry.sessionId === sessionId
      && (requestId ? entry.ask.requestId === requestId : true));
    if (index < 0) return;
    const entry = state.pending[index]!;
    const route = routeParent(entry.ask);
    if (route) {
      const wake = buildWake(entry.ask, route.parentSessionId, finalText, outcome);
      const router = deps.router();
      let held = false;
      if (route.local) {
        held = router?.queueLocal?.(wake) ?? false;
        if (!held) {
          deliverWithoutRouter(wake);
          held = true;
        }
      } else {
        held = router?.route(wake) ?? false;
      }
      // Not held: no outbox here can reach that chat (a runtime with no
      // brain router, or no machine bridge). Dropped with a log line rather
      // than kept: a later turn's text must never answer this ask.
      if (!held) logger.warn("bots.ask_reply_unroutable", { childSessionId: wake.childSessionId, sessionId });
      else logger.info?.("bots.ask_reply_queued", { childSessionId: wake.childSessionId, outcome, local: route.local });
    }
    state.pending.splice(index, 1);
    save();
  };

  return {
    admit,
    noteAsk,
    forgetAsk,
    onTurnSettled,
    pendingFor: (sessionId) => state.pending.filter((entry) => entry.sessionId === sessionId).map((entry) => entry.ask),
    dispose: () => {
      disposed = true;
    },
  };
}
