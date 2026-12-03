import React from "react";
import { BRAND } from "../../../shared/brand";
import { useBotsBadges } from "../../state/botsStore";
import { cn } from "../ui/cn";

/**
 * The Scouts tab's badge: amber while a scout needs the person, the accent
 * while one has an unread reply (a muted scout never counts as unread).
 * Its own component, so a badge change redraws this dot, not the top bar.
 * `needsYouOnly`: the count only (the sidebar footer and the home page).
 */
export function BotsTabBadge({ needsYouOnly = false, className }: { needsYouOnly?: boolean; className?: string }) {
  const { needsYou, unread } = useBotsBadges();
  if (needsYou > 0) {
    return (
      <span
        className={cn("ml-1 inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-amber-400/90 px-1 font-sans text-[9.5px] font-semibold tabular-nums text-black/80", className)}
        aria-label={`${needsYou} ${needsYou === 1 ? BRAND.BOT_NOUN : BRAND.BOTS_NOUN} need you`}
        title={`${needsYou} ${needsYou === 1 ? BRAND.BOT_NOUN : BRAND.BOTS_NOUN} need you`}
        data-testid="bots-tab-badge"
        data-kind="needs-you"
      >
        {needsYou}
      </span>
    );
  }
  if (unread > 0 && !needsYouOnly) {
    return (
      <span
        className="ml-1 h-2 w-2 shrink-0 rounded-full bg-accent"
        aria-label={`${unread} unread`}
        title={`${unread} unread`}
        data-testid="bots-tab-badge"
        data-kind="unread"
      />
    );
  }
  return null;
}
