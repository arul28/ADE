/**
 * DAEX Scouts (`bot` in code): asks kept on this brain until a scout's DAEX
 * Cloud home can take them (`botHostRouter.ts`).
 *
 * A cloud home with no computer or chat yet (a new one, or one the idle
 * cleanup deleted and the router launched again), or an account queue that
 * failed for a moment: the ask waits here, on disk (`deferred-asks.json` in
 * the router's state folder), and goes on the next registry change. An entry
 * leaves only once a chat or the account's queue took it, or once it can
 * never go (its scout deleted, a refusal). A keep that can't be written is
 * reported, so nobody is told an ask is queued when nothing holds it.
 */
import fs from "node:fs";
import path from "node:path";
import { isBotId, type BotAskArgs } from "../../../../desktop/src/shared/types/bots";
import { writeFileAtomic } from "../../../../desktop/src/main/services/state/durableFile";

/** One kept ask, or (`personStart`) the person's first message to a new cloud scout, sent as their queued message. */
export type DeferredAsk = { ask: BotAskArgs; at: number; personStart?: true };

/** One try at a kept entry: a chat or the queue has it, it can never go, or it waits. */
export type DeferredAttempt = "taken" | "dropped" | "kept";

const DEFERRED_FILE = "deferred-asks.json";
const DEFERRED_MAX_AGE_MS = 24 * 60 * 60_000;
const DEFERRED_MAX = 200;

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const sameRequest = (left: DeferredAsk, right: DeferredAsk): boolean =>
  left.ask.botId === right.ask.botId && left.ask.requestId === right.ask.requestId;

export type BotDeferredQueue = {
  /** The entries kept now (younger than a day). */
  read(): DeferredAsk[];
  /** Keeps one entry, in place of any for the same scout and request. False when it could not be written. */
  keep(entry: DeferredAsk): boolean;
  /** Removes one entry (e.g. a first-start launch that failed immediately and reported back to the user). */
  remove(botId: string, requestId: string): boolean;
  /** Removes all queued person-start entries for one scout (e.g. when the person cancels starting its cloud computer). */
  removePersonStarts(botId: string): { ok: boolean; removed: number };
  /** Tries every kept entry once; an entry leaves only when taken or dropped. One flush at a time. */
  flush(): Promise<void>;
};

export function createBotDeferredQueue(args: {
  stateDir: string;
  now: () => number;
  logger: { warn: (event: string, meta?: Record<string, unknown>) => void };
  /** One try at one entry. A throw counts as `kept`. */
  attempt: (entry: DeferredAsk) => Promise<DeferredAttempt>;
  isDisposed: () => boolean;
}): BotDeferredQueue {
  const { now, logger } = args;
  const file = path.join(args.stateDir, DEFERRED_FILE);

  const read = (): DeferredAsk[] => {
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      return [];
    }
    try {
      const raw = JSON.parse(text) as unknown;
      if (!Array.isArray(raw)) throw new Error("not a list");
      return raw.filter((entry): entry is DeferredAsk => isRecord(entry) && isRecord(entry.ask) && typeof entry.at === "number"
        && isBotId((entry.ask as BotAskArgs).botId) && now() - entry.at < DEFERRED_MAX_AGE_MS);
    } catch (error) {
      // Kept aside rather than written over with the next keep.
      let movedTo: string | null = `${file}.corrupt-${now()}`;
      try {
        fs.renameSync(file, movedTo);
      } catch {
        // Nothing more to do (Windows refuses a rename of a file another process holds); the next write replaces it.
        movedTo = null;
      }
      logger.warn("bots.deferred_asks_unreadable", { error: errorText(error), movedTo });
      return [];
    }
  };

  const write = (entries: DeferredAsk[]): boolean => {
    try {
      fs.mkdirSync(args.stateDir, { recursive: true, mode: 0o700 });
      writeFileAtomic(file, JSON.stringify(entries.slice(-DEFERRED_MAX)), { mode: 0o600 });
      return true;
    } catch (error) {
      logger.warn("bots.deferred_asks_write_failed", { error: errorText(error) });
      return false;
    }
  };

  const keep = (entry: DeferredAsk): boolean => {
    const entries = read().filter((existing) => !sameRequest(existing, entry));
    entries.push(entry);
    return write(entries);
  };

  const remove = (botId: string, requestId: string): boolean => {
    const entries = read();
    const next = entries.filter((existing) => !(existing.ask.botId === botId && existing.ask.requestId === requestId));
    if (next.length === entries.length) return true;
    return write(next);
  };

  const removePersonStarts = (botId: string): { ok: boolean; removed: number } => {
    const entries = read();
    const next = entries.filter((existing) => !(existing.ask.botId === botId && existing.personStart));
    const removed = entries.length - next.length;
    if (removed > 0 && !write(next)) {
      return { ok: false, removed: 0 };
    }
    return { ok: true, removed };
  };

  let flushing = false;
  const flush = async (): Promise<void> => {
    if (flushing || args.isDisposed()) return;
    const entries = read();
    if (!entries.length) return;
    flushing = true;
    try {
      const gone: DeferredAsk[] = [];
      for (const entry of entries) {
        const outcome = await args.attempt(entry).catch((): DeferredAttempt => "kept");
        if (outcome !== "kept") gone.push(entry);
      }
      if (!gone.length) return;
      // Read again: asks kept meanwhile stay. Only the very entries tried
      // leave (same request and same time), never a newer keep of the request.
      const left = read().filter((entry) => !gone.some((done) => sameRequest(done, entry) && done.at === entry.at));
      write(left);
    } finally {
      flushing = false;
    }
  };

  return { read, keep, remove, removePersonStarts, flush };
}
