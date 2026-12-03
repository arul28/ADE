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
    // The reply counts as last seen; the first read only sets the baseline.
    const seen = new Map<BotId, number>();
    let baselined = false;
    const check = () => {
      const { byId, load } = botsSnapshot();
      if (load !== "ready") return;
      for (const [id, bot] of byId) {
        const seq = bot.status?.lastReplySeq ?? 0;
        const before = seen.get(id);
        seen.set(id, seq);
        if (!baselined || before == null || seq <= before) continue;
        if (bot.muted || openPages.has(id)) continue;
        const sessionId = bot.status?.sessionId ?? id;
        chimeForEndedTurn(sessionId, `bot-reply:${seq}`);
      }
      for (const id of [...seen.keys()]) if (!byId.has(id)) seen.delete(id);
      baselined = true;
    };
    check();
    return subscribeBots(check);
  }, []);
}
