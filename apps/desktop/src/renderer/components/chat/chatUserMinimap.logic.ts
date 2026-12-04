import type { AgentChatEventMetadata } from "../../../shared/types";
import { extractTypedUserPreviewText } from "../../../shared/chatOutputContext";
import type { ChatTranscriptGroupedEnvelope } from "./chatTranscriptRows";
import { summarizeInlineText } from "./chatTranscriptRows";
import { tickIndexFromPointer, tickTopPercent } from "../../lib/tickStripGeometry";

/** Comfortable-density default; keep aligned with `transcriptRowGapPx("comfortable")` in chatAppearance. */
export const CHAT_TIMELINE_ROW_GAP_PX = 14;

/** Vertical distance between two adjacent ticks at natural (uncompressed) density. */
export const CHAT_USER_MINIMAP_TICK_SPACING_PX = 8;

/** Rail is inset from the list's left edge by this much; the hit strip starts here. */
export const CHAT_USER_MINIMAP_HIT_STRIP_LEFT_PX = 12;

/** Widest the invisible pointer strip may ever get, even in a very wide gutter. */
export const CHAT_USER_MINIMAP_HIT_STRIP_MAX_WIDTH_PX = 40;

/** At/above this gutter the ticks can stay visible without crowding the message column. */
export const CHAT_USER_MINIMAP_PERSISTENT_GUTTER_PX = 48;

/** Once a preview is open, keep the strip wide enough to cover the preview card. */
export const CHAT_USER_MINIMAP_EXPANDED_HIT_STRIP_WIDTH = "22rem";

/** Breathing room kept above + below the rail inside its available column. */
export const CHAT_USER_MINIMAP_RAIL_PADDING_PX = 32;

/** Below this available height the rail is more noise than navigation. */
export const CHAT_USER_MINIMAP_RAIL_MIN_AVAILABLE_PX = 140;

const PREVIEW_MAX_CHARS = 140;
const ASSISTANT_PREVIEW_MAX_CHARS = 220;

export type ChatUserMinimapTurnOutcome = "completed" | "interrupted" | "failed";

export type ChatUserMinimapTickKind = "user" | "queued";

export type ChatUserMinimapSourceEntry = {
  /** Index in `groupedRows` (the drawn timeline) for this user message. */
  rowIndex: number;
  /** Stable key for React lists. */
  key: string;
  /** Key of the transcript row this entry stands for. */
  rowKey: string;
  /**
   * Set when that row is hidden in a closed turn fold: `rowIndex` is then the
   * fold row, and a jump opens the fold before scrolling to `rowKey`.
   */
  foldId?: string;
  /** Truncated prompt preview. */
  preview: string;
  /** Index into the full user-message list, 0..fullCount-1 (also this entry's array index). */
  fullUserOrdinal: number;
  /** Last assistant `text` reply produced before the next user message; `null` when none. */
  assistantPreview: string | null;
  /** How this user message's turn ended; `null` while it is still running. */
  turnOutcome: ChatUserMinimapTurnOutcome | null;
  /** Queued Codex follow-ups retain their own color while sharing tick geometry. */
  kind?: ChatUserMinimapTickKind;
};

type TimelineTextEvent = Extract<ChatTranscriptGroupedEnvelope["event"], { type: "text" }>;

type TimelineUserMessageRow = ChatTranscriptGroupedEnvelope & {
  event: Extract<ChatTranscriptGroupedEnvelope["event"], { type: "user_message" }>;
};

/** User bubbles shown in the timeline (excludes queued composer-only steers). */
export function isTimelineUserMessageRow(row: ChatTranscriptGroupedEnvelope): row is TimelineUserMessageRow {
  const { event } = row;
  if (event.type !== "user_message") return false;
  if (event.deliveryState === "queued" && event.steerId) return false;
  return true;
}

/**
 * True for a message the reader wrote. ADE, the scheduler and other agents
 * also deliver `user_message` events (a board move, a PR or terminal watch wake, a
 * scheduled wake, a child's completion, a relay, a resume prompt); none of
 * those is the reader speaking.
 */
export function isReaderAuthoredMessage(metadata: AgentChatEventMetadata | null | undefined): boolean {
  if (!metadata) return true;
  return !(
    metadata.boardMove
    || metadata.prWatchWake
    || metadata.terminalWatchWake
    || metadata.scheduledWake
    || metadata.spawnCompletion
    || metadata.agentRelay
    || metadata.hostContinuation
    || metadata.usageLimitResume
    || metadata.automationRun
  );
}

function terminalTurnOutcome(value: string | undefined): ChatUserMinimapTurnOutcome | null {
  return value === "completed" || value === "interrupted" || value === "failed" ? value : null;
}

/**
 * Per-user-message span state, folded in the same forward pass that collects the
 * entries: everything between a user row and the next one belongs to that turn.
 */
type MinimapSpanAccumulator = {
  entry: ChatUserMinimapSourceEntry;
  /** The span's last non-empty assistant `text` event (its preview source). */
  lastAssistantText: TimelineTextEvent | null;
  lastDoneStatus: ChatUserMinimapTurnOutcome | null;
  /** `undefined` until a `status` row is seen; "started" stays non-terminal. */
  lastStatusTurnStatus: string | undefined;
};

/**
 * Previews are recollected on every row change, streaming deltas included, and
 * `summarizeInlineText` strips markdown from the whole source each time. An
 * event object's text never changes (a streaming row gets a new event), so its
 * preview is computed once; entries die with their events.
 */
const promptPreviewByEvent = new WeakMap<object, string>();
const assistantPreviewByEvent = new WeakMap<object, string>();

function cachedPreview(
  cache: WeakMap<object, string>,
  event: object,
  source: () => string,
  maxChars: number,
): string {
  let preview = cache.get(event);
  if (preview === undefined) {
    preview = summarizeInlineText(source(), maxChars);
    cache.set(event, preview);
  }
  return preview;
}

function settleSpan(span: MinimapSpanAccumulator | null): void {
  if (!span) return;
  const textEvent = span.lastAssistantText;
  const assistantPreview = textEvent
    ? cachedPreview(assistantPreviewByEvent, textEvent, () => textEvent.text.trim(), ASSISTANT_PREVIEW_MAX_CHARS)
    : "";
  span.entry.assistantPreview = assistantPreview.length ? assistantPreview : null;
  // `done` is authoritative; `status` only fills in for runtimes that never emit one.
  span.entry.turnOutcome = span.lastDoneStatus ?? terminalTurnOutcome(span.lastStatusTurnStatus);
}

function collectCodexMinimapExtra(
  row: ChatTranscriptGroupedEnvelope,
  rowIndex: number,
  fullUserOrdinal: number,
): ChatUserMinimapSourceEntry | null {
  const { event } = row;
  if (event.type === "user_message" && event.deliveryState === "queued" && event.steerId) {
    const preview = summarizeInlineText(extractTypedUserPreviewText(event.displayText?.trim() || event.text || ""), PREVIEW_MAX_CHARS);
    return {
      rowIndex,
      key: `${row.key}:queued`,
      rowKey: row.key,
      preview: preview.length ? preview : "Queued follow-up",
      fullUserOrdinal: Math.max(0, fullUserOrdinal - 1),
      assistantPreview: null,
      turnOutcome: null,
      kind: "queued",
    };
  }
  return null;
}

export function collectUserMessageMinimapSourceEntries(
  groupedRows: readonly ChatTranscriptGroupedEnvelope[],
  options?: { includeCodexExtras?: boolean },
): ChatUserMinimapSourceEntry[] {
  const out: ChatUserMinimapSourceEntry[] = [];
  let fullUserOrdinal = 0;
  let span: MinimapSpanAccumulator | null = null;
  for (let rowIndex = 0; rowIndex < groupedRows.length; rowIndex += 1) {
    const row = groupedRows[rowIndex]!;
    if (isTimelineUserMessageRow(row)) {
      // A user row closes the previous span even when it produces no entry of
      // its own (hidden handoff prompts), so a later turn can never leak into it.
      settleSpan(span);
      span = null;
      const event = row.event;
      const hideFullPrompt = event.metadata?.hideFullPrompt === true;
      const preview = cachedPreview(
        promptPreviewByEvent,
        event,
        () => extractTypedUserPreviewText(
          hideFullPrompt
            ? (event.displayText?.trim() ?? "")
            : (event.displayText?.trim() || event.text || ""),
        ),
        PREVIEW_MAX_CHARS,
      );
      if (hideFullPrompt && preview.length === 0) continue;
      // Only what the reader wrote gets a tick. Subagent returns, scheduled
      // wakes, relays and resume prompts arrive as user messages too, and in a
      // coordinator chat they outnumber the real prompts many times over.
      if (!isReaderAuthoredMessage(event.metadata)) continue;
      const entry: ChatUserMinimapSourceEntry = {
        rowIndex,
        key: row.key,
        rowKey: row.key,
        preview: preview.length ? preview : "(empty message)",
        fullUserOrdinal,
        assistantPreview: null,
        turnOutcome: null,
        kind: "user",
      };
      out.push(entry);
      fullUserOrdinal += 1;
      span = { entry, lastAssistantText: null, lastDoneStatus: null, lastStatusTurnStatus: undefined };
      continue;
    }

    if (options?.includeCodexExtras) {
      const extra = collectCodexMinimapExtra(row, rowIndex, fullUserOrdinal);
      if (extra) out.push(extra);
    }

    if (!span) continue;
    const { event } = row;
    if (event.type === "text") {
      if (event.text.trim().length) span.lastAssistantText = event;
      continue;
    }
    if (event.type === "done") {
      span.lastDoneStatus = terminalTurnOutcome(event.status);
      continue;
    }
    if (event.type === "status") {
      span.lastStatusTurnStatus = event.turnStatus;
    }
  }
  settleSpan(span);
  return out;
}

/**
 * Entries collected on the UNFOLDED rows, placed on the rows the timeline
 * draws. A turn fold must not make the rail lose an item (or its reply
 * preview), so an entry whose row is hidden in a closed fold sits on that
 * fold's row and remembers the fold (`foldId`) for the jump to open it.
 * Entries are never dropped: ticks are 1:1 with entries. A queued follow-up
 * draws no row (it lives in the composer), so its tick sits on the last row.
 */
export function placeMinimapEntriesOnVisibleRows(
  entries: readonly ChatUserMinimapSourceEntry[],
  visibleIndexByKey: ReadonlyMap<string, number>,
  foldIdByHiddenRowKey: ReadonlyMap<string, string>,
): ChatUserMinimapSourceEntry[] {
  let previousIndex = 0;
  let lastIndex = 0;
  for (const index of visibleIndexByKey.values()) lastIndex = Math.max(lastIndex, index);
  return entries.map((entry) => {
    const place = (rowIndex: number, foldId: string | undefined): ChatUserMinimapSourceEntry => {
      previousIndex = rowIndex;
      if (entry.rowIndex === rowIndex && entry.foldId === foldId) return entry;
      const placed: ChatUserMinimapSourceEntry = { ...entry, rowIndex };
      if (foldId) placed.foldId = foldId;
      else delete placed.foldId;
      return placed;
    };
    const visibleIndex = visibleIndexByKey.get(entry.rowKey);
    if (visibleIndex !== undefined) return place(visibleIndex, undefined);
    const foldId = foldIdByHiddenRowKey.get(entry.rowKey);
    const foldIndex = foldId ? visibleIndexByKey.get(foldId) : undefined;
    if (foldIndex !== undefined) return place(foldIndex, foldId);
    return place(entry.kind === "queued" ? lastIndex : previousIndex, undefined);
  });
}

/** Y-offset of each row's top edge within the scrollable timeline (matches list virtualizer math). */
export function computeRowStartOffsets(
  rowCount: number,
  rowHeight: (index: number) => number,
  rowGap: number = CHAT_TIMELINE_ROW_GAP_PX,
): number[] {
  const offsets = new Array<number>(rowCount);
  let y = 0;
  for (let i = 0; i < rowCount; i += 1) {
    offsets[i] = y;
    y += rowHeight(i) + rowGap;
  }
  return offsets;
}

export function computeScrollTopForRow(
  rowIndex: number,
  offsets: readonly number[],
): number {
  if (rowIndex < 0 || rowIndex >= offsets.length) return 0;
  return offsets[rowIndex] ?? 0;
}

/** Row occupying a given scroll position, plus how far into it that position sits. */
export type ChatRowScrollAnchor = {
  index: number;
  offsetPx: number;
};

/**
 * Inverse of `computeScrollTopForRow`: which row a scroll position lands in.
 *
 * The prepend anchor, the scroll restore and the unmount snapshot all have to
 * agree about where a row starts, so they all read the SAME offsets array rather
 * than each re-accumulating `height + gap` by hand. A scroll position past the
 * end resolves to the last row (with a positive overshoot in `offsetPx`), which
 * is what restoring a reader parked at the tail needs.
 */
export function resolveRowAnchorAtScrollTop(
  offsets: readonly number[],
  scrollTop: number,
): ChatRowScrollAnchor | null {
  if (offsets.length === 0) return null;
  for (let i = 0; i < offsets.length; i += 1) {
    const nextTop = offsets[i + 1];
    if (nextTop === undefined || scrollTop < nextTop) {
      return { index: i, offsetPx: scrollTop - (offsets[i] ?? 0) };
    }
  }
  const lastIndex = offsets.length - 1;
  return { index: lastIndex, offsetPx: scrollTop - (offsets[lastIndex] ?? 0) };
}

/**
 * Which user message (ordinal in the full user list) is closest to the top of the viewport.
 *
 * The rail pages a contiguous window of entries rather than thinning the list.
 * Keeping the full-list ordinal here lets the minimap resolve that message to
 * its current entry after queued Codex annotations or older history backfill.
 */
export function computeActiveFullUserOrdinal(
  scrollTop: number,
  fullEntries: readonly ChatUserMinimapSourceEntry[],
  offsets: readonly number[],
): number | null {
  if (!fullEntries.length || offsets.length === 0) return null;
  let bestOrdinal = 0;
  for (let i = 0; i < fullEntries.length; i += 1) {
    const rowIndex = fullEntries[i]!.rowIndex;
    const top = offsets[rowIndex];
    if (top == null) continue;
    if (top <= scrollTop + 1) {
      if ((fullEntries[i]!.kind ?? "user") !== "user") continue;
      bestOrdinal = fullEntries[i]!.fullUserOrdinal;
    } else {
      break;
    }
  }
  return bestOrdinal;
}

/**
 * Empty space between the list's left edge and the centered content column.
 *
 * Both widths are MEASURED at runtime (list root and content wrapper) rather than
 * assumed from the column's max-width: that is what makes the pane-reserve padding
 * and narrow grid tiles line up automatically instead of drifting.
 */
export function resolveMinimapSideGutter(listWidthPx: number, columnWidthPx: number): number {
  if (!Number.isFinite(listWidthPx) || listWidthPx <= 0) return 0;
  if (!Number.isFinite(columnWidthPx) || columnWidthPx <= 0) return 0;
  return Math.max(0, (listWidthPx - Math.min(listWidthPx, columnWidthPx)) / 2);
}

/**
 * The rail overlays the list's left edge while the content column is centered, so
 * the gutter shrinks under zoom or in a narrow pane. A fixed-width hover strip
 * would then sit on top of message text and swallow its pointer events. Cap the
 * strip so it never reaches into the column; 0 means the rail must be rendered
 * `pointer-events-none` so it can never block text selection.
 */
export function resolveMinimapHitStripWidth(listWidthPx: number, columnWidthPx: number): number {
  const gutter = resolveMinimapSideGutter(listWidthPx, columnWidthPx);
  return Math.max(
    0,
    Math.min(
      CHAT_USER_MINIMAP_HIT_STRIP_MAX_WIDTH_PX,
      Math.floor(gutter) - CHAT_USER_MINIMAP_HIT_STRIP_LEFT_PX,
    ),
  );
}

/** Wide enough that ticks can stay visible instead of only appearing on hover. */
export function minimapHasPersistentGutter(listWidthPx: number, columnWidthPx: number): boolean {
  return resolveMinimapSideGutter(listWidthPx, columnWidthPx) >= CHAT_USER_MINIMAP_PERSISTENT_GUTTER_PX;
}

/** Tick position as a percentage of rail height — compresses instead of overflowing. */
export function resolveMinimapTopPercent(index: number, itemCount: number): number {
  return tickTopPercent(index, itemCount);
}

export function resolveMinimapIndexFromPointer(input: {
  readonly itemCount: number;
  readonly railTop: number;
  readonly railHeight: number;
  readonly pointerY: number;
}): number | null {
  return tickIndexFromPointer({
    itemCount: input.itemCount,
    stripTop: input.railTop,
    stripHeight: input.railHeight,
    pointerY: input.pointerY,
  });
}

/**
 * OFF-SCREEN-PREVIEW FIX: a preview centered on its tick hangs off the top of the
 * list at the first tick and off the bottom at the last one. Anchor the card's top
 * edge to the first tick and its bottom edge to the last, centering only in between.
 */
export function resolveMinimapPreviewTranslateY(index: number, itemCount: number): string {
  if (index <= 0) return "0%";
  if (index >= itemCount - 1) return "-100%";
  return "-50%";
}

/**
 * Height in px (not vh): the rail centres in the full message-list column.
 */
export function resolveMinimapRailHeightStyle(itemCount: number, availablePx: number): string {
  const naturalHeight = (itemCount - 1) * CHAT_USER_MINIMAP_TICK_SPACING_PX;
  const cappedHeight = Math.min(naturalHeight, availablePx - CHAT_USER_MINIMAP_RAIL_PADDING_PX);
  return `${Math.max(1, cappedHeight)}px`;
}

/** Most ticks the rail draws at once; older ones fold behind an "earlier" control. */
export const CHAT_USER_MINIMAP_WINDOW_SIZE = 50;

/**
 * The slice of entries the rail draws: `[start, end)`, at most
 * `CHAT_USER_MINIMAP_WINDOW_SIZE` long. `requestedEnd` is the exclusive end the
 * reader paged to; `null` keeps the window on the newest entries.
 */
export function resolveMinimapWindow(
  itemCount: number,
  requestedEnd: number | null,
): { start: number; end: number } {
  const count = Math.max(0, itemCount);
  const size = Math.min(CHAT_USER_MINIMAP_WINDOW_SIZE, count);
  const end = Math.max(size, Math.min(count, requestedEnd ?? count));
  return { start: end - size, end };
}

/** Too little room left to render a usable rail. */
export function minimapRailInert(availablePx: number): boolean {
  return availablePx < CHAT_USER_MINIMAP_RAIL_MIN_AVAILABLE_PX;
}
