import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  CaretDown,
  CaretRight,
  ChatCircleText,
  CircleDashed,
  Clock,
  CopySimple,
  Images,
  LinkSimple,
  ListChecks,
  Pause,
  Play,
  Square,
  Terminal,
  TerminalWindow,
  TreeStructure,
  X,
  type Icon,
} from "@phosphor-icons/react";
import { cn } from "../ui/cn";
import { formatDurationMs, formatSubagentDurationMs, sentenceCase } from "../../lib/format";
import type { ChatScheduledWorkSnapshot, ChatSubagentSnapshot } from "./chatExecutionSummary";
import { subagentTreeDepth } from "./chatExecutionSummary";
import { annotateSubagentTree, shouldAutoCollapseFinishedSubtree } from "../../../shared/chatSubagentTree";
import { resourceLinkCopyPaths } from "../../../shared/claudeAgentSdkFields";
import { ChatTaskListView } from "./ChatTaskListCard";
import { chatTaskListProgress, deriveChatTaskList, type ChatTaskListSnapshot } from "../../../shared/chatTaskList";
import type { PaneSectionKey } from "../../../shared/chatSubagents";
import {
  BACKGROUND_ACTIVE_CAP,
  SCHEDULE_ACTIVE_CAP,
  SUBAGENTS_ACTIVE_CAP,
  capPaneSectionItems,
  groupPaneSectionItems,
  isBackgroundShellCommand,
  isEarlierSubagentSnapshot,
  subagentAgentKey,
  subagentModelAttribution,
  subagentSummaryPlainText,
} from "../../../shared/chatSubagents";
import {
  backgroundCommandCwd,
  backgroundCommandLabel,
  isEarlierBackgroundItem,
  isEarlierScheduleItem,
  isFiredOneShotWakeup,
  scheduledNextFireLabel,
} from "../../../shared/chatScheduledWork";
import type {
  AgentChatEventEnvelope,
  AgentChatSessionStatus,
} from "../../../shared/types";
import { chatGoalIsLive } from "../../../shared/chatGoals";
import type { SubagentCapability } from "../../../shared/subagentCapabilities";
import { BottomDrawerSection } from "./BottomDrawerSection";
import { GoalCard, type GoalCardProps } from "./GoalCard";
import { ChatSubagentGlyph, chatSubagentColor, chatSubagentDisplayName } from "./chatSubagentIdentity";
import { selfHealBackgroundSnapshots } from "./chatPaneSelfHeal";
import { navigateToSpawnedChat } from "./spawnNavigation";
import { requestChatActionsPane } from "./chatActionsPaneRequests";
import { useChatRuntimeScope } from "./ChatRuntimeScope";
import { useChatSubagentRows } from "./chatSubagentRoster";
import { ChatShellsSection, ChatTerminalsReadNotice } from "./ChatShellsSection";
import type { ChatReadFailure } from "./chatMachinePin";
import { TerminalWatchRow } from "./ChatTerminalWatches";
import type { TerminalWatchSummary } from "../../../shared/terminalWatch";
import type { OpenProjectBinding, TerminalSessionSummary } from "../../../shared/types";
import { ChatWorkflowActiveCard, workflowRunTaskIds } from "./ChatWorkflowActiveCard";
import type { ChatWorkflowScriptPlan } from "../../../shared/chatWorkflowScript";
import { redactCommandLine } from "../../../shared/secretRedaction";
import { subscribeToTicker } from "../../lib/ticker";

const PANE_UI_STORAGE_PREFIX = "ade.chat.paneUi.v1";
const PANE_CLEARED_STORAGE_PREFIX = "ade.chat.paneCleared.v1";
const PANE_STORAGE_ENTRY_CAP = 100;

type PaneUiStorageState = {
  collapsed: Partial<Record<PaneSectionKey, boolean>>;
  earlier: Partial<Record<Extract<PaneSectionKey, "subagents" | "background" | "schedule">, boolean>>;
};

type PaneClearedStorageState = Record<Extract<PaneSectionKey, "subagents" | "background" | "schedule">, string[]>;

type PaneStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const EMPTY_PANE_UI_STATE: PaneUiStorageState = { collapsed: {}, earlier: {} };
const EMPTY_PANE_CLEARED_STATE: PaneClearedStorageState = { subagents: [], background: [], schedule: [] };
const PANE_SECTION_KEYS: PaneSectionKey[] = ["progress", "tasks", "subagents", "shells", "background", "schedule"];
const PANE_EARLIER_SECTION_KEYS = ["subagents", "background", "schedule"] as const;

function subagentIdentity(snapshot: ChatSubagentSnapshot): string {
  return snapshot.agentId?.trim() || snapshot.taskId;
}

function isSyntheticWorkflowAgent(snapshot: ChatSubagentSnapshot): boolean {
  return snapshot.taskType === "subagent"
    && snapshot.parentToolUseId == null
    && /::a\d+$/.test(snapshot.taskId);
}

export function chatPaneUiStorageKey(sessionId: string): string {
  return `${PANE_UI_STORAGE_PREFIX}:${sessionId}`;
}

export function chatPaneClearedStorageKey(sessionId: string): string {
  return `${PANE_CLEARED_STORAGE_PREFIX}:${sessionId}`;
}

function booleanMap<T extends string>(value: unknown, keys: readonly T[]): Partial<Record<T, boolean>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const result: Partial<Record<T, boolean>> = {};
  for (const key of keys) {
    if (typeof record[key] === "boolean") result[key] = record[key] as boolean;
  }
  return result;
}

export function parseChatPaneUiState(raw: string | null): PaneUiStorageState {
  if (!raw) return EMPTY_PANE_UI_STATE;
  try {
    const parsed = JSON.parse(raw) as { collapsed?: unknown; earlier?: unknown };
    return {
      collapsed: booleanMap(parsed.collapsed, PANE_SECTION_KEYS),
      earlier: booleanMap(parsed.earlier, PANE_EARLIER_SECTION_KEYS),
    };
  } catch {
    return EMPTY_PANE_UI_STATE;
  }
}

export function parseChatPaneClearedState(raw: string | null): PaneClearedStorageState {
  if (!raw) return EMPTY_PANE_CLEARED_STATE;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Object.fromEntries(PANE_EARLIER_SECTION_KEYS.map((section) => [
      section,
      Array.isArray(parsed[section])
        ? [...new Set(parsed[section].filter((id): id is string => typeof id === "string" && id.length > 0))]
        : [],
    ])) as PaneClearedStorageState;
  } catch {
    return EMPTY_PANE_CLEARED_STATE;
  }
}

export function cleanupChatPaneStorage(storage: PaneStorage): void {
  for (const prefix of [PANE_UI_STORAGE_PREFIX, PANE_CLEARED_STORAGE_PREFIX]) {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(`${prefix}:`)) keys.push(key);
    }
    for (const key of keys.slice(0, Math.max(0, keys.length - PANE_STORAGE_ENTRY_CAP))) {
      storage.removeItem(key);
    }
  }
}

function readPaneUiState(sessionId?: string | null): PaneUiStorageState {
  if (!sessionId || typeof window === "undefined") return EMPTY_PANE_UI_STATE;
  try {
    return parseChatPaneUiState(window.localStorage.getItem(chatPaneUiStorageKey(sessionId)));
  } catch {
    return EMPTY_PANE_UI_STATE;
  }
}

function readPaneClearedState(sessionId?: string | null): PaneClearedStorageState {
  if (!sessionId || typeof window === "undefined") return EMPTY_PANE_CLEARED_STATE;
  try {
    return parseChatPaneClearedState(window.localStorage.getItem(chatPaneClearedStorageKey(sessionId)));
  } catch {
    return EMPTY_PANE_CLEARED_STATE;
  }
}

function paneSectionHint(args: {
  activeCount: number;
  runningCount?: number;
  failedCount?: number;
  needsYouCount?: number;
}): string {
  const parts = [
    args.runningCount ? `${args.runningCount} running` : null,
    args.needsYouCount ? `${args.needsYouCount} ${args.needsYouCount === 1 ? "needs" : "need"} you` : null,
    args.failedCount ? `${args.failedCount} failed` : null,
  ].filter((part): part is string => Boolean(part));
  return parts.length ? parts.join(" · ") : `${args.activeCount}`;
}

/**
 * Shows `full` when it fits its box, else `compact`; the full text stays in
 * the tooltip. Used for section counts, so the section title never shrinks.
 */
function FitText({ full, compact }: { full: string; compact: string }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const node = ref.current;
    const box = node?.parentElement;
    if (!node || !box) return;
    const measure = () => setFits(node.scrollWidth <= box.clientWidth + 0.5);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [full]);
  return (
    <>
      {/* Measured off-screen copy of the full text. */}
      <span ref={ref} aria-hidden className="pointer-events-none invisible absolute whitespace-nowrap">{full}</span>
      <span className="whitespace-nowrap" title={fits ? undefined : full}>{fits ? full : compact}</span>
    </>
  );
}

/** Short words for a tight header: "5 running · 1 needs you · 2 failed" → "5 run · 1 you · 2 fail". */
const COMPACT_PANE_WORD: Record<string, string> = {
  running: "run",
  "needs you": "you",
  "need you": "you",
  failed: "fail",
  stopped: "stop",
  done: "done",
  scheduled: "sched",
};

function compactPaneHint(parts: Array<{ count: number; text: string }>): { full: string; compact: string } {
  const shown = parts.filter((part) => part.count > 0);
  const full = shown.map((part) => `${part.count} ${part.text}`).join(" · ");
  if (shown.length < 2) return { full, compact: full };
  return { full, compact: shown.map((part) => `${part.count} ${COMPACT_PANE_WORD[part.text] ?? part.text}`).join(" · ") };
}

/*
 * One shared 1s clock for every live timer in the pane. A row subscribes only
 * while it is running; the clock runs only while someone subscribes. It rides
 * the renderer's one-second ticker (`lib/ticker.ts`), so the pane's timers
 * change in the same frame as every other live label, not in one of their own.
 */
const paneClockListeners = new Set<() => void>();
let paneClockNow = Date.now();
let paneClockTimer: (() => void) | null = null;

function subscribePaneClock(listener: () => void): () => void {
  paneClockListeners.add(listener);
  if (paneClockTimer === null) {
    paneClockNow = Date.now();
    paneClockTimer = subscribeToTicker(1000, () => {
      paneClockNow = Date.now();
      for (const notify of paneClockListeners) notify();
    });
  }
  return () => {
    paneClockListeners.delete(listener);
    if (paneClockListeners.size === 0 && paneClockTimer !== null) {
      paneClockTimer();
      paneClockTimer = null;
    }
  };
}

const noopUnsubscribe = () => {};

/** While no clock runs, read the wall time to the second, so a row that just
 * started is not timed against a stale tick (and repeat reads stay equal). */
function readPaneClock(): number {
  if (paneClockTimer === null) paneClockNow = Math.floor(Date.now() / 1000) * 1000;
  return paneClockNow;
}

/** Now, ticking each second while `live`; a frozen read otherwise. */
function usePaneClock(live: boolean): number {
  const subscribe = useCallback(
    (listener: () => void) => (live ? subscribePaneClock(listener) : noopUnsubscribe),
    [live],
  );
  return useSyncExternalStore(subscribe, () => (live ? readPaneClock() : 0), () => 0) || Date.now();
}

type GlyphCategory = "subagent" | "background";

/* ── Section header — sentence case, paper-section feel ── */

type SectionTone = "subagent" | "shells" | "background" | "workflow" | "scheduled" | "proof" | "sources" | "neutral";

/** Each section's icon, drawn left of its label in the section's color. */
const SECTION_ICON: Record<SectionTone, { Icon: Icon; className: string }> = {
  subagent: { Icon: TreeStructure, className: "text-[color:var(--color-accent,#A78BFA)]/80" },
  shells: { Icon: Terminal, className: "text-cyan-300/75" },
  background: { Icon: TerminalWindow, className: "text-cyan-300/75" },
  workflow: { Icon: ListChecks, className: "text-amber-300/75" },
  scheduled: { Icon: Clock, className: "text-sky-300/75" },
  proof: { Icon: Images, className: "text-emerald-300/75" },
  sources: { Icon: LinkSimple, className: "text-indigo-300/80" },
  neutral: { Icon: CircleDashed, className: "text-fg/40" },
};

function SectionIcon({ tone }: { tone: SectionTone }) {
  const { Icon: Glyph, className } = SECTION_ICON[tone];
  return <Glyph aria-hidden size={12} weight="bold" className={cn("shrink-0", className)} />;
}

/**
 * The chat-actions drawer's one section header: a dot, an uppercase label, an
 * optional count and collapse arrow. Proof and Sources use it too, so every
 * section of the drawer reads the same.
 */
export function SectionHeader({
  label,
  hint,
  action,
  tone = "neutral",
  emphasized = false,
  sticky = false,
  collapsible = false,
  collapsed = false,
  onToggle,
}: {
  label: string;
  hint?: ReactNode;
  action?: ReactNode;
  tone?: SectionTone;
  emphasized?: boolean;
  sticky?: boolean;
  collapsible?: boolean;
  collapsed?: boolean;
  onToggle?: () => void;
}) {
  const wrapperClass = cn(
    "flex items-center justify-between px-3.5",
    emphasized ? "pb-1.5 pt-3" : "pb-1 pt-2.5",
    // A stuck head fades the row scrolling under it instead of slicing it.
    sticky && "sticky top-0 z-[5] bg-[color:var(--work-sidebar-bg,#161618)] after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-1.5 after:bg-gradient-to-b after:from-[color:var(--work-sidebar-bg,#161618)] after:to-transparent after:content-['']",
  );
  if (collapsible) {
    return (
      <div className={wrapperClass}>
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center text-left"
          onClick={onToggle}
          aria-expanded={!collapsed}
        >
          <span
            className={cn(
              "flex shrink-0 items-center gap-1.5 font-sans uppercase tracking-[0.06em] text-fg/45",
              emphasized ? "text-[10.5px] font-medium" : "text-[10px] font-medium",
            )}
          >
            <span aria-hidden className="shrink-0 text-fg/35">
              {collapsed ? <CaretRight size={10} weight="bold" /> : <CaretDown size={10} weight="bold" />}
            </span>
            <SectionIcon tone={tone} />
            <span className="whitespace-nowrap">{label}</span>
          </span>
          {hint ? (
            <span className="relative ml-2 flex min-w-0 flex-1 justify-end overflow-hidden font-sans text-[10.5px] tabular-nums text-fg/45">
              {hint}
            </span>
          ) : null}
        </button>
        {action ? <span className="ml-1.5 flex items-center gap-1.5">{action}</span> : null}
      </div>
    );
  }
  return (
    <div className={wrapperClass}>
      <span
        className={cn(
          "flex items-center gap-1.5 font-sans uppercase tracking-[0.06em] text-fg/45",
          emphasized ? "text-[10.5px] font-medium" : "text-[10px] font-medium",
        )}
      >
        <SectionIcon tone={tone} />
        {label}
      </span>
      <span className="flex items-center gap-1.5">
        {hint ? (
          <span className="font-sans text-[10.5px] tabular-nums text-fg/45">
            {hint}
          </span>
        ) : null}
        {action}
      </span>
    </div>
  );
}

function SectionDisclosure({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: 0.18, ease: [0.4, 0, 0.2, 1] }}
          className="overflow-hidden"
        >
          {children}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

function EarlierToggle({
  count,
  clearedCount,
  expanded,
  onToggle,
}: {
  count: number;
  clearedCount: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1 text-left font-sans text-[10.5px] text-fg/40 transition-colors hover:text-fg/60"
    >
      <span aria-hidden>{expanded ? <CaretDown size={10} weight="bold" /> : <CaretRight size={10} weight="bold" />}</span>
      <span className="whitespace-nowrap">Done ({count}){clearedCount ? ` · ${clearedCount} hidden` : ""}</span>
    </button>
  );
}

function ShowAllButton({ hiddenLabel, onClick }: { hiddenLabel: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mx-2 flex w-[calc(100%-1rem)] items-center rounded-md px-2 py-1 text-left font-sans text-[10.5px] text-fg/40 transition-colors hover:bg-fg/[0.035] hover:text-fg/60"
    >
      Show all ({hiddenLabel})
    </button>
  );
}

function PaneTextAction({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="whitespace-nowrap rounded px-1.5 py-0.5 font-sans text-[10.5px] text-fg/55 transition-colors hover:bg-fg/[0.06] hover:text-fg/85"
    >
      {children}
    </button>
  );
}

type ScalablePaneSectionKey = keyof PaneClearedStorageState;

function PaneScalableSection<T>({
  sectionKey, label, hint, tone, cap, groups, capped, paneUi, sticky, extraHeaderAction,
  idOf, renderActiveRow, renderEarlierRow, onToggleCollapsed, onToggleEarlier,
  onClear, onRestore, onShowAll, showAll, hasPrecedingSection, showAllLabel,
  animateActiveRows = true, animateEarlierRows = false, keepEmptyActiveList = true,
  subagentTaskIdOf,
}: {
  sectionKey: ScalablePaneSectionKey;
  label: string;
  hint: ReactNode;
  tone: SectionTone;
  cap: number;
  groups: { active: T[]; earlier: T[]; clearedCount: number };
  capped: { visible: T[]; hiddenCount: number };
  paneUi: PaneUiStorageState;
  sticky: boolean;
  extraHeaderAction?: ReactNode;
  idOf: (item: T) => string;
  renderActiveRow: (item: T) => ReactNode;
  renderEarlierRow: (item: T) => ReactNode;
  onToggleCollapsed: () => void;
  onToggleEarlier: () => void;
  onClear: (ids: string[]) => void;
  onRestore: () => void;
  onShowAll: () => void;
  showAll: boolean;
  hasPrecedingSection: boolean;
  showAllLabel?: string;
  animateActiveRows?: boolean;
  animateEarlierRows?: boolean;
  keepEmptyActiveList?: boolean;
  subagentTaskIdOf?: (item: T) => string;
}) {
  const allClear = groups.active.length === 0 && groups.earlier.length === 0 && groups.clearedCount > 0;
  const earlierExpanded = paneUi.earlier[sectionKey] === true;
  // Opening "Completed (N)" keeps the live rows where they are and shows the
  // first finished row: the region scrolls only as far as it must to bring
  // it on screen (not at all when it already fits). The list itself is
  // capped and scrolls inside.
  const earlierListRef = useRef<HTMLDivElement | null>(null);
  const prevEarlierExpandedRef = useRef(earlierExpanded);
  useEffect(() => {
    const opened = earlierExpanded && !prevEarlierExpandedRef.current;
    prevEarlierExpandedRef.current = earlierExpanded;
    if (!opened) return;
    const timer = window.setTimeout(() => {
      const list = earlierListRef.current;
      let scroller = list?.parentElement ?? null;
      while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 1
        && /(auto|scroll)/.test(window.getComputedStyle(scroller).overflowY))) {
        scroller = scroller.parentElement;
      }
      if (!list || !scroller) return;
      // Rects are in zoomed pixels (the app can set a UI zoom); scrollTop is not.
      const scrollerRect = scroller.getBoundingClientRect();
      const zoom = scroller.offsetHeight > 0 ? scrollerRect.height / scroller.offsetHeight : 1;
      const listTop = (list.getBoundingClientRect().top - scrollerRect.top) / (zoom || 1);
      // One finished row is enough to show the list opened; more would push
      // live rows out of view on a short pane.
      const wanted = listTop + Math.min(list.offsetHeight, 32);
      const overflow = wanted - scroller.clientHeight;
      if (overflow > 0) scroller.scrollTo({ top: scroller.scrollTop + overflow });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [earlierExpanded]);
  // Nothing live, only finished rows: the section folds to its header line
  // ("Subagents · 3 done"), and the header opens the finished list itself, so
  // an idle section never spends a second line on "Completed (N)".
  const onlyEarlier = groups.active.length === 0 && groups.earlier.length > 0;
  const collapsible = onlyEarlier || groups.earlier.length > 0 || groups.active.length > cap;
  const collapsed = onlyEarlier ? !earlierExpanded : collapsible && paneUi.collapsed[sectionKey] === true;
  const clearAction = groups.earlier.length > 0 ? (
    <PaneTextAction onClick={() => onClear(groups.earlier.map(idOf))}>Clear</PaneTextAction>
  ) : null;
  const sectionAction = allClear || (onlyEarlier && groups.clearedCount > 0 && !earlierExpanded) ? (
    <PaneTextAction onClick={onRestore}>Restore ({groups.clearedCount})</PaneTextAction>
  ) : onlyEarlier && earlierExpanded ? clearAction : null;
  const renderRows = (items: T[], renderRow: (item: T) => ReactNode, animated: boolean) => {
    const rows = items.map((item) => animated ? (
      <motion.div
        key={idOf(item)}
        data-subagent-task-id={subagentTaskIdOf?.(item)}
        initial={{ height: 0, opacity: 0 }}
        animate={{ height: "auto", opacity: 1 }}
        exit={{ height: 0, opacity: 0 }}
        transition={{ duration: 0.18, ease: [0.4, 0, 0.2, 1] }}
        className="overflow-hidden"
      >
        {renderRow(item)}
      </motion.div>
    ) : <Fragment key={idOf(item)}>{renderRow(item)}</Fragment>);
    return animated ? <AnimatePresence initial={false}>{rows}</AnimatePresence> : rows;
  };

  return (
    <section
      data-pane-section={sectionKey}
      data-pane-section-folded={onlyEarlier && !earlierExpanded ? "" : undefined}
      className={cn(collapsed ? "pb-1.5" : "pb-3", hasPrecedingSection && "border-t border-fg/[0.04]")}
    >
      <SectionHeader
        label={label}
        hint={allClear ? "all clear" : onlyEarlier ? `${groups.earlier.length} done` : hint}
        tone={tone}
        emphasized
        sticky={sticky}
        collapsible={collapsible}
        collapsed={collapsed}
        onToggle={onlyEarlier ? onToggleEarlier : onToggleCollapsed}
        action={extraHeaderAction === undefined ? sectionAction : <>{sectionAction}{extraHeaderAction}</>}
      />
      {onlyEarlier ? (
        <SectionDisclosure open={earlierExpanded}>
          <div className="space-y-px px-2 pb-1">
            {renderRows(groups.earlier, renderEarlierRow, animateEarlierRows)}
          </div>
          {groups.clearedCount > 0 ? (
            <div className="px-4 pb-1"><PaneTextAction onClick={onRestore}>Restore ({groups.clearedCount})</PaneTextAction></div>
          ) : null}
        </SectionDisclosure>
      ) : (
      <SectionDisclosure open={!collapsed}>
        {allClear ? <div className="px-4 pb-2 text-[11px] text-fg/35">{label} · all clear</div> : null}
        {keepEmptyActiveList || capped.visible.length > 0 ? (
          <div className="space-y-px px-2 pb-1">
            {renderRows(capped.visible, renderActiveRow, animateActiveRows)}
          </div>
        ) : null}
        {!showAll && capped.hiddenCount > 0 ? (
          <ShowAllButton hiddenLabel={showAllLabel ?? `${capped.hiddenCount}`} onClick={onShowAll} />
        ) : null}
        {groups.earlier.length > 0 || groups.clearedCount > 0 ? (
          <div className="px-2 pt-0.5">
            <div className="flex items-center rounded-md transition-colors hover:bg-fg/[0.035]">
              <EarlierToggle count={groups.earlier.length} clearedCount={groups.clearedCount} expanded={earlierExpanded} onToggle={onToggleEarlier} />
              {earlierExpanded && clearAction ? (
                <span className="shrink-0 pl-1.5 pr-1">{clearAction}</span>
              ) : null}
            </div>
            <SectionDisclosure open={earlierExpanded}>
              {/* Capped and scrolled on its own, so opening a long finished
                  list never pushes the live rows above it out of view. */}
              <div
                ref={earlierListRef}
                data-pane-earlier-list=""
                className="max-h-[120px] space-y-px overflow-y-auto overscroll-contain pb-1 [mask-image:linear-gradient(to_bottom,black_calc(100%-14px),transparent)]"
              >
                {renderRows(groups.earlier, renderEarlierRow, animateEarlierRows)}
              </div>
              {groups.clearedCount > 0 ? (
                <div className="px-2 pb-1"><PaneTextAction onClick={onRestore}>Restore ({groups.clearedCount})</PaneTextAction></div>
              ) : null}
            </SectionDisclosure>
          </div>
        ) : null}
      </SectionDisclosure>
      )}
    </section>
  );
}

/* ── Row ──
 *
 * Codex-style compact list row: per-agent identicon glyph on the left, name,
 * then status + elapsed time on the right. No card chrome, no saturated fill —
 * the row hugs its content with only a faint hover wash. Selection is a subtle
 * violet ring/tint, nothing more.
 */

const STATUS_LABEL: Record<ChatSubagentSnapshot["status"], string> = {
  running: "running",
  completed: "done",
  failed: "failed",
  stopped: "stopped",
};

// Elapsed-time chip for the right rail — duration only (no tool/token noise),
// so the compact row stays scannable.
function elapsedText(snapshot: ChatSubagentSnapshot, nowMs?: number): string | null {
  const elapsedStartAt = snapshot.elapsedStartAt === null
    ? null
    : snapshot.elapsedStartAt ?? snapshot.startedAt;
  if (snapshot.status === "running" && !elapsedStartAt) return null;
  const startedAt = Date.parse(elapsedStartAt ?? "");
  const updatedAt = Date.parse(snapshot.updatedAt);
  const liveElapsedMs = snapshot.status === "running" && Number.isFinite(startedAt) && typeof nowMs === "number"
    ? Math.max(0, nowMs - startedAt)
    : null;
  const elapsedMs = liveElapsedMs
    ?? snapshot.usage?.durationMs
    ?? Math.max(0, updatedAt - startedAt);
  if (snapshot.status === "running") {
    const formatted = formatDurationMs(elapsedMs);
    return formatted === "--" ? null : formatted;
  }
  return formatSubagentDurationMs(elapsedMs);
}

// A runtime can emit more than one *kind* of subagent (Claude surfaces five via
// `taskType`). They all live in one list; a small chip discriminates the
// non-default kinds so the consolidation stays legible. `subagent` (the default)
// and `background` (its own section) get no chip. Workflow runs prefer their
// workflow name, which the row renders separately.
function kindBadge(snapshot: ChatSubagentSnapshot): string | null {
  if (snapshot.workflowName) return null; // workflowName chip covers this row
  switch (snapshot.taskType) {
    case "local_workflow":
      return "workflow";
    case "cron":
      return "scheduled";
    case "other":
      return "task";
    default:
      return null;
  }
}

const SCHEDULE_STATUS_LABEL: Record<ChatScheduledWorkSnapshot["status"], string> = {
  scheduled: "scheduled",
  paused: "paused",
  running: "running",
  fired: "fired",
  missed: "missed",
  completed: "done",
  cancelled: "cancelled",
  failed: "failed",
  stopped: "stopped",
};

function scheduledKindLabel(kind: ChatScheduledWorkSnapshot["kind"]): string {
  switch (kind) {
    case "wakeup":
      return "wakeup";
    case "cron":
      return "cron";
    case "loop":
      return "loop";
    case "remote_trigger":
      return "trigger";
    case "background_task":
      return "background";
  }
}

function scheduledDetail(snapshot: ChatScheduledWorkSnapshot): string | null {
  const parts = [
    snapshot.cron ? snapshot.cron : null,
    snapshot.reason ? snapshot.reason : null,
    snapshot.summary ? snapshot.summary : null,
  ].filter((part): part is string => Boolean(part));
  return parts.length ? parts.join(" · ") : null;
}

function formatScheduleClock(value: string | null | undefined): string | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(timestamp));
}

function ScheduledWorkRow({
  snapshot,
  schedulesPaused = false,
  onCancel,
  onStop,
}: {
  snapshot: ChatScheduledWorkSnapshot;
  schedulesPaused?: boolean;
  onCancel?: () => void;
  onStop?: () => void;
}) {
  const isPaused = schedulesPaused || snapshot.status === "paused";
  const isActive = snapshot.status === "running" || snapshot.status === "fired";
  const isProblem = snapshot.status === "failed" || snapshot.status === "missed";
  const isMuted = snapshot.status === "completed" || snapshot.status === "cancelled" || snapshot.status === "stopped";
  const detail = scheduledDetail(snapshot);
  const prompt = snapshot.prompt?.trim();
  // Relative next-fire label for cron/wakeup rows (e.g. "next in 3h · 9:00 AM").
  // Recomputed on a 30s tick so the countdown stays roughly fresh without churn.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (snapshot.kind !== "cron" && snapshot.kind !== "wakeup") return;
    if (isMuted) return;
    const intervalId = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(intervalId);
  }, [snapshot.kind, isMuted]);
  const nextFire = isMuted ? null : scheduledNextFireLabel(snapshot, nowMs);
  const lastRun = snapshot.kind === "cron" ? formatScheduleClock(snapshot.lastRunAt) : null;
  // One complete time beats two cut ones: the next run when there is one,
  // else when it last ran.
  const timing = [nextFire ? null : lastRun ? `last ran ${lastRun}` : null, nextFire]
    .filter((part): part is string => Boolean(part))
    .join(" · ");

  return (
    <div
      data-paused={isPaused || undefined}
      className={cn(
        "group min-h-[42px] rounded-md px-2 py-1.5",
        "transition-colors duration-150 hover:bg-fg/[0.035]",
        isPaused && "opacity-45",
      )}
      title={prompt || detail || snapshot.title}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          aria-hidden
          className={cn(
            "h-2 w-2 shrink-0 rounded-full",
            isActive && "bg-sky-300/75 motion-safe:ade-glow-pulse",
            isProblem && "bg-rose-300/80",
            isMuted && "bg-fg/25",
            !isActive && !isProblem && !isMuted && "bg-sky-300/55",
          )}
        />
        <span
          className={cn(
            "min-w-0 flex-1 truncate font-sans text-[12.5px] leading-5",
            isActive && "text-sky-100/90",
            isProblem && "text-rose-200/85",
            isMuted && "text-fg/45",
            isPaused && "text-fg/45",
            !isActive && !isProblem && !isMuted && "text-fg/70",
          )}
        >
          {snapshot.title}
        </span>
        <span
          className={cn(
            "shrink-0 whitespace-nowrap font-sans text-[10.5px] tabular-nums",
            isActive && "text-sky-300/75",
            isProblem && "text-rose-300/75",
            isMuted && "text-fg/35",
            !isActive && !isProblem && !isMuted && "text-fg/45",
          )}
        >
          {/* "scheduled" is every row's resting state under a Schedule
              head; say only what differs from it. */}
          {isPaused ? "paused" : snapshot.status === "scheduled" ? (
            <span className="sr-only">scheduled</span>
          ) : SCHEDULE_STATUS_LABEL[snapshot.status]}
        </span>
        {onCancel && snapshot.cancellable === true && !isMuted ? (
          <button
            type="button"
            onClick={onCancel}
            aria-label={`Cancel ${snapshot.title}`}
            title={snapshot.kind === "cron" ? "Cancel through Claude CronDelete" : "Cancel scheduled work"}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-fg/25 opacity-0 transition-all hover:bg-fg/[0.06] hover:text-rose-200/80 group-hover:opacity-100 focus-visible:opacity-100"
          >
            <X aria-hidden size={11} weight="bold" />
          </button>
        ) : null}
        {onStop && isActive && snapshot.sourceTaskId ? (
          <button
            type="button"
            onClick={onStop}
            aria-label={`Stop ${snapshot.title}`}
            title="Stop this background task"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-fg/25 opacity-0 transition-all hover:bg-rose-500/10 hover:text-rose-200/80 group-hover:opacity-100 focus-visible:opacity-100"
          >
            <Square aria-hidden size={10} weight="fill" />
          </button>
        ) : null}
      </div>
      {/* The kind leads the detail line, so the title keeps the full width. */}
      <div className="min-w-0 truncate pl-3.5 font-sans text-[10.5px] leading-4 text-fg/38">
        <span className="text-fg/50">{scheduledKindLabel(snapshot.kind)}</span>
        {detail || prompt ? ` · ${detail ?? prompt}` : null}
      </div>
      {timing ? (
        <div className="min-w-0 truncate pl-3.5 font-sans text-[10px] leading-4 text-sky-300/45">
          {timing}
        </div>
      ) : null}
    </div>
  );
}

function ScheduleHistoryRow({ snapshot }: { snapshot: ChatScheduledWorkSnapshot }) {
  const firedAt = formatScheduleClock(
    snapshot.firedAt ?? snapshot.lastRunAt ?? snapshot.updatedAt,
  );
  const parts = [
    `✓ ${snapshot.title}`,
    firedAt ? `fired ${firedAt}` : "fired",
    snapshot.late ? "late" : null,
  ].filter((part): part is string => Boolean(part));

  return (
    <div
      className="min-w-0 truncate rounded-md px-2 py-1.5 font-sans text-[11px] leading-5 text-fg/45"
      title={snapshot.prompt?.trim() || snapshot.reason?.trim() || snapshot.title}
    >
      {parts.join(" · ")}
    </div>
  );
}

// Duration between two ISO timestamps, formatted compactly (or null).
function backgroundDurationLabel(snapshot: ChatScheduledWorkSnapshot, nowMs?: number): string | null {
  const start = Date.parse(snapshot.createdAt);
  const isRunning = snapshot.status === "running" || snapshot.status === "fired";
  const end = isRunning && typeof nowMs === "number" ? nowMs : Date.parse(snapshot.updatedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  if (isRunning) {
    const formatted = formatDurationMs(end - start);
    return formatted === "--" ? null : formatted;
  }
  return formatSubagentDurationMs(end - start);
}

/**
 * Background command row: `$ <smart label>` + status. Expands (click) to reveal
 * the full original command in monospace, prefixed by a dim cwd chip when the
 * command carries a leading `cd <path> &&`. Terminal rows render their final
 * state (the backend now guarantees terminal events arrive).
 */
function BackgroundCommandRow({
  snapshot,
  onStop,
}: {
  snapshot: ChatScheduledWorkSnapshot;
  onStop?: (snapshot: ChatScheduledWorkSnapshot) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  // Masked before the label cuts it: a background command can carry a key.
  const rawCommand = redactCommandLine((snapshot.title || snapshot.prompt || snapshot.summary || "").trim());
  const label = backgroundCommandLabel(rawCommand) || rawCommand || "Background command";
  const cwd = backgroundCommandCwd(rawCommand);
  const isRunning = snapshot.status === "running" || snapshot.status === "fired";
  const nowMs = usePaneClock(isRunning);
  const duration = backgroundDurationLabel(snapshot, nowMs);
  const isProblem = snapshot.status === "failed" || snapshot.status === "missed";
  const isMuted = snapshot.status === "completed" || snapshot.status === "cancelled" || snapshot.status === "stopped";

  return (
    <div className="rounded-md transition-colors duration-150 hover:bg-fg/[0.035]">
      <div className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-1 pr-1">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1.5 px-2 py-1.5 text-left"
        title={rawCommand || label}
      >
        <span aria-hidden className="shrink-0 text-fg/30">
          {expanded ? <CaretDown size={11} weight="bold" /> : <CaretRight size={11} weight="bold" />}
        </span>
        <span className="flex min-w-0 items-center gap-1.5">
          <span aria-hidden className="shrink-0 font-mono text-[11px] text-cyan-300/55">$</span>
          <span className="min-w-0 truncate font-mono text-[11.5px] leading-5 text-fg/70">{label}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 font-sans text-[10.5px] tabular-nums">
          <span
            className={cn(
              "whitespace-nowrap tracking-[0.01em]",
              isRunning && "text-cyan-300/70",
              isProblem && "text-rose-300/70",
              isMuted && "text-fg/35",
              !isRunning && !isProblem && !isMuted && "text-fg/45",
            )}
          >
            {SCHEDULE_STATUS_LABEL[snapshot.status]}
          </span>
          <span className="min-w-[38px] whitespace-nowrap text-right font-mono text-[10px] text-fg/35">{duration ?? ""}</span>
        </span>
      </button>
      {isRunning && onStop ? (
        <button
          type="button"
          aria-label="Stop background command"
          title="Stop background command"
          onClick={() => onStop(snapshot)}
          className="flex h-7 w-7 items-center justify-center rounded-md text-fg/45 transition-colors hover:bg-rose-500/10 hover:text-rose-200/90"
        >
          <Square aria-hidden size={10} weight="fill" />
        </button>
      ) : null}
      </div>
      <AnimatePresence initial={false}>
        {expanded ? (
          <motion.div
            key="bg-command-details"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.18, ease: [0.4, 0, 0.2, 1] }}
            className="overflow-hidden"
          >
            <div className="mx-2 mb-1 mt-0.5 space-y-1 rounded-md bg-fg/[0.025] px-2.5 py-2">
              {cwd ? (
                <span className="inline-block rounded-sm bg-fg/[0.05] px-1.5 py-px font-mono text-[10px] text-fg/45">
                  {cwd}
                </span>
              ) : null}
              <div className="whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-fg/60">
                {rawCommand || label}
              </div>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function SubagentRow({
  snapshot,
  selected,
  category,
  expanded,
  probing,
  canViewFullTranscript,
  onClick,
  depth = 0,
  treePrefix = "",
  collapsedDescendantCount = 0,
  onToggleCollapsedSubtree,
  spawnedChatTitle = null,
  needsYou = false,
  sessionModelLabel = null,
  onStop,
  stopsSpawnedChat = false,
  onMessage,
}: {
  snapshot: ChatSubagentSnapshot;
  selected: boolean;
  category: GlyphCategory;
  expanded: boolean;
  /** Nesting depth (parentAgentId chain); indents the row one level per ancestor. */
  depth?: number;
  /** Connector-glyph prefix such as `│  └ `. Empty for roots. */
  treePrefix?: string;
  collapsedDescendantCount?: number;
  onToggleCollapsedSubtree?: () => void;
  /** True while we're checking whether this agent has a pullable transcript. */
  probing: boolean;
  /** Whether this runtime can surface a full child transcript (drives the
   * drawer's "transcript not ready yet" vs "live details only" footer). */
  canViewFullTranscript: boolean;
  /** Live title of the spawned child chat this row navigates to, when resolved.
   * Non-null marks this as a spawned-chat row (navigates on click). */
  spawnedChatTitle?: string | null;
  /** The spawned chat behind this row is waiting on the user. */
  needsYou?: boolean;
  /** Parent session model label used only when the envelope has no model. */
  sessionModelLabel?: string | null;
  onClick: () => void;
  onStop?: (snapshot: ChatSubagentSnapshot) => void;
  /** `onStop` also stops a spawned child session (a CLI parent's pane). */
  stopsSpawnedChat?: boolean;
  /** Message this running subagent; resolves null on delivery, else the reason. */
  onMessage?: (snapshot: ChatSubagentSnapshot, text: string) => Promise<string | null>;
}) {
  const isSpawnedChat = snapshot.childSessionId != null;
  // Spawned-chat rows read as the chat they open: prefer the resolved live
  // session title, then the snapshot description ("Codex Chat") — never the bare
  // agentType ("codex"), which becomes the small chip instead.
  const name = isSpawnedChat
    ? (spawnedChatTitle?.trim() || snapshot.description?.trim() || chatSubagentDisplayName(snapshot))
    : chatSubagentDisplayName(snapshot);
  // Spawned-chat rows surface the runtime as the small chip (reusing the
  // kindBadge chip idiom); other rows keep their taskType kind chip.
  const kindLabel = isSpawnedChat ? (snapshot.agentType?.trim() || null) : kindBadge(snapshot);
  const modelAttribution = subagentModelAttribution({
    snapshotModel: snapshot.model,
    sessionModelLabel,
    reasoningEffort: snapshot.reasoningEffort,
  });
  const color = chatSubagentColor(snapshot.agentId ?? snapshot.taskId);
  const isRunning = snapshot.status === "running";
  const isCompleted = snapshot.status === "completed";
  const isStopped = snapshot.status === "stopped";
  const isFailed = snapshot.status === "failed";
  const [filesOpen, setFilesOpen] = useState(false);
  const canMessage = isRunning && onMessage != null && !isSpawnedChat && !isSyntheticWorkflowAgent(snapshot);
  const [messageOpen, setMessageOpen] = useState(false);
  const [messageDraft, setMessageDraft] = useState("");
  const [messageSending, setMessageSending] = useState(false);
  const [messageError, setMessageError] = useState<string | null>(null);
  const sendMessage = useCallback(async () => {
    const text = messageDraft.trim();
    if (!text || !onMessage || messageSending) return;
    setMessageSending(true);
    setMessageError(null);
    try {
      const refusal = await onMessage(snapshot, text);
      if (refusal) {
        setMessageError(refusal);
      } else {
        setMessageDraft("");
        setMessageOpen(false);
      }
    } finally {
      setMessageSending(false);
    }
  }, [messageDraft, messageSending, onMessage, snapshot]);
  const nowMs = usePaneClock(isRunning);
  const time = elapsedText(snapshot, nowMs);
  const statusLabel = needsYou ? "needs you" : STATUS_LABEL[snapshot.status];
  const runningLabelTint = category === "background"
    ? "text-cyan-100/90"
    : "text-[color:var(--color-accent-bright,#C4B5FD)]";

  // Tiny "what we know" facts for the inline drawer (agents without a pullable
  // transcript) — token usage + last tool, nothing heavy.
  const totalTokens = snapshot.usage?.totalTokens;
  const toolUses = snapshot.usage?.toolUses;
  const costUsd = snapshot.usage?.costUsd;
  const lastTool = snapshot.lastToolName?.trim();
  // Latest progress/result text (e.g. Cursor's task `text`, OpenCode's diff
  // summary) — shown only when it adds something beyond the description.
  // Reports are markdown; the drawer shows them as plain prose, clamped.
  const summaryRaw = subagentSummaryPlainText(snapshot.finalSummary ?? snapshot.summary);
  const summaryText = summaryRaw && summaryRaw !== snapshot.description?.trim() ? summaryRaw : null;
  const filePaths = resourceLinkCopyPaths(snapshot.resourceLinks ?? []);
  const copyFilePaths = useCallback(() => {
    if (!filePaths.length || typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(filePaths.join("\n"));
  }, [filePaths]);

  return (
    <div>
      <div className="flex w-full items-stretch">
        {treePrefix || depth > 0 ? (
          <span aria-hidden className="shrink-0 self-center pl-2 font-mono text-[11px] leading-none text-fg/30 whitespace-pre">
            {treePrefix || `${"  ".repeat(Math.max(0, depth - 1))}└ `}
          </span>
        ) : null}
        {collapsedDescendantCount > 0 && onToggleCollapsedSubtree ? (
          <button
            type="button"
            title="Show nested agents"
            aria-label="Show nested agents"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onToggleCollapsedSubtree();
            }}
            className="shrink-0 self-center rounded-sm px-0.5 text-fg/40 hover:text-fg/70"
          >
            <CaretRight size={10} weight="bold" />
          </button>
        ) : null}
      <button
        type="button"
        onClick={onClick}
        title={isSpawnedChat ? "Open the spawned chat" : (snapshot.description || "View subagent details")}
        data-selected={selected || undefined}
        className={cn(
          "group relative flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 py-1 text-left",
          "transition-colors duration-150",
          "hover:bg-fg/[0.04]",
          (selected || expanded)
            && "bg-[color:color-mix(in_srgb,var(--color-accent)_10%,transparent)] ring-1 ring-inset ring-[color:color-mix(in_srgb,var(--color-accent)_30%,transparent)]",
        )}
      >
        <ChatSubagentGlyph id={snapshot.agentId ?? snapshot.taskId} color={color} status={snapshot.status} needsYou={needsYou} emphasis />

        <span
          className={cn(
            "min-w-0 flex-1 truncate font-sans text-[12.5px] leading-5",
            isRunning && runningLabelTint,
            isFailed && "text-rose-200/85",
            isCompleted && "text-fg/55",
            isStopped && "text-fg/45",
            !isRunning && !isFailed && !isCompleted && !isStopped && "text-fg/75",
          )}
        >
          {name}
          {snapshot.background ? (
            <span className="ml-1.5 rounded-sm bg-cyan-300/[0.1] px-1 py-px font-sans text-[10px] font-medium text-cyan-200/70">
              Background
            </span>
          ) : null}
          {snapshot.workflowName ? (
            <span className="ml-1.5 font-sans text-[11px] tracking-[0.01em] text-amber-300/55">
              {snapshot.workflowName}
            </span>
          ) : kindLabel ? (
            <span className="ml-1.5 rounded-sm bg-fg/[0.05] px-1 py-px font-sans text-[10px] font-medium text-fg/40">
              {sentenceCase(kindLabel)}
            </span>
          ) : null}
          {modelAttribution ? (
            <span className="ml-1.5 font-sans text-[11px] tracking-[0.01em] text-fg/45">
              {modelAttribution.label}
              {modelAttribution.effortLabel ? ` · ${modelAttribution.effortLabel}` : null}
              {modelAttribution.inherited ? (
                <span className="text-fg/28"> · inherited</span>
              ) : null}
            </span>
          ) : null}
        </span>

        {/* The title gets the width. Status lives on the glyph (spinning
            ring, amber ring, check / x badge); the cell on the right is the
            time alone, right-aligned in a fixed mono column and tinted by
            state. The word is in the tooltip and for screen readers. A
            spawned chat's "open ›" takes the cell's place on hover. */}
        {probing ? (
          <span
            aria-hidden
            className="h-3 w-3 shrink-0 animate-spin rounded-full border border-fg/20 border-t-fg/55 [animation-duration:0.7s]"
          />
        ) : null}
        <span
          data-subagent-status={needsYou ? "needs_you" : snapshot.status}
          title={time ? `${statusLabel} · ${time}` : statusLabel}
          className="relative grid w-[46px] shrink-0 items-center justify-items-end font-sans text-[10.5px] tabular-nums"
        >
          <span
            className={cn(
              "col-start-1 row-start-1 whitespace-nowrap font-mono text-[10px]",
              needsYou
                ? "text-amber-300/85"
                : isFailed
                  ? "text-rose-300/80"
                  : isStopped
                    ? "text-amber-300/60"
                    : isRunning
                      ? (category === "background" ? "text-cyan-300/70" : "text-[color:var(--color-accent,#A78BFA)]/80")
                      : "text-fg/35",
              isSpawnedChat && "transition-opacity group-hover:opacity-0",
            )}
          >
            <span className="sr-only">{statusLabel} </span>
            {time ?? ""}
          </span>
          {isSpawnedChat ? (
            <span
              aria-hidden
              className="col-start-1 row-start-1 inline-flex items-center gap-0.5 whitespace-nowrap text-fg/50 opacity-0 transition-opacity group-hover:opacity-100"
            >
              open
              <CaretRight size={10} weight="bold" />
            </span>
          ) : null}
        </span>
      </button>
      {isRunning && onStop && (!isSpawnedChat || stopsSpawnedChat) && !isSyntheticWorkflowAgent(snapshot) ? (
        <button
          type="button"
          aria-label={`Stop ${name}`}
          title="Stop this subagent"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onStop(snapshot);
          }}
          className="mr-1 flex h-7 w-7 shrink-0 items-center justify-center self-center rounded-md text-fg/45 transition-colors hover:bg-rose-500/10 hover:text-rose-200/90"
        >
          <Square aria-hidden size={10} weight="fill" />
        </button>
      ) : null}
      {canMessage ? (
        <button
          type="button"
          aria-label={`Message ${name}`}
          aria-expanded={messageOpen}
          title="Send this subagent a message"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setMessageOpen((open) => !open);
            setMessageError(null);
          }}
          className={cn(
            "mr-1 flex h-7 w-7 shrink-0 items-center justify-center self-center rounded-md text-fg/45 transition-colors hover:bg-fg/[0.06] hover:text-fg/80",
            messageOpen && "bg-fg/[0.06] text-fg/80",
          )}
        >
          <ChatCircleText aria-hidden size={12} />
        </button>
      ) : null}
      </div>

      {canMessage && messageOpen ? (
        <form
          className="mx-2 mb-1 flex flex-col gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            void sendMessage();
          }}
        >
          <div className="flex items-center gap-1.5">
            <input
              autoFocus
              value={messageDraft}
              disabled={messageSending}
              onChange={(event) => setMessageDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  setMessageOpen(false);
                }
              }}
              placeholder={`Message ${name}`}
              aria-label={`Message to ${name}`}
              className="min-w-0 flex-1 rounded-md border border-fg/10 bg-fg/[0.03] px-2 py-1 font-sans text-[12px] text-fg/85 placeholder:text-fg/35 focus:border-fg/25 focus:outline-none"
            />
            <button
              type="submit"
              disabled={messageSending || !messageDraft.trim()}
              className="shrink-0 rounded-md px-2 py-1 font-sans text-[11.5px] text-fg/70 hover:bg-fg/[0.06] hover:text-fg disabled:opacity-40"
            >
              {messageSending ? "Sending…" : "Send"}
            </button>
          </div>
          {messageError ? (
            <span className="font-sans text-[11px] text-rose-300/80">{messageError}</span>
          ) : null}
        </form>
      ) : null}

      {filePaths.length > 0 ? (
        <div className="mx-2 mb-1">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setFilesOpen((open) => !open)}
              className="inline-flex items-center gap-1 rounded-sm px-1 py-0.5 font-sans text-[11px] text-fg/50 hover:bg-fg/[0.04] hover:text-fg/70"
            >
              {filesOpen ? <CaretDown size={10} weight="bold" /> : <CaretRight size={10} weight="bold" />}
              {filePaths.length} file{filePaths.length === 1 ? "" : "s"} returned
            </button>
            <button
              type="button"
              onClick={copyFilePaths}
              title="Copy all paths"
              className="inline-flex items-center gap-0.5 rounded-sm px-1 py-0.5 font-sans text-[10.5px] text-fg/40 hover:bg-fg/[0.04] hover:text-fg/70"
            >
              <CopySimple size={11} />
              copy paths
            </button>
          </div>
          {filesOpen ? (
            <ul className="mt-0.5 space-y-0.5 pl-4 font-mono text-[10.5px] text-fg/45">
              {filePaths.map((path) => (
                <li key={path} className="truncate">{path}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {/* No pullable transcript → a tiny details drawer slides out beneath the
          row instead of taking over the chat with an empty page. */}
      <AnimatePresence initial={false}>
        {expanded ? (
          <motion.div
            key="details-drawer"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.18, ease: [0.4, 0, 0.2, 1] }}
            className="overflow-hidden"
          >
            <div className="mx-2 mb-1 mt-0.5 space-y-1 rounded-md bg-fg/[0.025] px-2.5 py-2 font-sans text-[10.5px] leading-4 text-fg/55">
              {snapshot.description ? (
                <div className="break-words text-fg/65">{snapshot.description}</div>
              ) : null}
              {summaryText ? (
                <div className="line-clamp-3 break-words text-fg/50" data-subagent-panel-summary>{summaryText}</div>
              ) : null}
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums text-fg/45">
                {typeof totalTokens === "number" && totalTokens > 0 ? <span>{totalTokens.toLocaleString()} tokens</span> : null}
                {typeof costUsd === "number" && Number.isFinite(costUsd) && costUsd > 0 ? <span>${costUsd < 0.1 ? costUsd.toFixed(4) : costUsd.toFixed(2)}</span> : null}
                {typeof toolUses === "number" && toolUses > 0 ? <span>{toolUses} tool{toolUses === 1 ? "" : "s"}</span> : null}
                {lastTool ? <span>last: {lastTool}</span> : null}
                {time ? <span>{time}</span> : null}
              </div>
              {/* Honest, runtime-aware footer: capable runtimes whose transcript
                  isn't ready yet say so (it can appear on a later poll); runtimes
                  that never expose a child transcript (e.g. Cursor) don't pretend
                  one is missing — the drawer above IS the detail. */}
              {canViewFullTranscript ? (
                <div className="text-fg/30">
                  {snapshot.status === "running" ? "Transcript not ready yet." : "No transcript recorded for this agent."}
                </div>
              ) : (
                <div className="text-fg/30">Live details only — this runtime doesn't expose a full transcript.</div>
              )}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/**
 * One attached shell in the actions pane: the same row vocabulary the Work list
 * uses (status glyph, title, elapsed), and the same two gestures — click opens
 * the shell in the Work tab, right-click (or the ⋯ button) raises the Work
 * list's own menu, host and handlers included.
 */
/* ── Main component ── */

export type SubagentSelection = {
  taskId: string;
  agentId: string | null;
  agentType: string | null;
  status: ChatSubagentSnapshot["status"];
  background: boolean;
};

export function ChatSubagentsPanel({
  sessionId,
  snapshots,
  events,
  onSelectSubagent,
  onClearSelectedSubagent,
  probeSubagentTranscript,
  resolveSpawnedChatTitle,
  capability = null,
  selectedTaskId,
  selectedChildSessionId = null,
  className,
  variant = "drawer",
  onClose,
  goalCard = null,
  taskList: taskListProp,
  scheduleItems = [],
  backgroundItems = [],
  schedulesPaused = false,
  onToggleSchedulesPaused,
  onCancelScheduledWork,
  onStopBackgroundTask,
  onStopSubagent,
  onMessageSubagent,
  onStopSpawnedChild,
  sessionModelLabel = null,
  runtimeAlive,
  childChatStatuses,
  waitingSubagentKeys,
  workflowPlans,
  shells = [],
  shellsPin = null,
  shellsLoadFailure = null,
  onRetryShells,
  terminalWatches = [],
  onStopTerminalWatch,
  terminalWatchesLoadFailure = null,
  onRetryTerminalWatches,
}: {
  sessionId?: string | null;
  snapshots: ChatSubagentSnapshot[];
  events: AgentChatEventEnvelope[];
  onSelectSubagent?: (selection: SubagentSelection) => void;
  onClearSelectedSubagent?: () => void;
  /** Probe (same fetch the takeover uses) for whether an agent has a pullable
   * transcript. Returns true → take over the chat; false → inline drawer. */
  probeSubagentTranscript?: (args: { taskId: string; agentId: string | null }) => Promise<boolean>;
  /** Resolve the live title of a spawned child chat by session id, so spawned-chat
   * rows show the chat's real title instead of the runtime name. Returns null when
   * the session isn't known (yet). */
  resolveSpawnedChatTitle?: (sessionId: string) => string | null;
  /** Per-runtime subagent capability — the single source of truth for whether a
   * subagent click can take over the chat (full transcript) or only opens the
   * inline drawer, and whether running agents take over immediately. Null →
   * treated as no transcript (drawer-only). See `shared/subagentCapabilities`. */
  capability?: SubagentCapability | null;
  selectedTaskId?: string | null;
  /**
   * The spawned chat on screen, when this roster is its parent's: that row
   * reads selected, and clicking it again goes back (`onClearSelectedSubagent`),
   * the same as a drilled-in runtime subagent.
   */
  selectedChildSessionId?: string | null;
  className?: string;
  variant?: "drawer" | "pane";
  onClose?: () => void;
  /**
   * The chat's goal card, built by the host from the provider's profile
   * (`GoalCard`); null for a provider with no goals. With no goal set, its
   * "Set a goal" row shows only when the drawer has something else to show.
   */
  goalCard?: GoalCardProps | null;
  /**
   * The chat's one task list (`shared/chatTaskList.ts`). The host derives it
   * once and passes it; when omitted the panel derives it from `events`.
   */
  taskList?: ChatTaskListSnapshot | null;
  /** Schedule kinds only (wakeup/cron/loop/remote_trigger) — background tasks live in `backgroundItems`. */
  scheduleItems?: ChatScheduledWorkSnapshot[];
  /** Background command tasks (kind background_task). */
  backgroundItems?: ChatScheduledWorkSnapshot[];
  /** Whether all durable schedules for this chat are currently paused. */
  schedulesPaused?: boolean;
  /** Pause or resume all durable schedules for this chat. */
  onToggleSchedulesPaused?: () => void;
  /** Cancel one durable schedule. Claude cron jobs are deleted through CronDelete. */
  onCancelScheduledWork?: (snapshot: ChatScheduledWorkSnapshot) => void;
  /** Stop a running Codex background terminal via `thread/backgroundTerminals/terminate`. */
  onStopBackgroundTask?: (snapshot: ChatScheduledWorkSnapshot) => void;
  onStopSubagent?: (snapshot: ChatSubagentSnapshot) => void;
  /**
   * Send a message to a running subagent (the provider profile's
   * `subagents.canMessage`). Resolves null when it was delivered, or the
   * reason it was not. Absent: the row offers no Message control.
   */
  onMessageSubagent?: (snapshot: ChatSubagentSnapshot, text: string) => Promise<string | null>;
  /**
   * Stop a spawned child session from its row. A chat's pane leaves that to the
   * child's own surface; a CLI parent's pane, which is where its children are
   * reached, offers it.
   */
  onStopSpawnedChild?: (childSessionId: string) => void;
  sessionModelLabel?: string | null;
  /**
   * Whether the host still holds a provider runtime for this chat. `false`
   * heals every "running" row in this pane; `undefined` (older host) heals
   * nothing. See `chatPaneSelfHeal.ts` — the SDK emits no terminal event for a
   * subagent or background task when the parent process exits, so without this
   * the pane reads "running" for as long as the chat is kept.
   */
  runtimeAlive?: boolean;
  /**
   * Chat-runtime status by spawned-chat session id, for rows that are ADE
   * chats: what self-heal reads to settle a row whose chat stopped. A child
   * this runtime has not loaded takes its state from the machine's sessions
   * (`useChatChildRoster`), which also give filing and "needs you".
   */
  childChatStatuses?: ReadonlyMap<string, AgentChatSessionStatus>;
  /**
   * Row keys (`subagentAgentKey`) of the provider-native subagents whose card
   * is open in this chat. Their rows read "needs you" like a waiting child chat.
   */
  waitingSubagentKeys?: ReadonlySet<string>;
  /**
   * Each dynamic workflow's declared script plan, keyed by workflow task id —
   * the phases a run's script names, shown in the workflow section when the
   * provider publishes no live `workflow_progress`.
   */
  workflowPlans?: ReadonlyMap<string, ChatWorkflowScriptPlan>;
  /**
   * Terminals attached to this chat, newest first. The Work list no longer
   * files these under their parent, so this section is where a chat's shells
   * live; each row opens one or raises the Work list's own context menu.
   */
  shells?: TerminalSessionSummary[];
  /** The chat's machine, for a shell row's open and menu requests. */
  shellsPin?: OpenProjectBinding | null;
  /** The shells read failed: state it with a retry, never an empty section. */
  shellsLoadFailure?: ChatReadFailure | null;
  onRetryShells?: () => void;
  /** The chat's live terminal watches (`ade terminal watch`), each with Stop. */
  terminalWatches?: TerminalWatchSummary[];
  onStopTerminalWatch?: (watch: TerminalWatchSummary) => void;
  /** The watch list could not be read from the chat's machine. */
  terminalWatchesLoadFailure?: ChatReadFailure | null;
  onRetryTerminalWatches?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [paneUi, setPaneUi] = useState<PaneUiStorageState>(() => readPaneUiState(sessionId));
  const [paneCleared, setPaneCleared] = useState<PaneClearedStorageState>(() => readPaneClearedState(sessionId));
  const [showAll, setShowAll] = useState<Partial<Record<PaneSectionKey, boolean>>>({});
  // Which agent's inline details drawer is open (agents with no transcript).
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  // Which agent we're currently probing for a transcript (shows a row spinner).
  const [probingTaskId, setProbingTaskId] = useState<string | null>(null);
  // Cached probe outcomes per task so repeat clicks are instant. Running agents
  // are never cached — their transcript can appear after a later poll.
  const [probeResults, setProbeResults] = useState<Record<string, boolean>>({});
  const paneScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setPaneUi(readPaneUiState(sessionId));
    setPaneCleared(readPaneClearedState(sessionId));
    setShowAll({});
  }, [sessionId]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      cleanupChatPaneStorage(window.localStorage);
    } catch {
      // Renderer storage is best-effort; disclosure remains available in memory.
    }
  }, []);

  const updatePaneUi = useCallback((update: (current: PaneUiStorageState) => PaneUiStorageState) => {
    setPaneUi((current) => {
      const next = update(current);
      if (sessionId) {
        try {
          window.localStorage.setItem(chatPaneUiStorageKey(sessionId), JSON.stringify(next));
        } catch {
          // Keep the in-memory state when localStorage is blocked.
        }
      }
      return next;
    });
  }, [sessionId]);

  const updatePaneCleared = useCallback((update: (current: PaneClearedStorageState) => PaneClearedStorageState) => {
    setPaneCleared((current) => {
      const next = update(current);
      if (sessionId) {
        try {
          window.localStorage.setItem(chatPaneClearedStorageKey(sessionId), JSON.stringify(next));
        } catch {
          // Keep the in-memory state when localStorage is blocked.
        }
      }
      return next;
    });
  }, [sessionId]);

  const toggleSection = useCallback((section: PaneSectionKey) => {
    updatePaneUi((current) => ({
      ...current,
      collapsed: { ...current.collapsed, [section]: current.collapsed[section] !== true },
    }));
  }, [updatePaneUi]);

  const toggleEarlier = useCallback((section: "subagents" | "background" | "schedule") => {
    updatePaneUi((current) => ({
      ...current,
      earlier: { ...current.earlier, [section]: current.earlier[section] !== true },
    }));
  }, [updatePaneUi]);

  const clearEarlier = useCallback((section: "subagents" | "background" | "schedule", ids: string[]) => {
    updatePaneCleared((current) => ({
      ...current,
      [section]: [...new Set([...current[section], ...ids])],
    }));
  }, [updatePaneCleared]);

  const restoreCleared = useCallback((section: "subagents" | "background" | "schedule") => {
    updatePaneCleared((current) => ({ ...current, [section]: [] }));
  }, [updatePaneCleared]);

  const derivedTaskList = useMemo(
    () => (taskListProp === undefined ? deriveChatTaskList(events) : null),
    [events, taskListProp],
  );
  const taskList = taskListProp === undefined ? derivedTaskList : taskListProp;

  // The chat's filed subagents (the Work list leaves them out) and the child
  // chats its rows name, from the sessions of the machine it runs on.
  const scope = useChatRuntimeScope();
  // Self-healed first, so every count, cap, grouping and label below reads the
  // truthful status rather than a "running" the event stream never closed.
  const { rows: healedSnapshots, childById } = useChatSubagentRows(
    sessionId,
    snapshots,
    childChatStatuses,
    runtimeAlive,
  );
  // The workflow card owns these rows, so it reads the same healed status:
  // a run whose runtime died must not stay "Active" with a live Stop.
  const workflowTaskIds = useMemo(() => workflowRunTaskIds(healedSnapshots), [healedSnapshots]);
  const workflowRunningCount = useMemo(
    () => healedSnapshots.filter((snap) => snap.taskType === "local_workflow" && snap.status === "running").length,
    [healedSnapshots],
  );
  const healedBackgroundItems = useMemo(
    () => selfHealBackgroundSnapshots(backgroundItems, { runtimeAlive }),
    [backgroundItems, runtimeAlive],
  );

  const { subagents, runningCount, completedCount, bgRunningCount } = useMemo(() => {
    // ONE merged subagent list — foreground + background-run agents together.
    // Filter OUT historical command-as-subagent snapshots (old chats persisted
    // background shell commands as subagents); the shared predicate keys on
    // taskType/agentType/description.
    const list: ChatSubagentSnapshot[] = [];
    let running = 0;
    let completed = 0;
    let bgRunning = 0;
    for (const snap of healedSnapshots) {
      if (workflowTaskIds.has(snap.taskId)) continue;
      if (isBackgroundShellCommand({
        taskType: snap.taskType,
        agentType: snap.agentType,
        description: snap.description,
      })) {
        continue;
      }
      list.push(snap);
      if (snap.status === "running") {
        running += 1;
        if (snap.background) bgRunning += 1;
      } else if (snap.status === "completed") {
        completed += 1;
      }
    }
    // Preserve the incoming spawn order (newest-first, fixed at spawn) — do NOT
    // re-sort by running/status, which would make rows jump as agents complete.
    return {
      subagents: list,
      runningCount: running,
      completedCount: completed,
      bgRunningCount: bgRunning,
    };
  }, [healedSnapshots, workflowTaskIds]);

  const [expandedFinishedIds, setExpandedFinishedIds] = useState<Set<string>>(() => new Set());
  const annotatedSubagents = useMemo(() => annotateSubagentTree(subagents), [subagents]);
  const treeById = useMemo(() => {
    const map = new Map<string, (typeof annotatedSubagents)[number]["tree"]>();
    for (const entry of annotatedSubagents) {
      map.set(subagentIdentity(entry.node), entry.tree);
    }
    return map;
  }, [annotatedSubagents]);
  const selectedChildIdentity = useMemo(() => {
    if (!selectedChildSessionId) return null;
    const snapshot = subagents.find((candidate) => candidate.childSessionId === selectedChildSessionId);
    return snapshot ? subagentIdentity(snapshot) : null;
  }, [selectedChildSessionId, subagents]);
  const pinnedSubagentIds = useMemo(() => new Set(
    [selectedTaskId, expandedTaskId, selectedChildIdentity].filter((id): id is string => Boolean(id)),
  ), [expandedTaskId, selectedChildIdentity, selectedTaskId]);
  const hiddenDescendantIds = useMemo(() => {
    const hidden = new Set<string>();
    const byId = new Map(subagents.map((snapshot) => [subagentIdentity(snapshot), snapshot]));
    const isPinned = (snapshot: ChatSubagentSnapshot | undefined, id: string): boolean => {
      if (pinnedSubagentIds.has(id)) return true;
      if (!snapshot) return false;
      return pinnedSubagentIds.has(snapshot.taskId) || pinnedSubagentIds.has(subagentIdentity(snapshot));
    };
    for (const { node, tree } of annotatedSubagents) {
      const id = subagentIdentity(node);
      if (expandedFinishedIds.has(id)) continue;
      const descendantStatuses = tree.descendantIds.map((descendantId) => byId.get(descendantId)?.status);
      if (shouldAutoCollapseFinishedSubtree(node, descendantStatuses)) {
        for (const descendantId of tree.descendantIds) {
          if (isPinned(byId.get(descendantId), descendantId)) continue;
          hidden.add(descendantId);
        }
      }
    }
    return hidden;
  }, [annotatedSubagents, expandedFinishedIds, pinnedSubagentIds, subagents]);
  const collapsedCountById = useMemo(() => {
    const counts = new Map<string, number>();
    const byId = new Map(subagents.map((snapshot) => [subagentIdentity(snapshot), snapshot]));
    for (const { node, tree } of annotatedSubagents) {
      const id = subagentIdentity(node);
      if (expandedFinishedIds.has(id)) continue;
      const descendantStatuses = tree.descendantIds.map((descendantId) => byId.get(descendantId)?.status);
      if (shouldAutoCollapseFinishedSubtree(node, descendantStatuses)) {
        counts.set(id, tree.descendantIds.filter((descendantId) => hiddenDescendantIds.has(descendantId)).length);
      }
    }
    return counts;
  }, [annotatedSubagents, expandedFinishedIds, hiddenDescendantIds, subagents]);

  const clearedSubagentIds = useMemo(() => new Set(paneCleared.subagents), [paneCleared.subagents]);
  const clearedBackgroundIds = useMemo(() => new Set(paneCleared.background), [paneCleared.background]);
  const clearedScheduleIds = useMemo(() => new Set(paneCleared.schedule), [paneCleared.schedule]);

  const subagentGroups = useMemo(() => {
    const grouped = groupPaneSectionItems(subagents, {
      isEarlier: isEarlierSubagentSnapshot,
      // Clear hides finished rows; a row that is running again comes back.
      isCleared: (snapshot) => snapshot.status !== "running" && clearedSubagentIds.has(snapshot.taskId),
      isPinned: (snapshot) =>
        pinnedSubagentIds.has(snapshot.taskId) || pinnedSubagentIds.has(subagentIdentity(snapshot)),
    });
    const visible = (items: ChatSubagentSnapshot[]) => items.filter((item) => !hiddenDescendantIds.has(subagentIdentity(item)));
    return {
      ...grouped,
      active: visible(grouped.active),
      earlier: visible(grouped.earlier),
    };
  }, [clearedSubagentIds, hiddenDescendantIds, pinnedSubagentIds, subagents]);
  const backgroundGroups = useMemo(() => groupPaneSectionItems(healedBackgroundItems, {
    isEarlier: isEarlierBackgroundItem,
    isCleared: (snapshot) => clearedBackgroundIds.has(snapshot.id),
    isPinned: () => false,
  }), [healedBackgroundItems, clearedBackgroundIds]);
  const scheduleGroups = useMemo(() => groupPaneSectionItems(scheduleItems, {
    isEarlier: isEarlierScheduleItem,
    isCleared: (snapshot) => clearedScheduleIds.has(snapshot.id),
    isPinned: () => false,
  }), [clearedScheduleIds, scheduleItems]);

  const cappedSubagents = useMemo(() => (
    showAll.subagents
      ? { visible: subagentGroups.active, hiddenCount: 0 }
      : capPaneSectionItems(subagentGroups.active, SUBAGENTS_ACTIVE_CAP, (snapshot) => (
          snapshot.status === "failed"
          || pinnedSubagentIds.has(snapshot.taskId)
          || pinnedSubagentIds.has(subagentIdentity(snapshot))
        ))
  ), [pinnedSubagentIds, showAll.subagents, subagentGroups.active]);
  const cappedBackground = useMemo(() => (
    showAll.background
      ? { visible: backgroundGroups.active, hiddenCount: 0 }
      : capPaneSectionItems(backgroundGroups.active, BACKGROUND_ACTIVE_CAP, (snapshot) => snapshot.status === "failed")
  ), [backgroundGroups.active, showAll.background]);
  const cappedSchedule = useMemo(() => (
    showAll.schedule
      ? { visible: scheduleGroups.active, hiddenCount: 0 }
      : capPaneSectionItems(scheduleGroups.active, SCHEDULE_ACTIVE_CAP, (snapshot) => snapshot.status === "failed")
  ), [scheduleGroups.active, showAll.schedule]);

  useEffect(() => {
    if (!selectedTaskId) return;
    if (paneUi.collapsed.subagents) {
      updatePaneUi((current) => ({
        ...current,
        collapsed: { ...current.collapsed, subagents: false },
      }));
    }
    const frame = window.requestAnimationFrame(() => {
      const target = [...(paneScrollRef.current?.querySelectorAll<HTMLElement>("[data-subagent-task-id]") ?? [])]
        .find((element) => element.dataset.subagentTaskId === selectedTaskId);
      target?.scrollIntoView?.({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [paneUi.collapsed.subagents, selectedTaskId, updatePaneUi]);

  const headerSummary = useMemo(() => {
    const parts: string[] = [];
    // A running workflow is not a Subagents row, but the drawer is not idle.
    if (runningCount + workflowRunningCount) parts.push(`${runningCount + workflowRunningCount} running`);
    if (bgRunningCount) parts.push(`${bgRunningCount} bg`);
    if (backgroundGroups.active.length) parts.push(`${backgroundGroups.active.length} background`);
    if (scheduleGroups.active.length) parts.push(`${scheduleGroups.active.length} scheduled`);
    if (scheduleGroups.earlier.length) parts.push(`${scheduleGroups.earlier.length} earlier`);
    if (completedCount) parts.push(`${completedCount} done`);
    if (!parts.length && subagents.length) parts.push(`${subagents.length} tracked`);
    if (!parts.length) parts.push("idle");
    return parts.join(" · ");
  }, [backgroundGroups.active.length, completedCount, runningCount, workflowRunningCount, bgRunningCount, scheduleGroups.active.length, scheduleGroups.earlier.length, subagents.length]);

  const takeover = (snap: ChatSubagentSnapshot) => {
    setExpandedTaskId(null);
    onSelectSubagent?.({
      taskId: snap.taskId,
      agentId: snap.agentId ?? null,
      agentType: snap.agentType ?? null,
      status: snap.status,
      background: snap.background === true,
    });
  };

  // Capability gates the click behavior. Runtimes that can't surface a child
  // transcript (Cursor, Droid, LM Studio) NEVER take over the chat — clicking a
  // row only opens the inline details drawer. Codex (rich metadata + a
  // guaranteed live thread) takes over immediately for running agents; Claude /
  // OpenCode probe first so a still-warming subagent falls back to the drawer
  // instead of an empty takeover page.
  const canTakeover = capability?.canViewFullTranscript ?? false;
  const immediateForRunning = canTakeover && (capability?.hasRichMetadata ?? false);

  const handleRowClick = (snap: ChatSubagentSnapshot) => {
    // Spawned ADE chats navigate directly; runtime-native subagents keep the
    // transcript takeover/details behavior below.
    if (snap.childSessionId != null) {
      if (snap.childSessionId === selectedChildSessionId) {
        onClearSelectedSubagent?.();
        return;
      }
      // The drawer you clicked in stays open in the chat you land on.
      requestChatActionsPane(snap.childSessionId);
      // A spawned chat runs on its parent's machine, so the jump keeps this
      // chat's pin (null = the tab's own machine).
      navigateToSpawnedChat(
        snap.childSessionId,
        childById.get(snap.childSessionId)?.session.laneId ?? null,
        scope.pin,
      );
      return;
    }
    // Clicking the row whose drawer is open closes it.
    if (expandedTaskId === snap.taskId) {
      setExpandedTaskId(null);
      return;
    }
    // Already viewing this one's transcript — clicking again returns to parent.
    if (selectedTaskId === snap.taskId) {
      onClearSelectedSubagent?.();
      return;
    }

    // No full transcript for this runtime → always the inline drawer, no probe.
    if (!canTakeover) {
      setExpandedTaskId(snap.taskId);
      return;
    }

    if (immediateForRunning && snap.status === "running") {
      takeover(snap);
      return;
    }

    // Decide takeover-vs-drawer by asking the SAME fetch the takeover uses, so
    // we never replace the chat with an empty "No transcript" page. Running
    // agents re-probe every click (their transcript can appear later).
    const cached = snap.status === "running" ? undefined : probeResults[snap.taskId];
    if (cached === true) {
      takeover(snap);
      return;
    }
    if (cached === false) {
      setExpandedTaskId(snap.taskId);
      return;
    }
    if (!probeSubagentTranscript) {
      // Can't probe → never risk an empty takeover; show the inline drawer.
      setExpandedTaskId(snap.taskId);
      return;
    }

    setProbingTaskId(snap.taskId);
    void probeSubagentTranscript({ taskId: snap.taskId, agentId: snap.agentId ?? null })
      .then((hasTranscript) => {
        setProbingTaskId((current) => (current === snap.taskId ? null : current));
        setProbeResults((prev) => ({ ...prev, [snap.taskId]: hasTranscript }));
        if (hasTranscript) takeover(snap);
        else setExpandedTaskId(snap.taskId);
      })
      .catch(() => {
        setProbingTaskId((current) => (current === snap.taskId ? null : current));
        setProbeResults((prev) => ({ ...prev, [snap.taskId]: false }));
        setExpandedTaskId(snap.taskId);
      });
  };

  const taskProgress = taskList ? chatTaskListProgress(taskList.items) : null;

  const subagentNeedsYou = (snap: ChatSubagentSnapshot) =>
    (snap.childSessionId != null && childById.get(snap.childSessionId)?.phase === "needs_you")
    || (waitingSubagentKeys?.has(subagentAgentKey(snap) ?? snap.taskId) ?? false);
  const subagentNeedsYouCount = subagentGroups.active.filter(subagentNeedsYou).length;
  const subagentRunningCount = subagentGroups.active.filter((item) => item.status === "running" && !subagentNeedsYou(item)).length;
  const subagentFailedCount = subagentGroups.active.filter((item) => item.status === "failed").length;
  const subagentHintParts = compactPaneHint([
    { count: subagentRunningCount, text: "running" },
    { count: subagentNeedsYouCount, text: subagentNeedsYouCount === 1 ? "needs you" : "need you" },
    { count: subagentFailedCount, text: "failed" },
  ]);
  const backgroundRunningCount = backgroundGroups.active.filter((item) => item.status === "running").length;
  const backgroundFailedCount = backgroundGroups.active.filter((item) => item.status === "failed").length;
  const scheduleRunningCount = scheduleGroups.active.filter((item) => item.status === "running").length;
  const shellRunningCount = shells.filter((shell) => shell.status === "running").length;
  const scheduleFailedCount = scheduleGroups.active.filter((item) => item.status === "failed").length;

  const stickyHeaders = variant === "pane";

  const hasGoal = chatGoalIsLive(goalCard?.goal);
  const hasTasks = (taskList?.items.length ?? 0) > 0;
  const hasSubagents = subagents.length > 0;
  const hasWorkflowRuns = workflowTaskIds.size > 0;
  const hasBackground = healedBackgroundItems.length > 0;
  const hasScheduled = scheduleItems.length > 0;
  const hasWatches = terminalWatches.length > 0;
  const hasTerminalsReadFailure = Boolean(shellsLoadFailure || terminalWatchesLoadFailure);
  const hasAnything = hasGoal || hasTasks || hasSubagents || hasWorkflowRuns || shells.length > 0
    || hasTerminalsReadFailure || hasWatches || hasBackground || hasScheduled;
  const retryTerminalsRead = () => {
    if (shellsLoadFailure) onRetryShells?.();
    if (terminalWatchesLoadFailure) onRetryTerminalWatches?.();
  };
  const renderSubagentPaneRow = (snap: ChatSubagentSnapshot) => (
    <SubagentRow
      snapshot={snap}
      selected={selectedTaskId === snap.taskId
        || (selectedChildSessionId != null && snap.childSessionId === selectedChildSessionId)}
      expanded={expandedTaskId === snap.taskId}
      probing={probingTaskId === snap.taskId}
      canViewFullTranscript={canTakeover}
      category={snap.background ? "background" : "subagent"}
      depth={treeById.get(subagentIdentity(snap))?.depth ?? subagentTreeDepth(snap, healedSnapshots)}
      treePrefix={treeById.get(subagentIdentity(snap))?.prefix ?? ""}
      collapsedDescendantCount={collapsedCountById.get(subagentIdentity(snap)) ?? 0}
      onToggleCollapsedSubtree={() => {
        const id = subagentIdentity(snap);
        setExpandedFinishedIds((current) => {
          const next = new Set(current);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      }}
      spawnedChatTitle={
        snap.childSessionId != null
          ? resolveSpawnedChatTitle?.(snap.childSessionId) ?? null
          : null
      }
      needsYou={subagentNeedsYou(snap)}
      sessionModelLabel={sessionModelLabel}
      onStop={snap.childSessionId != null && onStopSpawnedChild
        ? () => onStopSpawnedChild(snap.childSessionId!)
        : onStopSubagent}
      stopsSpawnedChat={onStopSpawnedChild != null}
      onMessage={snap.childSessionId == null ? onMessageSubagent : undefined}
      onClick={() => handleRowClick(snap)}
    />
  );

  const body = (
    <div className="flex flex-col font-sans">
      <ChatWorkflowActiveCard
        snapshots={healedSnapshots}
        plans={workflowPlans}
        onSelectSubagent={handleRowClick}
        onStopWorkflow={onStopSubagent}
      />

      {/* ── Goal: one card for every provider with goals ─── */}
      {goalCard ? <GoalCard {...goalCard} /> : null}

      {/* ── Tasks: the chat's one task list, always expanded ──────── */}
      {hasTasks && taskList && taskProgress ? (
        <section className={cn("pb-3", hasGoal && "border-t border-fg/[0.04]")} data-testid="chat-info-tasks">
          {/* One line: the label, the count and the collapse arrow. The list's
              own "Plan" title would only repeat it. Open by default. */}
          <SectionHeader
            label="Tasks"
            hint={`${taskProgress.done}/${taskProgress.total}`}
            tone="workflow"
            emphasized
            sticky={stickyHeaders}
            collapsible
            collapsed={paneUi.collapsed.tasks === true}
            onToggle={() => toggleSection("tasks")}
          />
          {paneUi.collapsed.tasks === true ? null : (
            <ChatTaskListView
              list={taskList}
              showHeader={false}
              className="px-4 pt-1"
            />
          )}
        </section>
      ) : null}

      {/* ── Subagents (merged foreground + background-run agents) ──── */}
      {hasSubagents ? (
        <PaneScalableSection
          sectionKey="subagents" label="Subagents" tone="subagent" cap={SUBAGENTS_ACTIVE_CAP}
          hint={subagentHintParts.full
            ? <FitText full={subagentHintParts.full} compact={subagentHintParts.compact} />
            : `${subagentGroups.active.length}`}
          groups={subagentGroups} capped={cappedSubagents} paneUi={paneUi} sticky={stickyHeaders}
          idOf={(snap) => snap.taskId}
          renderActiveRow={renderSubagentPaneRow} renderEarlierRow={renderSubagentPaneRow}
          onToggleCollapsed={() => toggleSection("subagents")} onToggleEarlier={() => toggleEarlier("subagents")}
          onClear={(ids) => clearEarlier("subagents", ids)} onRestore={() => restoreCleared("subagents")}
          onShowAll={() => setShowAll((current) => ({ ...current, subagents: true }))} showAll={showAll.subagents === true}
          hasPrecedingSection={Boolean(hasGoal || hasTasks)} showAllLabel={`${cappedSubagents.hiddenCount} running`}
          animateEarlierRows subagentTaskIdOf={(snap) => snap.taskId}
        />
      ) : null}

      {/* ── One notice when this chat's shells or watches could not be read ── */}
      {hasTerminalsReadFailure ? (
        <ChatTerminalsReadNotice
          shellsFailure={shellsLoadFailure}
          watchesFailure={terminalWatchesLoadFailure}
          onRetry={onRetryShells || onRetryTerminalWatches ? retryTerminalsRead : undefined}
        />
      ) : null}

      {/* ── Shells (terminals attached to this chat) ──────────────── */}
      {shells.length > 0 ? (
        <section className="pb-3" data-testid="chat-info-shells">
          <SectionHeader
            label="Shells"
            hint={shellRunningCount > 0 ? `${shellRunningCount} running` : `${shells.length}`}
            tone="shells"
            emphasized
            sticky={stickyHeaders}
          />
          <ChatShellsSection
            shells={shells}
            pin={shellsPin}
          />
        </section>
      ) : null}

      {/* ── Watching (terminals that wake this chat on new output) ── */}
      {hasWatches ? (
        <section className="pb-3" data-testid="chat-info-terminal-watches">
          <SectionHeader
            label="Watching"
            hint={terminalWatches.length > 0 ? `${terminalWatches.length}` : undefined}
            tone="shells"
            emphasized
            sticky={stickyHeaders}
          />
          <div className="space-y-px px-2 pb-1">
            {terminalWatches.map((watch) => (
              <TerminalWatchRow key={watch.watchId} watch={watch} onStop={onStopTerminalWatch} />
            ))}
          </div>
        </section>
      ) : null}

      {/* ── Background (background command tasks) ─────────────────── */}
      {hasBackground ? (
        <PaneScalableSection
          sectionKey="background" label="Background" tone="background" cap={BACKGROUND_ACTIVE_CAP}
          hint={paneSectionHint({ activeCount: backgroundGroups.active.length, runningCount: backgroundRunningCount, failedCount: backgroundFailedCount })}
          groups={backgroundGroups} capped={cappedBackground} paneUi={paneUi} sticky={stickyHeaders}
          idOf={(item) => item.id}
          renderActiveRow={(item) => <BackgroundCommandRow snapshot={item} onStop={onStopBackgroundTask} />}
          renderEarlierRow={(item) => <BackgroundCommandRow snapshot={item} onStop={onStopBackgroundTask} />}
          onToggleCollapsed={() => toggleSection("background")} onToggleEarlier={() => toggleEarlier("background")}
          onClear={(ids) => clearEarlier("background", ids)} onRestore={() => restoreCleared("background")}
          onShowAll={() => setShowAll((current) => ({ ...current, background: true }))} showAll={showAll.background === true}
          hasPrecedingSection={Boolean(hasGoal || hasTasks || hasSubagents)}
        />
      ) : null}

      {/* ── Schedule (schedule kinds only) ───────────────────────── */}
      {hasScheduled ? (
        <PaneScalableSection
          sectionKey="schedule" label="Schedule" tone="scheduled" cap={SCHEDULE_ACTIVE_CAP}
          hint={paneSectionHint({ activeCount: scheduleGroups.active.length, runningCount: scheduleRunningCount, failedCount: scheduleFailedCount })}
          groups={scheduleGroups} capped={cappedSchedule} paneUi={paneUi} sticky={stickyHeaders}
          extraHeaderAction={<>{onToggleSchedulesPaused ? (
            <button
              type="button"
              onClick={onToggleSchedulesPaused}
              aria-label={schedulesPaused ? "Resume scheduled work for this chat" : "Pause scheduled work for this chat"}
              title={schedulesPaused ? "Resume scheduled work for this chat" : "Pause scheduled work for this chat"}
              className="flex h-5 w-5 items-center justify-center rounded-sm text-fg/35 transition-colors hover:bg-fg/[0.05] hover:text-fg/65"
            >
              {schedulesPaused ? <Play aria-hidden size={11} weight="fill" /> : <Pause aria-hidden size={11} weight="fill" />}
            </button>
          ) : null}</>}
          idOf={(item) => item.id}
          renderActiveRow={(item) => (
            <ScheduledWorkRow
              snapshot={item}
              schedulesPaused={schedulesPaused}
              onCancel={onCancelScheduledWork ? () => onCancelScheduledWork(item) : undefined}
              onStop={
                item.sourceTaskId && onStopBackgroundTask
                  ? () => onStopBackgroundTask(item)
                  : undefined
              }
            />
          )}
          renderEarlierRow={(item) => isFiredOneShotWakeup(item)
            ? <ScheduleHistoryRow snapshot={item} />
            : <ScheduledWorkRow snapshot={item} schedulesPaused={schedulesPaused} />}
          onToggleCollapsed={() => toggleSection("schedule")} onToggleEarlier={() => toggleEarlier("schedule")}
          onClear={(ids) => clearEarlier("schedule", ids)} onRestore={() => restoreCleared("schedule")}
          onShowAll={() => setShowAll((current) => ({ ...current, schedule: true }))} showAll={showAll.schedule === true}
          hasPrecedingSection={Boolean(hasGoal || hasTasks || hasSubagents || hasBackground)}
          animateActiveRows={false} keepEmptyActiveList={false}
        />
      ) : null}

    </div>
  );

  // Pane = one section of the chat actions drawer. The drawer gives each
  // section its own region and scroll, so this renders no height, no scroller
  // and no empty placeholder: nothing to show means no DOM at all, and the
  // drawer hides the region. `paneScrollRef` still finds rows for
  // scroll-into-view; the browser scrolls the section's region.
  if (variant === "pane") {
    if (!hasAnything) return null;
    return (
      <div ref={paneScrollRef} data-testid="chat-subagents-pane" className={cn("font-sans", className)}>
        {body}
      </div>
    );
  }

  return (
    <BottomDrawerSection
      label="Subagents"
      icon={TreeStructure}
      summary={headerSummary}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
      className={className}
    >
      {body}
    </BottomDrawerSection>
  );
}
