import { BRAND } from "../../../shared/brand";
import { isBotId, type BotId, type BotSummary } from "../../../shared/types/bots";

/**
 * The Scouts rail's order: scouts in, ordered sections out. The one place
 * that decides it, so a section ("Needs you" first, say) is added here
 * without touching the rows.
 *
 * Scouts waiting on the person float up under "Needs you" (the longest
 * waiting first); that section is gone when nobody waits. Then "Pinned": the
 * account's pins in the order pinned, scouts and plain chats together (a
 * pinned scout that needs you stays under "Needs you"; a pin whose scout or
 * chat isn't listed is left out). The rest follow, the most recently active
 * first (its last reply, else when it was made).
 * Ties go by name and id, so the order never shuffles between reads. Same
 * rows either way: only the order changes.
 */

export type BotRailSection = {
  id: string;
  /** The section's heading. */
  label: string;
  /** Scout ids; in "Pinned", also chats' pin ids (`chat:<machineKey>:<sessionId>`). */
  ids: readonly string[];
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

/**
 * `pins` is the account's pin list; `listedChatPins` the chats' pin ids the
 * chats list has right now and the search matches (a chat on a machine that
 * isn't connected is not listed, so its pin waits).
 */
export function botRailSections(
  bots: Iterable<BotSummary>,
  query = "",
  pins: readonly string[] = [],
  listedChatPins: ReadonlySet<string> = new Set(),
): BotRailSection[] {
  const shown = [...bots].filter((bot) => botMatchesQuery(bot, query));
  const waiting = shown.filter((bot) => bot.status?.needsYou === true)
    .sort((a, b) => waitingSince(a) - waitingSince(b) || byNameThenId(a, b));
  const waitingIds = new Set<string>(waiting.map((bot) => bot.id));
  const shownIds = new Set<string>(shown.map((bot) => bot.id));
  const pinned = pins.filter((id) => (isBotId(id) ? shownIds.has(id) && !waitingIds.has(id) : listedChatPins.has(id)));
  const pinnedIds = new Set(pinned);
  const rest = shown.filter((bot) => bot.status?.needsYou !== true && !pinnedIds.has(bot.id))
    .sort((a, b) => activityAt(b) - activityAt(a) || byNameThenId(a, b));
  const sections: BotRailSection[] = [];
  if (waiting.length > 0) sections.push({ id: "needs-you", label: "Needs you", ids: waiting.map((bot) => bot.id) });
  if (pinned.length > 0) sections.push({ id: "pinned", label: "Pinned", ids: pinned });
  if (rest.length > 0) sections.push({ id: "scouts", label: BRAND.BOTS_TAB_LABEL, ids: rest.map((bot) => bot.id) });
  return sections;
}
