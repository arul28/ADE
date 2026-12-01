import { useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { AndroidLogo, DeviceMobile, Monitor, WindowsLogo } from "@phosphor-icons/react";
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
import { AppleLogo } from "../ui/appleIcons";
import { AnchoredMenu } from "../ui/AnchoredMenu";
import { PaneTooltip } from "../ui/PaneTooltip";
import { cn } from "../ui/cn";
import { MENU_ITEM_CLASS, MENU_MIN_WIDTH_CLASS, MENU_SCROLL_CLASS, MENU_SURFACE_CLASS } from "../ui/paneMenuTokens";
import { WORK_HEADER_ICON_BUTTON_CLASS } from "../work/WorkHeaderPaneToggles";
import { MachinePlatformLogo } from "../remoteTargets/MachineIdentity";
import { RemoteWorkMachine } from "../chat/RemoteWorkMarks";
import { CloudIphoneSheet, useCloudIphoneSheetAnchor } from "../app/CloudIphoneSheet";
import { useCloudPhoneMarkOnScreen } from "../../state/cloudPhoneLive";
import { useTabCopyPin } from "../../state/repositoryScope";
import { workToolDefinition } from "./workTools";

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
    case "ios-simulator": return "the iOS Simulator";
    case "android-emulator": return "the Android emulator";
    case "desktop": return use.desktopKind === "windows" ? "the Windows desktop" : use.desktopKind === "linux" ? "the Linux desktop" : "the Mac desktop";
    case "app-control": return "App Control";
    case "browser": return "the browser";
    case "cloud-iphone": return `the ${BRAND.CLOUD_NAME} iPhone`;
    case "machine": return use.machineName ?? "another machine";
  }
}

/** "Using the iOS Simulator on Studio Mac", "Working on Studio Mac". */
export function sessionToolUseLabel(use: SessionToolUse): string {
  if (use.tool === "machine") return `Working on ${toolName(use)}`;
  const where = use.machineKey ? ` on ${use.machineName ?? "another machine"}` : "";
  return `Using ${toolName(use)}${where}`;
}

function ToolGlyph({ use, size, tinted }: { use: SessionToolUse; size: number; tinted: boolean }) {
  const tab = toolTab(use);
  const color = tinted && tab ? workToolDefinition(tab)?.color : undefined;
  const style = color ? { color } : undefined;
  const weight = size > 12 ? "bold" : "regular";
  switch (use.tool) {
    case "ios-simulator": return <AppleLogo size={size} aria-hidden className="shrink-0" style={style} />;
    case "android-emulator": return <AndroidLogo size={size} weight="fill" aria-hidden className="shrink-0" style={style} />;
    case "desktop": {
      const Icon = use.desktopKind === "windows" ? WindowsLogo : Monitor;
      return <Icon size={size} weight={weight} aria-hidden className="shrink-0" style={style} />;
    }
    case "app-control":
    case "browser": {
      const Icon = tab ? workToolDefinition(tab)?.icon : null;
      return Icon ? <Icon size={size} weight={weight} aria-hidden className="shrink-0" style={style} /> : null;
    }
    case "cloud-iphone":
      return <DeviceMobile size={size} weight={weight} aria-hidden className={cn("shrink-0", tinted && "text-sky-400")} />;
    case "machine":
      return (
        <span className={cn("inline-flex shrink-0", tinted && "text-muted-fg/80")}>
          <MachinePlatformLogo platform={use.machinePlatform} size={size} weight="bold" fallback />
        </span>
      );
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
      className={cn("inline-flex shrink-0 items-center", header ? "gap-0.5" : "gap-1")}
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
            className="inline-flex shrink-0 items-center rounded px-0.5 text-[9.5px] font-semibold leading-[14px] tabular-nums text-muted-fg/80"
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
  const size = header ? 16 : 11;
  const glyph = <ToolGlyph use={use} size={size} tinted={!header} />;
  const data = { "data-session-tool-use": use.tool, "data-session-tool-use-held": use.held ? "true" : "false" };
  if (use.tool === "cloud-iphone") return <CloudIphoneMark label={label} glyph={glyph} header={header} inUseBy={inUseBy} data={data} />;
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
            const glyph = <ToolGlyph use={use} size={12} tinted />;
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
function CloudIphoneMark({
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
