import React, { memo, useCallback, useMemo, useState } from "react";
import { BellSlash, DotsThree, PushPin, PushPinSlash, SpinnerGap } from "@phosphor-icons/react";
import { BRAND } from "../../../shared/brand";
import { botBadges } from "../../../shared/botRegistry";
import { isBotId, type BotId, type BotSummary } from "../../../shared/types/bots";
import { botActivityLine, isBotSendQueued, refreshBots, setBotPinned, useBotPins, useBotsById, useBotsLoad } from "../../state/botsStore";
import { cn } from "../ui/cn";
import { ContextMenu, type ContextMenuEntry } from "../ui/ContextMenu";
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
  // The theme's status tones, readable on both themes.
  warn: "text-warning",
  live: "text-info",
  muted: "text-muted-fg/45",
  plain: "text-muted-fg/45",
};

type RowMenu = { x: number; y: number; botId: BotId } | null;

const BotRailRow = memo(function BotRailRow({
  bot,
  active,
  homeLabel,
  offline,
  queued,
  menuOpen,
  onOpen,
  onMenu,
}: {
  bot: BotSummary;
  active: boolean;
  homeLabel: string;
  offline: boolean;
  queued: boolean;
  menuOpen: boolean;
  onOpen: (id: BotId) => void;
  onMenu: (id: BotId, at: { x: number; y: number }) => void;
}) {
  const badges = botBadges(bot);
  const line = botRowLine(bot, { label: homeLabel, offline }, queued);
  return (
    <div
      className="group relative"
      data-bot-row-id={bot.id}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(bot.id, { x: event.clientX, y: event.clientY });
      }}
    >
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
          <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400 group-hover:hidden" aria-label="Needs you" />
        ) : badges.unread ? (
          <span className="h-2 w-2 shrink-0 rounded-full bg-accent group-hover:hidden" aria-label="Unread" />
        ) : null}
      </button>
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          onMenu(bot.id, { x: rect.left, y: rect.bottom + 4 });
        }}
        className={cn(
          "absolute right-2 top-1/2 h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-fg/45 hover:bg-fg/[0.08] hover:text-fg group-hover:flex",
          menuOpen ? "flex" : "hidden",
        )}
        aria-label={`More actions for ${bot.name}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
      >
        <DotsThree size={15} weight="bold" />
      </button>
    </div>
  );
});

/** The chats the Pinned section can show: their pin ids (listed and matching the search) and how to draw one. */
export type BotRailPinnedChats = {
  ids: ReadonlySet<string>;
  render: (pinId: string) => React.ReactNode;
};

const NO_PINNED_CHATS: BotRailPinnedChats = { ids: new Set(), render: () => null };

export function BotRailList({
  query,
  selectedBotId,
  onOpen,
  pinnedChats = NO_PINNED_CHATS,
  active = true,
}: {
  query: string;
  selectedBotId: BotId | null;
  onOpen: (id: BotId) => void;
  pinnedChats?: BotRailPinnedChats;
  active?: boolean;
}) {
  const byId = useBotsById();
  const pins = useBotPins();
  const { load, message } = useBotsLoad();
  const resolveHome = useBotHomeResolver(active);
  const sections = useMemo(() => botRailSections(byId.values(), query, pins, pinnedChats.ids), [byId, pinnedChats.ids, pins, query]);
  const [menu, setMenu] = useState<RowMenu>(null);
  const [pinError, setPinError] = useState<string | null>(null);
  const openMenu = useCallback((botId: BotId, at: { x: number; y: number }) => setMenu({ ...at, botId }), []);
  const menuEntries = useMemo((): ContextMenuEntry[] => {
    if (!menu) return [];
    const pinned = pins.includes(menu.botId);
    const toggle = () => {
      setPinError(null);
      void setBotPinned(menu.botId, !pinned).catch((error: unknown) => setPinError(error instanceof Error ? error.message : "Couldn't save the pin."));
    };
    return [pinned
      ? { kind: "item", key: "unpin", label: "Unpin", icon: PushPinSlash, onSelect: toggle }
      : { kind: "item", key: "pin", label: "Pin", icon: PushPin, onSelect: toggle }];
  }, [menu, pins]);

  if (load === "loading" && byId.size === 0) {
    return <div className="flex justify-center py-4 text-muted-fg/35"><SpinnerGap size={15} className="animate-spin" /></div>;
  }
  const menuNode = (
    <ContextMenu menu={menu ? { x: menu.x, y: menu.y } : null} entries={menuEntries} onClose={() => setMenu(null)} label={`${BRAND.BOT_NOUN} actions`} testId="bot-row-menu" portal />
  );
  const errorNode = pinError ? <p className="px-2 pb-1 font-sans text-[10.5px] text-[var(--kit-crit)]" role="alert">{pinError}</p> : null;
  if (sections.length === 0) {
    // The search found none, or there are none yet: the chats below still list.
    if (query.trim() || (load !== "ready" && load !== "unavailable")) return null;
    if (load === "unavailable") {
      // The first read failed: not "none yet".
      return (
        <div className="mb-2 px-2 pb-1 pt-2" data-testid="bot-rail-read-failed">
          <div className="px-0 pb-1 font-sans text-[10px] font-medium uppercase tracking-[0.08em] text-muted-fg/40">{BRAND.BOTS_TAB_LABEL}</div>
          <p className="flex items-center gap-2 px-0.5 font-sans text-[11px] leading-5 text-[var(--kit-crit)]" role="status" title={message ?? undefined}>
            <span className="min-w-0 truncate">{`Couldn't load your ${BRAND.BOTS_NOUN}.`}</span>
            <button type="button" className="shrink-0 rounded px-1 text-muted-fg/70 hover:bg-fg/[0.06] hover:text-fg" onClick={() => void refreshBots()}>Retry</button>
          </p>
        </div>
      );
    }
    return (
      <div className="mb-2 px-2 pb-1 pt-2">
        <div className="px-0 pb-1 font-sans text-[10px] font-medium uppercase tracking-[0.08em] text-muted-fg/40">{BRAND.BOTS_TAB_LABEL}</div>
        <p className="px-0.5 font-sans text-[11px] leading-5 text-muted-fg/45">No {BRAND.BOTS_NOUN} yet. Press New to make one.</p>
      </div>
    );
  }
  return (
    <>
      {errorNode}
      {sections.map((section) => (
        <div key={section.id} className="mb-3" data-testid="bot-rail-section" data-section={section.id}>
          <div className="px-2 pb-1 pt-2 font-sans text-[10px] font-medium uppercase tracking-[0.08em] text-muted-fg/40">{section.label}</div>
          <div className="space-y-0.5">
            {section.ids.map((id) => {
              if (!isBotId(id)) return <React.Fragment key={id}>{pinnedChats.render(id)}</React.Fragment>;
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
                  menuOpen={menu?.botId === id}
                  onOpen={onOpen}
                  onMenu={openMenu}
                />
              );
            })}
          </div>
        </div>
      ))}
      {menuNode}
    </>
  );
}
