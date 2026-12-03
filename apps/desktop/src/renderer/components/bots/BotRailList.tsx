import React, { memo, useMemo } from "react";
import { BellSlash, SpinnerGap } from "@phosphor-icons/react";
import { BRAND } from "../../../shared/brand";
import { botBadges } from "../../../shared/botRegistry";
import type { BotId, BotSummary } from "../../../shared/types/bots";
import { botActivityLine, isBotSendQueued, useBotsById, useBotsLoad } from "../../state/botsStore";
import { cn } from "../ui/cn";
import { BotAvatar } from "./avatar/BotAvatar";
import { useBotHomeResolver } from "./botHome";
import { botRailSections } from "./botRail";

/**
 * The scouts at the top of the Scouts rail. One read of the store and one of
 * the connection feed for the whole list; each row is a memoised still (a
 * 24 px avatar is a plain image), told everything it shows by props, so a
 * status change on one scout redraws that row only and 40 scouts cost what a
 * static list costs.
 */

export type BotRowLine = { text: string; tone: "warn" | "live" | "muted" | "plain" };

/** The one line under a scout's name. Never "asleep" or "offline" for a cloud home. */
export function botRowLine(bot: BotSummary, home: { label: string; offline: boolean }, queued: boolean): BotRowLine {
  if (bot.status?.needsYou) return { text: "Needs you", tone: "warn" };
  if (home.offline) return { text: "Machine offline", tone: "muted" };
  if (queued) return { text: "On its way", tone: "live" };
  if (bot.status?.working) return { text: botActivityLine(bot.status) ?? "Working", tone: "live" };
  return { text: home.label, tone: "plain" };
}

const LINE_TONE: Record<BotRowLine["tone"], string> = {
  warn: "text-amber-300/90",
  live: "text-sky-300/80",
  muted: "text-muted-fg/45",
  plain: "text-muted-fg/45",
};

const BotRailRow = memo(function BotRailRow({
  bot,
  active,
  homeLabel,
  offline,
  queued,
  onOpen,
}: {
  bot: BotSummary;
  active: boolean;
  homeLabel: string;
  offline: boolean;
  queued: boolean;
  onOpen: (id: BotId) => void;
}) {
  const badges = botBadges(bot);
  const line = botRowLine(bot, { label: homeLabel, offline }, queued);
  return (
    <div className="group relative" data-bot-row-id={bot.id}>
      {active ? <span aria-hidden className="absolute inset-y-1.5 left-0 w-[3px] rounded-full bg-accent" /> : null}
      <button
        type="button"
        onClick={() => onOpen(bot.id)}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors",
          active ? "bg-fg/[0.075]" : "hover:bg-fg/[0.04]",
        )}
      >
        <BotAvatar look={bot.look} size={24} offline={offline} className="shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1">
            <span className={cn("block truncate font-sans text-[12px] text-fg/82", badges.unread ? "font-semibold" : "font-medium")}>{bot.name}</span>
            {bot.muted ? <BellSlash size={10} aria-label="Muted" className="shrink-0 text-muted-fg/45" /> : null}
          </span>
          <span className={cn("mt-0.5 block truncate font-sans text-[10px]", LINE_TONE[line.tone], line.tone === "warn" && "font-medium")}>{line.text}</span>
        </span>
        {badges.needsYou ? (
          <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" aria-label="Needs you" />
        ) : badges.unread ? (
          <span className="h-2 w-2 shrink-0 rounded-full bg-accent" aria-label="Unread" />
        ) : null}
      </button>
    </div>
  );
});

export function BotRailList({
  query,
  selectedBotId,
  onOpen,
  active = true,
}: {
  query: string;
  selectedBotId: BotId | null;
  onOpen: (id: BotId) => void;
  active?: boolean;
}) {
  const byId = useBotsById();
  const { load } = useBotsLoad();
  const resolveHome = useBotHomeResolver(active);
  const sections = useMemo(() => botRailSections(byId.values(), query), [byId, query]);

  if (load === "loading" && byId.size === 0) {
    return <div className="flex justify-center py-4 text-muted-fg/35"><SpinnerGap size={15} className="animate-spin" /></div>;
  }
  if (sections.length === 0) {
    // The search found none, or there are none yet: the chats below still list.
    if (query.trim() || load !== "ready") return null;
    return (
      <div className="mb-2 px-2 pb-1 pt-2">
        <div className="px-0 pb-1 font-sans text-[10px] font-medium uppercase tracking-[0.08em] text-muted-fg/40">{BRAND.BOTS_TAB_LABEL}</div>
        <p className="px-0.5 font-sans text-[11px] leading-5 text-muted-fg/45">No {BRAND.BOTS_NOUN} yet. Press New to make one.</p>
      </div>
    );
  }
  return (
    <>
      {sections.map((section) => (
        <div key={section.id} className="mb-3" data-testid="bot-rail-section">
          <div className="px-2 pb-1 pt-2 font-sans text-[10px] font-medium uppercase tracking-[0.08em] text-muted-fg/40">{section.label}</div>
          <div className="space-y-0.5">
            {section.ids.map((id) => {
              const bot = byId.get(id);
              if (!bot) return null;
              const home = resolveHome(bot);
              return (
                <BotRailRow
                  key={id}
                  bot={bot}
                  active={id === selectedBotId}
                  homeLabel={home.label}
                  offline={home.offline}
                  queued={isBotSendQueued(id)}
                  onOpen={onOpen}
                />
              );
            })}
          </div>
        </div>
      ))}
    </>
  );
}
