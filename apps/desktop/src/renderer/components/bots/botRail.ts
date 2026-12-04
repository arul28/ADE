import type { BotSummary } from "../../../shared/types/bots";

/**
 * The Scouts rail's order, in one list: scouts waiting on the person first
 * (the longest waiting on top), then the account's pinned scouts in the order
 * pinned, then the rest, the most recently active first (its last reply, else
 * when it was made). Ties go by name and id, so the order never shuffles
 * between reads.
 */

function activityAt(bot: BotSummary): number {
  const at = Date.parse(bot.status?.lastReplyAt ?? "") || Date.parse(bot.createdAt) || 0;
  return Number.isFinite(at) ? at : 0;
}

/** True when a scout matches the rail's search (its name, case and spacing ignored). */
export function botMatchesQuery(bot: Pick<BotSummary, "name">, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return !needle || bot.name.toLowerCase().includes(needle);
}

function waitingSince(bot: BotSummary): number {
  const at = Date.parse(bot.status?.needsYouSince ?? "");
  return Number.isFinite(at) ? at : Number.MAX_SAFE_INTEGER;
}

const byNameThenId = (a: BotSummary, b: BotSummary) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/** The scouts to list, in order: those the search matches. `pins` is the account's pin list. */
export function botRailOrder(bots: Iterable<BotSummary>, query = "", pins: readonly string[] = []): BotSummary[] {
  const shown = [...bots].filter((bot) => botMatchesQuery(bot, query));
  const waiting = shown.filter((bot) => bot.status?.needsYou === true)
    .sort((a, b) => waitingSince(a) - waitingSince(b) || byNameThenId(a, b));
  const others = shown.filter((bot) => bot.status?.needsYou !== true);
  const pinned = others.filter((bot) => pins.includes(bot.id)).sort((a, b) => pins.indexOf(a.id) - pins.indexOf(b.id));
  const rest = others.filter((bot) => !pins.includes(bot.id))
    .sort((a, b) => activityAt(b) - activityAt(a) || byNameThenId(a, b));
  return [...waiting, ...pinned, ...rest];
}
