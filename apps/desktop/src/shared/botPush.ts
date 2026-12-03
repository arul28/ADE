/**
 * DAEX Scouts (`bot` in code): what a scout's push and desktop notification
 * say and open, shared by the home brain (which sends the phone push) and
 * every desktop (which shows its own system notification from the scout's
 * status row).
 *
 * - A scout notifies when it starts needing the person (an approval, a
 *   question, a raised hand) and when it uses the notify tool (`daex notify`
 *   from its chat). A plain reply only raises the unread badge.
 * - The title is the scout's name; the body is one plain line.
 * - A tap opens the scout (`daex://bot/<id>`) on the phone and the desktop.
 * - Never time-sensitive: the phone's and the Mac's Focus and Sleep hold it.
 */
import { buildDeeplink } from "./deeplinks";
import type { BotId } from "./types/bots";

/** The body of a "needs you" push. */
export const BOT_NEEDS_YOU_LINE = "Needs you to go on.";

/** The longest body line a scout's notice carries. */
export const BOT_NOTICE_MAX_CHARS = 180;

/** `daex://bot/<id>`: opens the scout on the phone and the desktop. */
export function botDeepLink(botId: BotId): string {
  return buildDeeplink({ kind: "bot", botId }, { form: "ade" });
}

/** The notify tool's title and body as one plain line, at most `BOT_NOTICE_MAX_CHARS`. */
export function botNoticeLine(title: string, body?: string | null): string | null {
  const parts = [title, body ?? ""].map((part) => part.replace(/\s+/g, " ").trim()).filter(Boolean);
  const line = parts.join(": ");
  if (!line) return null;
  return line.length > BOT_NOTICE_MAX_CHARS ? `${line.slice(0, BOT_NOTICE_MAX_CHARS - 1).trimEnd()}…` : line;
}
