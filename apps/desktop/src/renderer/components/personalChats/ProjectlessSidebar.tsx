import { memo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Archive, ChatCircle, Desktop, DotsThree, House, MagnifyingGlass, Plus, PushPin, SpinnerGap, WarningCircle } from "@phosphor-icons/react";
import { THIS_MACHINE_NAME } from "../../../shared/machineIdentity";
import { BRAND } from "../../../shared/brand";
import { BotAvatar } from "../bots/avatar/BotAvatar";
import { MENU_CONTENT_CLASS, MENU_ITEM_CLASS } from "../ui/paneMenuTokens";
import { RailCount, RailSections } from "./RailSections";
import type { PersonalChatRow } from "./personalChatMachines";
import { cn } from "../ui/cn";
import { ToolLogo } from "../terminals/ToolLogos";
import { providerChatAccent } from "../chat/chatSurfaceTheme";
import { providerToolType, relativeTime, sessionRowDetail, sessionRowStatus, sessionTitle } from "./sessionHelpers";
import type { SessionStatusTone } from "../../../shared/sessionStatusPresentation";
import { isImeComposing } from "../../lib/imeComposition";

/** Status word colours: blue is work, amber is your move, red is broken. */
const STATUS_TONE_CLASS: Record<SessionStatusTone, string> = {
  blue: "text-sky-300/80",
  violet: "text-violet-300/80",
  amber: "text-amber-300/90",
  emerald: "text-emerald-300/80",
  red: "text-rose-300/85",
  neutral: "text-muted-fg/55",
};

const EMPTY_IDS: ReadonlySet<string> = new Set();

/** A machine whose chats could not be read. */
export type UnreadMachine = { id: string; name: string; message: string | null };

/** The scouts' section: their list and its header's count. */
export type RailTop = { list: ReactNode; count: ReactNode };

/** The in-place rename field: Enter or blur saves, Escape cancels. */
function RenameField({ initial, onCommit, onCancel }: {
  initial: string;
  onCommit: (title: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  // Enter and the blur it causes must not both save.
  const doneRef = useRef(false);
  const finish = (save: boolean) => {
    if (doneRef.current) return;
    doneRef.current = true;
    const title = value.trim();
    if (save && title) onCommit(title);
    else onCancel();
  };
  return (
    <input
      autoFocus
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        if (isImeComposing(event)) return;
        if (event.key === "Enter") finish(true);
        if (event.key === "Escape") finish(false);
      }}
      aria-label="Chat name"
      className="h-9 w-full rounded-lg border border-accent/30 bg-fg/[0.04] px-2.5 font-sans text-[12px] text-fg outline-none"
    />
  );
}

export type ChatRailRowProps = {
  session: PersonalChatRow;
  /** The row open in the pane. */
  active: boolean;
  /** Picked with shift / cmd / ctrl-click. */
  picked: boolean;
  pinned?: boolean;
  renaming: boolean;
  menuOpen: boolean;
  onRowClick: (id: string, event: ReactMouseEvent) => void;
  onRowContextMenu?: (id: string, position: { x: number; y: number }) => void;
  onRenameCommit?: (id: string, title: string) => void;
  onRenameCancel?: () => void;
};

/** One chat in the rail. */
export const ChatRailRow = memo(function ChatRailRow({
  session,
  active,
  picked,
  pinned = false,
  renaming,
  menuOpen,
  onRowClick,
  onRowContextMenu,
  onRenameCommit,
  onRenameCancel,
}: ChatRailRowProps) {
  const streaming = session.status === "active";
  const dotColor = providerChatAccent(session.provider) ?? "var(--color-accent)";
  const status = sessionRowStatus(session);
  if (renaming) {
    return (
      <div className="px-1 py-1">
        <RenameField
          initial={sessionTitle(session)}
          onCommit={(title) => onRenameCommit?.(session.rowId, title)}
          onCancel={() => onRenameCancel?.()}
        />
      </div>
    );
  }
  return (
    <div
      className="group relative"
      data-chat-row-id={session.rowId}
      data-selected={picked ? "true" : undefined}
      onContextMenu={onRowContextMenu
        ? (event) => {
            event.preventDefault();
            onRowContextMenu(session.rowId, { x: event.clientX, y: event.clientY });
          }
        : undefined}
    >
      <button
        type="button"
        // A shift-click extends the selection; without this it
        // also drags a text selection across the rows.
        onMouseDown={(event) => { if (event.shiftKey) event.preventDefault(); }}
        onClick={(event) => onRowClick(session.rowId, event)}
        className={cn(
          "flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors",
          picked
            ? "bg-accent/[0.11] ring-1 ring-inset ring-accent/25"
            : active ? "bg-fg/[0.09]" : "hover:bg-fg/[0.045]",
        )}
      >
        <span className="relative flex h-6 w-6 shrink-0 items-center justify-center">
          <ToolLogo toolType={providerToolType(session.provider)} size={17} />
          {streaming ? (
            <span aria-hidden className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full border border-bg" style={{ background: dotColor, boxShadow: `0 0 6px ${dotColor}` }} />
          ) : null}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1">
            <span className="min-w-0 truncate font-sans text-[12px] font-medium text-fg/88">{sessionTitle(session)}</span>
            {pinned ? <PushPin size={10} weight="fill" aria-label="Pinned" className="shrink-0 text-muted-fg/45" /> : null}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 font-sans text-[10.5px] leading-[15px] text-muted-fg/60">
            {status ? (
              <span className={cn("shrink-0 font-medium", STATUS_TONE_CLASS[status.tone])}>{status.label}</span>
            ) : null}
            {session.machineName ? (
              <span className="flex shrink-0 items-center gap-0.5 text-muted-fg/70" title={`On ${session.machineName}`}>
                <Desktop size={9} aria-hidden />
                <span className="max-w-[88px] truncate">{session.machineName}</span>
              </span>
            ) : null}
            <span className="min-w-0 truncate">{sessionRowDetail(session)}</span>
          </span>
        </span>
        <span className="shrink-0 self-start pt-0.5 font-sans text-[10px] tabular-nums text-muted-fg/50 group-hover:hidden">{relativeTime(session.lastActivityAt)}</span>
      </button>
      {onRowContextMenu ? (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            onRowContextMenu(session.rowId, { x: rect.left, y: rect.bottom + 4 });
          }}
          className={cn(
            "absolute right-2 top-1/2 h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-fg/45 hover:bg-fg/[0.08] hover:text-fg group-hover:flex",
            menuOpen ? "flex" : "hidden",
          )}
          aria-label={`More actions for ${sessionTitle(session)}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
        >
          <DotsThree size={15} weight="bold" />
        </button>
      ) : null}
    </div>
  );
});

const RAIL_ICON_BUTTON = "kit-icon-btn !h-8 !w-8 shrink-0";

/** The rail's one way to start something: a new scout or a new chat. */
function NewMenu({ onNewBot, onNewChat }: { onNewBot: () => void; onNewChat: () => void }) {
  const items = [
    {
      label: `New ${BRAND.BOT_NOUN}`,
      hint: "Remembers, and works on its own",
      face: <BotAvatar look={{ animal: "fox", color: "orange" }} size={28} />,
      onSelect: onNewBot,
    },
    {
      label: "New chat",
      hint: "One question, no project",
      face: <ChatCircle size={19} className="text-muted-fg/75" />,
      onSelect: onNewChat,
    },
  ];
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className={cn(RAIL_ICON_BUTTON, "text-fg/80 data-[state=open]:bg-[var(--kit-active)] data-[state=open]:text-fg")}
          aria-label={`New ${BRAND.BOT_NOUN} or chat`}
          title={`New ${BRAND.BOT_NOUN} or chat`}
          data-onboarding-anchor="new-scout"
          data-testid="rail-new-button"
        >
          <Plus size={15} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={cn(MENU_CONTENT_CLASS, "w-[252px]")} side="bottom" align="end" sideOffset={6} data-testid="rail-new-menu">
          {items.map((item) => (
            <DropdownMenu.Item key={item.label} className={cn(MENU_ITEM_CLASS, "gap-2.5 py-2")} onSelect={item.onSelect}>
              <span aria-hidden className="flex h-7 w-7 shrink-0 items-center justify-center">{item.face}</span>
              <span className="min-w-0">
                <span className="block text-[12.5px] font-medium leading-4 text-fg">{item.label}</span>
                <span className="block text-[11px] leading-4 text-muted-fg/70">{item.hint}</span>
              </span>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function ProjectlessSidebar({
  standalone,
  unreadMachines,
  onRetryMachines,
  rows,
  pinnedIds,
  loading,
  query,
  onQueryChange,
  selectedId,
  multiSelectedIds = EMPTY_IDS,
  onRowClick,
  onRowContextMenu,
  menuOpenId = null,
  renamingId = null,
  onRenameCommit,
  onRenameCancel,
  showArchived = false,
  onToggleArchived,
  selectionToolbar,
  onListKeyDown,
  onNewChat,
  onNewBot,
  railTop,
  onBack,
  mobileListOpen,
}: {
  standalone: boolean;
  /** Machines whose chats could not be read; the rail says nothing about the others. */
  unreadMachines: readonly UnreadMachine[];
  onRetryMachines: () => void;
  /** The chats, in the order drawn. */
  rows: readonly PersonalChatRow[];
  pinnedIds: ReadonlyMap<string, number>;
  loading: boolean;
  query: string;
  onQueryChange: (value: string) => void;
  /** The row open in the pane. */
  selectedId: string | null;
  /** Rows picked with shift / cmd / ctrl-click, for the bulk actions. */
  multiSelectedIds?: ReadonlySet<string>;
  /** Every row click, with its modifier keys: the page decides open vs. select. */
  onRowClick: (id: string, event: ReactMouseEvent) => void;
  /** Right-click, or the row's ⋯ button; the position is where the menu opens. */
  onRowContextMenu?: (id: string, position: { x: number; y: number }) => void;
  /** The row whose menu is open, for the ⋯ button's expanded state. */
  menuOpenId?: string | null;
  /** The row being renamed in place. */
  renamingId?: string | null;
  /** Save a new title; an empty one cancels. */
  onRenameCommit?: (id: string, title: string) => void;
  onRenameCancel?: () => void;
  /** The rail lists archived chats instead of live ones. */
  showArchived?: boolean;
  onToggleArchived?: () => void;
  /** The bulk-action bar, shown while rows are multi-selected. */
  selectionToolbar?: ReactNode;
  /** Keys pressed while focus is on a row (arrows, Delete, Escape, select all). */
  onListKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onNewChat: () => void;
  /**
   * The Scouts tab: "+" offers a new scout beside a new chat, the search
   * names both, and `railTop` (the scouts) is a section above the chats.
   */
  onNewBot?: () => void;
  railTop?: RailTop;
  onBack: () => void;
  mobileListOpen: boolean;
}) {
  const searchLabel = showArchived ? "Search archived chats" : railTop ? `Search ${BRAND.BOTS_NOUN} and chats` : "Search chats";
  const chats = (
    <>
      {loading ? <div className="flex justify-center py-10 text-muted-fg/35"><SpinnerGap size={17} className="animate-spin" /></div> : null}
      {!loading && rows.length === 0 ? (
        <p className="px-2 py-1 font-sans text-[11px] leading-5 text-muted-fg/55">
          {query.trim() ? "No chats match." : showArchived ? "No archived chats." : "No chats yet. Start with anything on your mind."}
        </p>
      ) : null}
      <div className="space-y-px">
        {rows.map((session) => (
          <ChatRailRow
            key={session.rowId}
            session={session}
            active={session.rowId === selectedId}
            picked={multiSelectedIds.has(session.rowId)}
            pinned={pinnedIds.has(session.rowId)}
            renaming={renamingId === session.rowId}
            menuOpen={menuOpenId === session.rowId}
            onRowClick={onRowClick}
            onRowContextMenu={onRowContextMenu}
            onRenameCommit={onRenameCommit}
            onRenameCancel={onRenameCancel}
          />
        ))}
      </div>
    </>
  );
  const unreadNames = unreadMachines.map((machine) => (machine.name === THIS_MACHINE_NAME ? "this computer" : machine.name)).join(", ");
  return (
    <aside className={cn(
      "ade-chat-scene-plane relative w-[286px] shrink-0 border-r border-fg/[0.06] bg-black/[0.12]",
      "max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:z-40 max-md:w-[min(88vw,320px)] max-md:shadow-2xl",
      !mobileListOpen && "max-md:hidden",
    )}>
      <div aria-hidden className="pointer-events-none absolute inset-0 hidden max-md:block" style={{ background: "var(--color-bg)" }} />
      <div className="relative z-10 flex h-full min-h-0 flex-col">
        <div className="flex items-center gap-1.5 px-3 py-2.5">
          {standalone ? (
            <button type="button" onClick={onBack} className={RAIL_ICON_BUTTON} aria-label="Back to home">
              <House size={15} />
            </button>
          ) : null}
          <div className="relative min-w-0 flex-1">
            <MagnifyingGlass size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-fg/55" />
            <input
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder={showArchived ? searchLabel : "Search"}
              aria-label={searchLabel}
              className="h-8 w-full rounded-[var(--radius-md)] border border-transparent bg-fg/[0.05] pl-8 pr-2 font-sans text-[12px] text-fg outline-none transition-colors placeholder:text-muted-fg/55 focus:border-fg/20"
            />
          </div>
          {onToggleArchived ? (
            <button
              type="button"
              onClick={onToggleArchived}
              aria-pressed={showArchived}
              aria-label={showArchived ? "Back to chats" : "Show archived chats"}
              title={showArchived ? "Back to chats" : "Archived chats"}
              className={cn(RAIL_ICON_BUTTON, showArchived && "!bg-[var(--kit-active)] !text-fg")}
            >
              <Archive size={15} />
            </button>
          ) : null}
          {onNewBot ? <NewMenu onNewBot={onNewBot} onNewChat={onNewChat} /> : (
            <button type="button" className={cn(RAIL_ICON_BUTTON, "text-fg/80")} onClick={onNewChat} aria-label="New chat" title="New chat" data-testid="rail-new-button">
              <Plus size={15} />
            </button>
          )}
        </div>
        {selectionToolbar}
        <RailSections
          showAll={Boolean(query.trim())}
          sections={[
            ...(railTop && !showArchived ? [{ id: "scouts", label: BRAND.BOTS_TAB_LABEL, aside: railTop.count, children: railTop.list }] : []),
            {
              id: showArchived ? "archived" : "chats",
              label: showArchived ? "Archived chats" : "Chats",
              aside: rows.length ? <RailCount value={rows.length} /> : null,
              onKeyDown: onListKeyDown,
              children: chats,
            },
          ]}
        />
        {unreadMachines.length ? (
          <div
            role="status"
            className="flex items-center gap-2 border-t border-fg/[0.06] px-3 py-2 font-sans text-[11px] text-muted-fg/80"
            title={unreadMachines.map((machine) => `${machine.name}: ${machine.message ?? "its chats could not be read"}`).join("\n")}
          >
            <WarningCircle size={13} aria-hidden className="shrink-0 text-warning" />
            <span className="min-w-0 flex-1 truncate">{`Can't load chats from ${unreadNames}`}</span>
            <button type="button" className="shrink-0 rounded px-1 text-fg/80 hover:bg-fg/[0.06] hover:text-fg" onClick={onRetryMachines}>Retry</button>
          </div>
        ) : null}
      </div>
    </aside>
  );
}
