/**
 * A scout that moved off DAEX Cloud frees the computer it left.
 *
 * Who: the scout's NEW home, and only a home on one of the person's own
 * computers (`home.kind === "machine"`). Exactly one brain is a scout's home,
 * so exactly one asks. A move between DAEX Cloud computers does not happen:
 * the server keeps one live computer per scout, and a second launch answers
 * the first computer's.
 *
 * How: through the account server's own delete (`DELETE /cloud/instances/:id`,
 * `cloudApi.deleteComputer`), never the provider. Only a computer the server
 * itself records as this scout's (`CloudInstance.botId`), that no other live
 * scout's home names, and only while it rests with every lane's work saved:
 * the delete sends `onlyIfRestedAt` from the computer's own `backups.restedAt`,
 * so the server refuses (409, nothing deleted) when it woke since or its saved
 * copy is not current. Lane backups and saved chats stay in the account.
 *
 * When: the first time this brain sees the scout homed here with a home chosen
 * in the last `RELEASE_WINDOW_MS` (at boot too, for a move made while it was
 * off), then again every `RETRY_MS` while the old computer is still awake or
 * not saved (it rests by itself once it is no longer the home), at most
 * `MAX_TRIES` times. Past that window the idle cleanup has deleted it anyway.
 * One computer list per new home, never per registry change: status rows
 * change every few seconds.
 */
import type { CloudInstance } from "../../../../account-directory/src/cloud/contract";
import { BRAND } from "../../../../desktop/src/shared/brand";
import type { CloudApiClient } from "../../../../desktop/src/shared/cloudApiClient";
import type { BotHome, BotId, BotSummary } from "../../../../desktop/src/shared/types/bots";

type Logger = {
  info: (event: string, meta?: Record<string, unknown>) => void;
  warn: (event: string, meta?: Record<string, unknown>) => void;
};

const RELEASE_WINDOW_MS = 14 * 24 * 60 * 60_000;
const RETRY_MS = 15 * 60_000;
const MAX_TRIES = 16;
/** The server's delete log reason (`chats.ts` reads it as "other"). */
export const BOT_MOVED_DELETE_REASON = "bot_moved";

/** Server answers that mean "not now, try later": nothing was deleted. */
const RETRY_CODES: ReadonlySet<string> = new Set([
  "computer_awake",
  "backup_not_current",
  "backup_never_saved",
  "work_changed",
  "computer_deleting",
  "try_again",
]);

export type BotComputerReleaseDeps = {
  /** Live scouts (deleted ones left out). */
  listBots: () => readonly BotSummary[];
  /** True when this brain is the scout's home now (`router.resolve(...).kind === "local"`). */
  hostsHere: (botId: BotId) => boolean;
  cloudApi: () => Promise<Pick<CloudApiClient, "listComputers" | "deleteComputer" | "savedChats" | "savedChat"> | null>;
  /**
   * Safety gate: returns `{ safe: true }` only once the left computer's whole
   * conversation is proved readable from the new home and/or the account.
   * When provided and `{ safe: false }`, the computer is kept and retried later.
   */
  proveConversationSafe?: (
    bot: BotSummary,
    computer: CloudInstance,
    api: Pick<CloudApiClient, "savedChats" | "savedChat">,
  ) => Promise<{ safe: boolean; reason: string }>;
  logger: Logger;
  now?: () => number;
  /** Timers, for a test with fake time. */
  setTimer?: (fn: () => void, ms: number) => { cancel(): void };
};

type Entry = { chosenAt: string; tries: number; timer: { cancel(): void } | null; running: boolean; done: boolean };

const codeOf = (error: unknown): string | null => {
  const record = error as { code?: unknown; status?: unknown } | null;
  return record && typeof record.code === "string" ? record.code : null;
};
const statusOf = (error: unknown): number | null => {
  const record = error as { status?: unknown } | null;
  return record && typeof record.status === "number" ? record.status : null;
};
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Instance ids and machine keys a live scout other than `botId` lives on. */
function cloudHomesOfOthers(bots: readonly BotSummary[], botId: BotId): Set<string> {
  const names = new Set<string>();
  for (const bot of bots) {
    if (bot.id === botId || bot.home?.kind !== "cloud") continue;
    if (bot.home.instanceId) names.add(bot.home.instanceId);
    if (bot.home.machineKey) names.add(bot.home.machineKey);
  }
  return names;
}

export function createBotComputerReleaser(deps: BotComputerReleaseDeps) {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => {
    const timer = setTimeout(fn, ms);
    timer.unref?.();
    return { cancel: () => clearTimeout(timer) };
  });
  const entries = new Map<BotId, Entry>();
  let disposed = false;

  const schedule = (botId: BotId, entry: Entry) => {
    if (disposed || entry.done || entry.tries >= MAX_TRIES) return;
    entry.timer = setTimer(() => {
      entry.timer = null;
      void attempt(botId, entry);
    }, RETRY_MS);
  };

  const attempt = async (botId: BotId, entry: Entry): Promise<void> => {
    if (disposed || entry.running || entry.done) return;
    // Still this home, still the same move.
    const bot = deps.listBots().find((candidate) => candidate.id === botId) ?? null;
    if (!bot || bot.home?.kind !== "machine" || bot.home.chosenAt !== entry.chosenAt || !deps.hostsHere(botId)) {
      entry.done = true;
      return;
    }
    entry.running = true;
    entry.tries += 1;
    let retry = false;
    try {
      const api = await deps.cloudApi();
      // Signed out: nothing to free from here.
      if (!api) { entry.done = true; return; }
      const computers = await api.listComputers();
      const shared = cloudHomesOfOthers(deps.listBots(), botId);
      const left = computers.filter((computer) => {
        const machineKey = computer.metadata?.ade_machine_key ?? null;
        return computer.botId === botId
          && !computer.id.startsWith("pending:")
          && !shared.has(computer.id)
          && !(machineKey && shared.has(machineKey));
      });
      for (const computer of left) {
        const restedAt = computer.backups?.saved === true && typeof computer.backups.restedAt === "number" ? computer.backups.restedAt : null;
        // Awake, or its work not saved yet: never a delete that could lose work. It rests by itself.
        if (restedAt == null) {
          retry = true;
          continue;
        }
        // Never free the left computer until its conversation is proved readable from the new home or account.
        if (deps.proveConversationSafe) {
          const proof = await deps.proveConversationSafe(bot, computer, api).catch((error: unknown) => ({
            safe: false,
            reason: errorText(error),
          }));
          if (!proof.safe) {
            deps.logger.info("bots.left_computer_waits_for_conversation", {
              botId,
              instanceId: computer.id,
              reason: proof.reason,
            });
            retry = true;
            continue;
          }
        }
        // Re-check the scout's home immediately before deleting in case the
        // person moved it back onto this cloud computer while we verified safety.
        const latestBot = deps.listBots().find((entry) => entry.id === botId) ?? null;
        const machineKey = computer.metadata?.ade_machine_key ?? null;
        if (
          !latestBot
          || latestBot.home?.kind !== "machine"
          || (latestBot.home.chosenAt !== bot.home.chosenAt && latestBot.home.deviceId !== bot.home.deviceId)
          || cloudHomesOfOthers(deps.listBots(), botId).has(computer.id)
          || (machineKey && cloudHomesOfOthers(deps.listBots(), botId).has(machineKey))
        ) {
          deps.logger.info("bots.left_computer_release_skipped_home_changed", { botId, instanceId: computer.id });
          continue;
        }
        try {
          await api.deleteComputer(computer.id, {
            who: `${BRAND.NAME} (the ${BRAND.BOT_NOUN} ${bot.name} moved to ${bot.home.name})`,
            reason: BOT_MOVED_DELETE_REASON,
            keepChats: true,
            onlyIfRestedAt: restedAt,
          });
          deps.logger.info("bots.left_computer_freed", { botId, instanceId: computer.id });
        } catch (error) {
          if (statusOf(error) === 404) continue;
          const code = codeOf(error);
          if (code && RETRY_CODES.has(code)) {
            retry = true;
            continue;
          }
          deps.logger.warn("bots.left_computer_free_failed", { botId, instanceId: computer.id, code, error: errorText(error) });
          retry = true;
        }
      }
      if (!retry) entry.done = true;
    } catch (error) {
      deps.logger.warn("bots.left_computer_check_failed", { botId, error: errorText(error) });
      retry = true;
    } finally {
      entry.running = false;
    }
    if (retry) schedule(botId, entry);
  };

  return {
    /**
     * Looks at the registry: a scout newly homed here on this machine, with a
     * home chosen inside the window, gets one check. Cheap: no network unless
     * a scout's home is new to this brain.
     */
    noteRegistry(): void {
      if (disposed) return;
      let bots: readonly BotSummary[];
      try {
        bots = deps.listBots();
      } catch {
        return;
      }
      const at = now();
      for (const bot of bots) {
        const home: BotHome | null = bot.home;
        if (home?.kind !== "machine") continue;
        const known = entries.get(bot.id);
        if (known && known.chosenAt === home.chosenAt) continue;
        const chosen = Date.parse(home.chosenAt);
        if (!Number.isFinite(chosen) || at - chosen > RELEASE_WINDOW_MS) continue;
        if (!deps.hostsHere(bot.id)) continue;
        known?.timer?.cancel();
        const entry: Entry = { chosenAt: home.chosenAt, tries: 0, timer: null, running: false, done: false };
        entries.set(bot.id, entry);
        void attempt(bot.id, entry);
      }
    },
    dispose(): void {
      disposed = true;
      for (const entry of entries.values()) entry.timer?.cancel();
      entries.clear();
    },
  };
}
