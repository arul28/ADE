import { BRAND } from "../../../shared/brand";
import type { BotId, BotSummary } from "../../../shared/types/bots";

/**
 * The Scouts rail's order: scouts in, ordered sections out. The one place
 * that decides it, so a section ("Needs you" first, say) is added here
 * without touching the rows.
 *
 * Scouts waiting on the person float up under "Needs you" (the longest
 * waiting first); that section is gone when nobody waits. The rest follow,
 * the most recently active first (its last reply, else when it was made).
 * Ties go by name and id, so the order never shuffles between reads. Same
 * rows either way: only the order changes.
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

function waitingSince(bot: BotSummary): number {
  const at = Date.parse(bot.status?.needsYouSince ?? "");
  return Number.isFinite(at) ? at : Number.MAX_SAFE_INTEGER;
}

const byNameThenId = (a: BotSummary, b: BotSummary) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

export function botRailSections(bots: Iterable<BotSummary>, query = ""): BotRailSection[] {
  const shown = [...bots].filter((bot) => botMatchesQuery(bot, query));
  if (shown.length === 0) return [];
  const waiting = shown.filter((bot) => bot.status?.needsYou === true)
    .sort((a, b) => waitingSince(a) - waitingSince(b) || byNameThenId(a, b));
  const rest = shown.filter((bot) => bot.status?.needsYou !== true)
    .sort((a, b) => activityAt(b) - activityAt(a) || byNameThenId(a, b));
  const sections: BotRailSection[] = [];
  if (waiting.length > 0) sections.push({ id: "needs-you", label: "Needs you", ids: waiting.map((bot) => bot.id) });
  if (rest.length > 0) sections.push({ id: "scouts", label: BRAND.BOTS_TAB_LABEL, ids: rest.map((bot) => bot.id) });
  return sections;
}
