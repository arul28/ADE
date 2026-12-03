import { BRAND } from "../../../shared/brand";
import type { BotId, BotSummary } from "../../../shared/types/bots";

/**
 * The Scouts rail's order: scouts in, ordered sections out. The one place
 * that decides it, so a section ("Needs you" first, say) is added here
 * without touching the rows.
 *
 * Today: one section of every scout matching the search, the most recently
 * active first (its last reply, else when it was made), then by name and id
 * so the order never shuffles between reads.
 */

export type BotRailSection = {
  id: string;
  /** The section's heading. */
  label: string;
  ids: readonly BotId[];
};

function activityAt(bot: BotSummary): number {
  const at = Date.parse(bot.status?.lastReplyAt ?? "") || Date.parse(bot.createdAt) || 0;
  return Number.isFinite(at) ? at : 0;
}

/** True when a scout matches the rail's search (its name, case and spacing ignored). */
export function botMatchesQuery(bot: Pick<BotSummary, "name">, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return !needle || bot.name.toLowerCase().includes(needle);
}

export function botRailSections(bots: Iterable<BotSummary>, query = ""): BotRailSection[] {
  const shown = [...bots].filter((bot) => botMatchesQuery(bot, query));
  if (shown.length === 0) return [];
  shown.sort((a, b) => activityAt(b) - activityAt(a) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return [{ id: "scouts", label: BRAND.BOTS_TAB_LABEL, ids: shown.map((bot) => bot.id) }];
}
