import { useEffect } from "react";
import type { BotId } from "../../shared/types/bots";
import { chimeForEndedTurn } from "../lib/turnChime";
import { isWebClientMode } from "../lib/webClientMode";
import { botsSnapshot, subscribeBots } from "../state/botsStore";

/**
 * DAEX Scouts' finished turns reach the completion chime the way the CTO's
 * do (`lib/turnChime.ts`, Settings › Notifications › Sound), for scouts the
 * person is not looking at.
 *
 * A scout that starts needing the person (a new `needsYouSince`) or uses the
 * notify tool (a new `status.notice`) becomes this desktop's system
 * notification (`main/services/bots/botDesktopAlert.ts`): every desktop reads
 * the same status row, whichever computer is the scout's home, and main shows
 * it only while no window is focused, under the account's notification
 * settings, once per state however many windows ask. A muted scout never
 * notifies; its "needs you" badge still shows.
 *
 * Nothing new is read or polled: a scout's home pushes its status row when it
 * replies (`lastReplySeq` moves on), and the scouts store already follows
 * those events for the badges. A muted scout never chimes. The scout whose
 * page is open is left to its chat pane, which chimes for the chat it shows.
 * Desktop only, like the other app-wide chimes (the web client keeps its
 * pane-only chime).
 */

const openPages = new Map<BotId, number>();

/** A scout's page is on screen (its pane chimes for it); returns the release. */
export function noteBotPageOpen(botId: BotId): () => void {
  openPages.set(botId, (openPages.get(botId) ?? 0) + 1);
  return () => {
    const left = (openPages.get(botId) ?? 1) - 1;
    if (left > 0) openPages.set(botId, left);
    else openPages.delete(botId);
  };
}

export function useBotAttention(): void {
  useEffect(() => {
    if (isWebClientMode()) return undefined;
    // The reply, "needs you" and notice count as last seen; the first read only sets the baseline.
    const seen = new Map<BotId, { seq: number; needsYouSince: string | null; noticeAt: string | null }>();
    let baselined = false;
    const alert = window.ade?.bots?.alert;
    const check = () => {
      const { byId, load } = botsSnapshot();
      if (load !== "ready") return;
      for (const [id, bot] of byId) {
        const status = bot.status;
        const now = {
          seq: status?.lastReplySeq ?? 0,
          needsYouSince: status?.needsYou ? status.needsYouSince ?? null : null,
          noticeAt: status?.notice?.at ?? null,
        };
        const before = seen.get(id);
        seen.set(id, now);
        if (!baselined || before == null || bot.muted) continue;
        if (now.seq > before.seq && !openPages.has(id)) {
          chimeForEndedTurn(status?.sessionId ?? id, `bot-reply:${now.seq}`);
        }
        if (alert && now.needsYouSince && now.needsYouSince !== before.needsYouSince) {
          void alert({ botId: id, kind: "needs_you", name: bot.name, at: now.needsYouSince }).catch(() => {});
        }
        if (alert && status?.notice && now.noticeAt !== before.noticeAt) {
          void alert({ botId: id, kind: "message", name: bot.name, at: status.notice.at, line: status.notice.line }).catch(() => {});
        }
      }
      for (const id of [...seen.keys()]) if (!byId.has(id)) seen.delete(id);
      baselined = true;
    };
    check();
    return subscribeBots(check);
  }, []);
}
