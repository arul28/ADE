/**
 * DAEX Scouts: a scout's "needs you" or notify-tool message as this desktop's
 * system notification (`shared/botPush.ts` for the copy and the link).
 *
 * The renderer hears it from the scout's status row (`useBotAttention`; every
 * desktop reads the same row, whichever computer is the scout's home) and asks
 * main to show it. Main hands it to the desktop alert presenter, so it follows
 * the same rules as every other alert: only while no DAEX window is focused (a
 * message becomes an in-app toast then), the account's notification settings
 * and quiet hours, Hide details, and at most once per state (every window
 * asks; the presenter shows one). Electron sets no interruption level, so the
 * Mac's Focus holds it.
 */
import { BOT_NAME_MAX_CHARS, isBotId } from "../../../shared/types/bots";
import { BOT_NEEDS_YOU_LINE, BOT_NOTICE_MAX_CHARS, botDeepLink, botNoticeLine } from "../../../shared/botPush";
import type { AttentionDesktopAlert } from "../../../shared/types/attention";

export type BotDesktopAlertRequest = {
  botId: string;
  kind: "needs_you" | "message";
  name: string;
  /** When the state began (`needsYouSince`, or the notice's `at`). */
  at: string;
  /** The notice's line (`message` only). */
  line?: string | null;
};

/** The presenter's alert for one request, or null when the request is not one. */
export function botDesktopAlert(input: unknown): AttentionDesktopAlert | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const request = input as Partial<Record<keyof BotDesktopAlertRequest, unknown>>;
  if (!isBotId(request.botId)) return null;
  if (request.kind !== "needs_you" && request.kind !== "message") return null;
  const name = typeof request.name === "string" ? request.name.replace(/\s+/g, " ").trim().slice(0, BOT_NAME_MAX_CHARS) : "";
  if (!name) return null;
  if (typeof request.at !== "string" || Number.isNaN(Date.parse(request.at))) return null;
  const body = request.kind === "needs_you"
    ? BOT_NEEDS_YOU_LINE
    : typeof request.line === "string" ? botNoticeLine(request.line.slice(0, BOT_NOTICE_MAX_CHARS * 2)) : null;
  if (!body) return null;
  return {
    itemId: `bot:${request.botId}`,
    kind: request.kind,
    sessionId: null,
    title: name,
    body,
    at: request.at,
    accountMachineKey: null,
    deepLink: botDeepLink(request.botId),
  };
}
