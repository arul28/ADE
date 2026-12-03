import { useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { AppWindow, Globe, Monitor } from "@phosphor-icons/react";
import type { AgentChatRemoteWorkUse } from "../../../shared/types/chat";
import type { WorkSidebarTab } from "../../state/appStore";
import {
  liveSessionToolUse,
  sessionToolUseKey,
  type SessionToolUse,
  type SessionToolUseTurn,
} from "../../../shared/sessionToolUse";
import { remoteWorkUseKey } from "../../../shared/chatRemoteWork";
import { BRAND } from "../../../shared/brand";
import { AnchoredMenu } from "../ui/AnchoredMenu";
import { PaneTooltip } from "../ui/PaneTooltip";
import { cn } from "../ui/cn";
import { MENU_ITEM_CLASS, MENU_MIN_WIDTH_CLASS, MENU_SCROLL_CLASS, MENU_SURFACE_CLASS } from "../ui/paneMenuTokens";
import { WORK_HEADER_ICON_BUTTON_CLASS } from "../work/WorkHeaderPaneToggles";
import { RemoteWorkMachine } from "../chat/RemoteWorkMarks";
import { CloudIphoneSheet, useCloudIphoneSheetAnchor } from "../app/CloudIphoneSheet";
import { useCloudPhoneMarkOnScreen } from "../../state/cloudPhoneLive";
import { useTabCopyPin } from "../../state/repositoryScope";
import { workToolDefinition } from "./workTools";
import { BrandMark, osBrandForPlatform } from "./workToolBrandMarks";
import { CloudIphoneMark, IosSimulatorMark } from "./workToolTileMarks";

/**
 * The tools a session uses now, as small marks: on its Work row, in the chat
 * header and in the CLI session header. One record says it
 * (`TerminalSessionSummary.toolUse`, `shared/sessionToolUse.ts`), kept by the
 * brain that runs the session, so a row of another machine's chat shows that
 * chat's tools, and two chats in one lane show only their own.
 *
 * The marks keep one order (`liveSessionToolUse`), so a mark never moves when
 * another comes or goes. The liveness rule is applied again here with the
 * row's own turn state: a turn that ends darkens its marks with no new read.
 */

/** What the marks read of a session: its record and its turn. */
export type SessionToolUseMarksSession = SessionToolUseTurn & {
  id: string;
  title?: string | null;
  toolUse?: readonly SessionToolUse[] | null;
  /** A chat's other-machine work: a machine mark's commands, in the header. */
  remoteWork?: readonly AgentChatRemoteWorkUse[] | null;
};

/** Marks shown on a row before the rest fold into "+N". */
const ROW_MARKS = 3;
const HEADER_MARKS = 5;
const ROW_MARK_SIZE = 13;

/** The tools pane tab a mark opens. */
function toolTab(use: SessionToolUse): WorkSidebarTab | null {
  switch (use.tool) {
    case "ios-simulator": return "ios";
    case "android-emulator": return "android";
    case "desktop": return use.desktopKind === "windows" ? "windows-desktop" : "mac-desktop";
    case "app-control": return "app-control";
    case "browser": return "browser";
    default: return null;
  }
}

function toolName(use: SessionToolUse): string {
  switch (use.tool) {
    case "ios-simulator": return "iOS Simulator";
    case "android-emulator": return "Android emulator";
    case "desktop": return use.desktopKind === "windows" ? "Windows desktop" : use.desktopKind === "linux" ? "Linux desktop" : "Mac desktop";
    case "app-control": return "App Control";
    case "browser": return "Browser";
    case "cloud-iphone": return `${BRAND.CLOUD_NAME} iPhone`;
    case "machine": return use.machineName ?? "Another machine";
  }
}

/**
 * The tool, then what it is on: "iOS Simulator · iPhone 17 Pro",
 * "Browser · Studio Mac", "Studio Mac" (work on another machine).
 */
export function sessionToolUseLabel(use: SessionToolUse): string {
  if (use.tool === "machine") return toolName(use);
  const parts = [toolName(use)];
  if (use.target?.trim()) parts.push(use.target.trim());
  if (use.machineKey) parts.push(use.machineName ?? "another machine");
  return parts.join(" · ");
}

/**
 * A mark's glyph: the same in the row, the headers and the "+N" menu. A tool
 * that is a brand shows that brand's real mark (`workToolBrandMarks.tsx`, as
 * the tools pane does): Apple for a Mac, Android, Windows, Tux; the iOS
 * Simulator is the device picker's iPhone carrying the Apple mark, and the
 * cloud iPhone a phone with a cloud badge (`workToolTileMarks.tsx`). ADE's own
 * tools use the tools pane's duotone icons in their tool colour.
 * `plain` (the header) draws a monochrome mark and ADE's icons in the text
 * colour, as the header's other buttons are.
 */
export function ToolGlyph({ use, size, plain }: { use: SessionToolUse; size: number; plain: boolean }) {
  const tab = toolTab(use);
  const toolColor = !plain && tab ? workToolDefinition(tab)?.color : undefined;
  switch (use.tool) {
    case "ios-simulator": return <IosSimulatorMark size={size} />;
    case "android-emulator": return <BrandMark brand="android" size={size} />;
    case "desktop":
      return <BrandMark brand={use.desktopKind === "windows" ? "windows" : use.desktopKind === "linux" ? "linux" : "apple"} size={size} />;
    case "app-control": return <AppWindow size={size} weight="duotone" aria-hidden className="shrink-0" style={toolColor ? { color: toolColor } : undefined} />;
    case "browser": return <Globe size={size} weight="duotone" aria-hidden className="shrink-0" style={toolColor ? { color: toolColor } : undefined} />;
    case "cloud-iphone": return <CloudIphoneMark size={size} badgeClassName={plain ? undefined : "text-sky-400"} />;
    case "machine": {
      const os = osBrandForPlatform(use.machinePlatform);
      return os ? <BrandMark brand={os} size={size} /> : <Monitor size={size} weight="duotone" aria-hidden className="shrink-0" />;
    }
  }
}

/**
 * The marks drawn and the ones folded into "+N". Folds only when it saves
 * room ("+1" in place of one mark saves none). The cloud iPhone is never
 * folded: its mark is where the phone is stopped (the top bar hides it while
 * the mark shows), so it takes the last drawn seat, in its own order.
 */
function foldMarks(uses: readonly SessionToolUse[], cap: number): { shown: readonly SessionToolUse[]; folded: readonly SessionToolUse[] } {
  if (uses.length <= cap) return { shown: uses, folded: [] };
  const phone = uses.find((use) => use.tool === "cloud-iphone");
  const seats = uses.filter((use) => use !== phone).slice(0, phone ? cap - 2 : cap - 1);
  const shown = phone ? uses.filter((use) => use === phone || seats.includes(use)) : seats;
  return { shown, folded: uses.filter((use) => !shown.includes(use)) };
}

/** Keeps a click on a mark inside a row from selecting the row. */
const stop = (event: SyntheticEvent) => event.stopPropagation();

export function SessionToolUseMarks({
  session,
  variant,
  machineName = null,
  onOpenTool,
}: {
  session: SessionToolUseMarksSession | null | undefined;
  variant: "row" | "header";
  /** The machine the session runs on, for the cloud iPhone's "In use by". */
  machineName?: string | null;
  /** Header only: opens a tool in the tools pane. */
  onOpenTool?: (tab: WorkSidebarTab) => void;
}) {
  const uses = liveSessionToolUse(session?.toolUse, session ?? {});
  const header = variant === "header";
  const cap = header ? HEADER_MARKS : ROW_MARKS;
  const { shown, folded } = foldMarks(uses, cap);
  if (!session || !uses.length) return null;
  const inUseBy = session.title ? `${session.title}${machineName ? ` (${machineName})` : ""}` : machineName;
  return (
    <span
      data-testid="session-tool-use-marks"
      data-variant={variant}
      className={cn("inline-flex shrink-0 items-center", header ? "gap-0.5" : "gap-1.5 text-fg/90")}
    >
      {shown.map((use) => (
        <ToolUseMark
          key={sessionToolUseKey(use)}
          use={use}
          header={header}
          inUseBy={inUseBy}
          remoteWork={session.remoteWork ?? null}
          onOpenTool={onOpenTool}
        />
      ))}
      {folded.length && header ? (
        <FoldedHeaderMarks folded={folded} remoteWork={session.remoteWork ?? null} onOpenTool={onOpenTool} />
      ) : folded.length ? (
        <PaneTooltip label={folded.map(sessionToolUseLabel).join(", ")} className="shrink-0 items-center">
          <span
            role="img"
            aria-label={folded.map(sessionToolUseLabel).join(", ")}
            data-session-tool-use-more={folded.length}
            className="inline-flex shrink-0 items-center rounded px-0.5 text-[11px] font-semibold leading-4 tabular-nums text-muted-fg"
          >
            +{folded.length}
          </span>
        </PaneTooltip>
      ) : null}
    </span>
  );
}

function ToolUseMark({
  use,
  header,
  inUseBy,
  remoteWork,
  onOpenTool,
}: {
  use: SessionToolUse;
  header: boolean;
  inUseBy: string | null;
  remoteWork: readonly AgentChatRemoteWorkUse[] | null;
  onOpenTool?: (tab: WorkSidebarTab) => void;
}) {
  const label = sessionToolUseLabel(use);
  // The row's line-1 icon size (the provider logo, the lane), so a mark reads as one of them.
  const size = header ? 16 : ROW_MARK_SIZE;
  const glyph = <ToolGlyph use={use} size={size} plain={header} />;
  const data = { "data-session-tool-use": use.tool, "data-session-tool-use-held": use.held ? "true" : "false" };
  if (use.tool === "cloud-iphone") return <CloudIphoneMarkButton label={label} glyph={glyph} header={header} inUseBy={inUseBy} data={data} />;
  if (header && use.tool === "machine") {
    const entries = (remoteWork ?? []).filter((entry) => entry.machineKey === use.machineKey);
    if (entries.length) return <MachineMark label={label} glyph={glyph} entries={entries} data={data} />;
  }
  const tab = toolTab(use);
  if (header && tab && onOpenTool) {
    return (
      <button type="button" {...data} className={WORK_HEADER_ICON_BUTTON_CLASS} title={label} aria-label={label} onClick={() => onOpenTool(tab)}>
        {glyph}
      </button>
    );
  }
  return (
    <PaneTooltip label={label} className="shrink-0 items-center">
      <span role="img" aria-label={label} {...data} className={header ? WORK_HEADER_ICON_BUTTON_CLASS : "inline-flex shrink-0 items-center"}>
        {glyph}
      </span>
    </PaneTooltip>
  );
}

/**
 * The header's "+N": a menu with each folded mark's own action, so a fold
 * never takes one away: a tool opens in the tools pane, a machine lists its
 * commands with Stop.
 */
function FoldedHeaderMarks({
  folded,
  remoteWork,
  onOpenTool,
}: {
  folded: readonly SessionToolUse[];
  remoteWork: readonly AgentChatRemoteWorkUse[] | null;
  onOpenTool?: (tab: WorkSidebarTab) => void;
}) {
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const label = folded.map(sessionToolUseLabel).join(", ");
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        data-session-tool-use-more={folded.length}
        className={cn(WORK_HEADER_ICON_BUTTON_CLASS, "w-auto px-1 text-[11px] font-semibold tabular-nums")}
        title={label}
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        +{folded.length}
      </button>
      <AnchoredMenu open={open} anchorRef={anchorRef} onClose={() => setOpen(false)} placement="bottom-end" remeasureKey={folded.length}>
        <div className={cn(MENU_SURFACE_CLASS, MENU_MIN_WIDTH_CLASS, MENU_SCROLL_CLASS, "max-w-[340px]")} role="menu">
          {folded.map((use) => {
            const machineEntries = use.tool === "machine" ? (remoteWork ?? []).filter((entry) => entry.machineKey === use.machineKey) : [];
            if (machineEntries.length) {
              return machineEntries.map((entry) => <RemoteWorkMachine key={remoteWorkUseKey(entry)} use={entry} active={open} />);
            }
            const tab = toolTab(use);
            const glyph = <ToolGlyph use={use} size={14} plain={false} />;
            return tab && onOpenTool ? (
              <button
                key={sessionToolUseKey(use)}
                type="button"
                role="menuitem"
                className={MENU_ITEM_CLASS}
                onClick={() => {
                  setOpen(false);
                  onOpenTool(tab);
                }}
              >
                {glyph}
                <span className="min-w-0 flex-1 truncate">{sessionToolUseLabel(use)}</span>
              </button>
            ) : (
              <div key={sessionToolUseKey(use)} className={cn(MENU_ITEM_CLASS, "cursor-default")}>
                {glyph}
                <span className="min-w-0 flex-1 truncate">{sessionToolUseLabel(use)}</span>
              </div>
            );
          })}
        </div>
      </AnchoredMenu>
    </>
  );
}

/** A machine mark in the header: a click lists the commands there, each with Stop. */
function MachineMark({
  label,
  glyph,
  entries,
  data,
}: {
  label: string;
  glyph: ReactNode;
  entries: readonly AgentChatRemoteWorkUse[];
  data: Record<`data-${string}`, string>;
}) {
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        {...data}
        className={WORK_HEADER_ICON_BUTTON_CLASS}
        title={label}
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {glyph}
      </button>
      <AnchoredMenu open={open} anchorRef={anchorRef} onClose={() => setOpen(false)} placement="bottom-end" remeasureKey={entries.length}>
        <div className={cn(MENU_SURFACE_CLASS, MENU_MIN_WIDTH_CLASS, MENU_SCROLL_CLASS, "max-w-[340px]")} role="menu">
          {entries.map((entry) => <RemoteWorkMachine key={remoteWorkUseKey(entry)} use={entry} active={open} />)}
        </div>
      </AnchoredMenu>
    </>
  );
}

/**
 * The cloud iPhone's mark: a click opens the phone's sheet (state, price,
 * Keep on, Stop) and says which session uses it. While one is on screen the
 * top bar hides its own phone button.
 */
function CloudIphoneMarkButton({
  label,
  glyph,
  header,
  inUseBy,
  data,
}: {
  label: string;
  glyph: ReactNode;
  header: boolean;
  inUseBy: string | null;
  data: Record<`data-${string}`, string>;
}) {
  // The phone is the account's: any brain answers for it, so the tab's machine reads and stops it.
  const pin = useTabCopyPin();
  const sheet = useCloudIphoneSheetAnchor();
  useCloudPhoneMarkOnScreen(sheet.buttonRef);
  const handlers = useMemo(() => ({ onPointerDown: stop, onMouseDown: stop, onKeyDown: stop }), []);
  return (
    <>
      <button
        ref={sheet.buttonRef}
        type="button"
        {...data}
        {...handlers}
        className={header ? WORK_HEADER_ICON_BUTTON_CLASS : "inline-flex shrink-0 items-center rounded-sm hover:opacity-80"}
        title={label}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={sheet.open}
        onClick={(event) => {
          event.stopPropagation();
          sheet.toggle();
        }}
      >
        {glyph}
      </button>
      {sheet.pos ? (
        // The sheet is portalled, but its events still bubble through the row: keep them out of it.
        <span className="contents" onClick={stop} {...handlers}>
          <CloudIphoneSheet pos={sheet.pos} pin={pin} inUseBy={inUseBy} onClose={sheet.close} />
        </span>
      ) : null}
    </>
  );
}
