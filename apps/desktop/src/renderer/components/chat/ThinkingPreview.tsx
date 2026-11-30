import React, { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from "react";
import { useTicker } from "../../lib/ticker";
import { CircleNotch } from "@phosphor-icons/react";
import { cn } from "../ui/cn";
import { usePrefersReducedMotion } from "../../hooks/usePrefersReducedMotion";
import { MarkdownBlock } from "./chatMarkdownBlock";
import { useRevealedLength, useSplitRevealed } from "./useRevealedText";
import { parseTimestampMs } from "../../../shared/timestamps";

/**
 * Live reasoning presentation for the chat transcript.
 *
 * While the newest row of a live turn is a streaming reasoning row, that row
 * draws a header (`<spinner> Claude is thinking · 12s`) over a compact block
 * that streams the text at the assistant text's pace and grows up to four
 * lines. Once anything else lands after it (or the turn ends) the same row
 * falls back to the compact `Thought` row, and opening a Thought row shows the
 * full text in the grey block. Brief thoughts between tool calls are steadied
 * by `useSteadyLiveThinkingKey`.
 *
 * Perf contract (see docs/features/chat/transcript-and-turns.md):
 * - the header's `ThinkingElapsed` leaf subscribes to the renderer's shared 1s
 *   timer (one timer for every subscriber), so a tick never re-renders the
 *   text;
 * - the paced reveal re-renders only the `LiveThoughtText` leaf;
 * - tail-following is one rAF-coalesced `scrollTop` write per frame, driven by
 *   refs when the text or the content's size changes;
 * - the block grows only until four lines; the live row is always the list's
 *   newest row, so its growth is below any scroll anchor and bottom-follow
 *   keeps a reader at the bottom pinned.
 */

/** Characters of the streaming text the live block keeps mounted. */
export const THINKING_PREVIEW_TAIL_CHARS = 4000;
const THINKING_PREVIEW_CUT_STEP_CHARS = 1024;

type LiveThinkingCandidateRow = {
  key: string;
  timestamp: string;
  event: { type: string; turnId?: string | null };
};

/**
 * The row key of the reasoning row that is still streaming at the end of a live
 * turn, or null. Callers gate on the turn being live; this reads only the rows.
 *
 * Reads the grouped rows BEFORE work-log groups are dropped from the drawn
 * timeline: a tool starting after the thought is a newer row even though the
 * timeline never draws it, so the preview must collapse for it. A noisy
 * activity phase merges `thought → tool → thought` into one Thought row placed
 * before one merged work row; there the thought is still the newest content
 * exactly when it was updated after the merged work row.
 */
export function deriveLiveThinkingRowKey(
  rows: readonly LiveThinkingCandidateRow[],
  activeTurnId: string | null,
): string | null {
  let newestWorkMs: number | null = null;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    const turnId = row.event.turnId ?? null;
    if (turnId && activeTurnId && turnId !== activeTurnId) return null;
    if (row.event.type === "work_log_group") {
      const ms = parseTimestampMs(row.timestamp);
      if (ms == null) return null;
      newestWorkMs = newestWorkMs == null ? ms : Math.max(newestWorkMs, ms);
      continue;
    }
    if (row.event.type !== "reasoning") return null;
    if (newestWorkMs == null) return row.key;
    const reasoningMs = parseTimestampMs(row.timestamp);
    return reasoningMs != null && reasoningMs > newestWorkMs ? row.key : null;
  }
  return null;
}

/**
 * The rows end in tool (work) rows that follow a thought directly: the case in
 * which a shown preview holds a moment (useSteadyLiveThinkingKey). Text, or
 * anything else, between the thought and the tool closes it at once, so the
 * preview never stays open above an answer that arrived with the tool call.
 */
export function liveToolRowsFollowThought(rows: readonly LiveThinkingCandidateRow[]): boolean {
  let index = rows.length - 1;
  while (index >= 0 && rows[index]!.event.type === "work_log_group") index -= 1;
  return index < rows.length - 1 && index >= 0 && rows[index]!.event.type === "reasoning";
}

/** A thought streams this long before it takes the tall live preview. */
export const LIVE_THINKING_PROMOTE_MS = 300;
/** A shown preview stays this long after a tool row starts below it. */
export const LIVE_THINKING_HOLD_MS = 700;
/**
 * A thought that began this long before the list first saw it (a chat opened
 * mid-thought) takes the preview at once. The thought's start is the chat
 * machine's clock and "now" is this one's: the margin is wide so ordinary
 * skew between them does not promote a fresh thought. A remote clock more
 * than this far behind still does; that thought then shows the preview at
 * once, and only the steadying is lost.
 */
const LIVE_THINKING_ALREADY_RUNNING_MS = 2_000;

type SteadyLiveThinkingState = {
  scope: string | null;
  shown: string | null;
  candidate: string | null;
  /** `performance.now()` time the candidate takes the preview. */
  promoteAtMs: number;
  /** When a tool row took over from the shown thought; null while the thought is newest. */
  heldSinceMs: number | null;
};

/**
 * The row that draws the live preview, steadied for models that think briefly
 * before nearly every tool call (OpenCode: a thought of 12–250 characters, the
 * tool row 7–250 ms later, a step every 1–2 s). Drawn as derived, that row's
 * height jumped between the block of up to four lines and the one-line Thought
 * row on every step.
 *
 * - A thought takes the preview once it has been the live row for
 *   LIVE_THINKING_PROMOTE_MS (at once if it began long before the list saw
 *   it). One gone sooner stays a Thought row throughout.
 *   (No character threshold: those short thoughts arrive in one chunk, so any
 *   count of a few dozen would promote most of them.)
 * - A shown preview stays LIVE_THINKING_HOLD_MS after a tool row starts, and a
 *   thought that arrives while it is open takes it over at once, so one
 *   preview stays open across thought → tool → thought.
 * - Anything else after the thought (the answer) and the turn's end close it
 *   at once, as before, so long thinking (Claude, Codex) reads as it did.
 *
 * `liveKey` is the derived live row and `liveStartedAtMs` its thought's start
 * (wall clock); `toolIsNewest` says the turn's newest row is a tool (work)
 * row; `scope` (chat and turn) resets everything. The state
 * lives in a ref read during the caller's render, so a streamed token costs no
 * extra render; the one timer wakes the caller only for a promotion or the end
 * of a hold, and is cleared whenever that moment changes.
 */
export function useSteadyLiveThinkingKey(
  liveKey: string | null,
  liveStartedAtMs: number | null,
  toolIsNewest: boolean,
  scope: string | null,
): string | null {
  const stateRef = useRef<SteadyLiveThinkingState | null>(null);
  const [wakes, wake] = useReducer((count: number) => count + 1, 0);
  const now = performance.now();
  let state = stateRef.current;
  if (!state || state.scope !== scope) {
    state = { scope, shown: null, candidate: null, promoteAtMs: now, heldSinceMs: null };
    stateRef.current = state;
  }
  if (liveKey !== state.candidate) {
    state.candidate = liveKey;
    const runningForMs = liveStartedAtMs != null ? Date.now() - liveStartedAtMs : 0;
    state.promoteAtMs = runningForMs >= LIVE_THINKING_ALREADY_RUNNING_MS ? now : now + LIVE_THINKING_PROMOTE_MS;
  }
  let wakeAtMs: number | null = null;
  if (liveKey != null) {
    const previewOpen = state.shown != null
      && (state.heldSinceMs == null || now - state.heldSinceMs < LIVE_THINKING_HOLD_MS);
    if (liveKey === state.shown || previewOpen || now >= state.promoteAtMs) {
      state.shown = liveKey;
      state.heldSinceMs = null;
    } else {
      state.shown = null;
      wakeAtMs = state.promoteAtMs;
    }
  } else if (state.shown != null) {
    if (!toolIsNewest) {
      state.shown = null;
    } else {
      state.heldSinceMs ??= now;
      if (now - state.heldSinceMs < LIVE_THINKING_HOLD_MS) wakeAtMs = state.heldSinceMs + LIVE_THINKING_HOLD_MS;
      else state.shown = null;
    }
  }
  if (state.shown == null) state.heldSinceMs = null;
  // Rounded up: a timer truncates a fractional delay and can fire just before
  // `wakeAtMs`. A wake that still comes early renders the same `wakeAtMs`, so
  // the effect is keyed on the wake count too and arms again.
  useEffect(() => {
    if (wakeAtMs == null) return;
    const timer = setTimeout(wake, Math.max(0, Math.ceil(wakeAtMs - performance.now()) + 1));
    return () => clearTimeout(timer);
  }, [wakeAtMs, wakes]);
  return state.shown;
}

/** `12s`, `1m 05s`. */
export function formatThinkingElapsed(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
}

export { thoughtDurationSeconds } from "./chatThoughtRuns";

/**
 * The tail of a long streaming thought, cut on a paragraph (else line)
 * boundary so markdown is never parsed from the middle of a block. An unclosed
 * code fence in the dropped head reopens so the tail still renders as code.
 */
export function thinkingPreviewCut(text: string, maxChars = THINKING_PREVIEW_TAIL_CHARS): number {
  if (text.length <= maxChars) return 0;
  const floor = text.length - maxChars;
  const paragraph = text.indexOf("\n\n", floor);
  const line = text.indexOf("\n", floor);
  return paragraph >= 0 && paragraph < text.length - 2
    ? paragraph + 2
    : line >= 0 && line < text.length - 1
      ? line + 1
      : Math.floor(floor / THINKING_PREVIEW_CUT_STEP_CHARS) * THINKING_PREVIEW_CUT_STEP_CHARS;
}

export function thinkingPreviewTail(text: string, maxChars = THINKING_PREVIEW_TAIL_CHARS): string {
  const cut = thinkingPreviewCut(text, maxChars);
  if (cut === 0) return text;
  const tail = text.slice(cut);
  const droppedFences = text.slice(0, cut).match(/^\s*```/gm)?.length ?? 0;
  return droppedFences % 2 === 1 ? `\`\`\`\n${tail}` : tail;
}

type FenceIndex = {
  scannedLength: number;
  overlap: string;
  fenceEnds: number[];
  linePrefixWhitespace: boolean;
  linePrefixBackticks: number;
};

function appendFenceIndex(text: string, index: FenceIndex): void {
  // The live provider stream is append-only. Compare a short suffix to detect
  // row replacement without rescanning the full accumulated thought per token.
  const overlapStart = Math.max(0, index.scannedLength - 32);
  const hasSamePrefix = text.length >= index.scannedLength
    && text.slice(overlapStart, index.scannedLength) === index.overlap;
  if (!hasSamePrefix) {
    index.scannedLength = 0;
    index.overlap = "";
    index.fenceEnds.length = 0;
    index.linePrefixWhitespace = true;
    index.linePrefixBackticks = 0;
  }
  for (let cursor = index.scannedLength; cursor < text.length; cursor += 1) {
    const character = text[cursor]!;
    if (character === "\n" || character === "\r") {
      index.linePrefixWhitespace = true;
      index.linePrefixBackticks = 0;
      continue;
    }
    if (!index.linePrefixWhitespace) continue;
    if (character === "`") {
      index.linePrefixBackticks += 1;
      if (index.linePrefixBackticks === 3) {
        index.fenceEnds.push(cursor + 1);
        index.linePrefixWhitespace = false;
      }
    } else if (!/\s/u.test(character)) {
      index.linePrefixWhitespace = false;
    }
  }
  index.scannedLength = text.length;
  index.overlap = text.slice(Math.max(0, text.length - 32));
}

export function countThinkingFencesBeforeCut(fenceEnds: readonly number[], cut: number): number {
  let low = 0;
  let high = fenceEnds.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (fenceEnds[middle]! <= cut) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * The only ticking state: the span re-renders once per second, on the
 * renderer's shared one-second timer rather than an interval of its own, so a
 * transcript holding many thinking blocks runs one timer, not one per block.
 */
function ThinkingElapsed({ startedAtMs }: { startedAtMs: number | null }) {
  const now = useTicker(1_000, startedAtMs != null);
  if (startedAtMs == null) return null;
  return (
    <span className="shrink-0 tabular-nums text-fg/38" data-testid="thinking-elapsed">
      <span aria-hidden className="mr-1.5">·</span>
      {formatThinkingElapsed((now - startedAtMs) / 1000)}
    </span>
  );
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("a, button, input, textarea, select") != null;
}

function hasTextSelection(): boolean {
  const selection = typeof window !== "undefined" ? window.getSelection?.() : null;
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim().length > 0);
}

/** The grey rounded block every open thought draws its full text in. */
export function ThoughtBlock({
  children,
  onToggle,
  className,
}: {
  children: React.ReactNode;
  /** When set, a click (not a text selection or a link) on the block toggles it. */
  onToggle?: () => void;
  className?: string;
}) {
  const toggleable = Boolean(onToggle);
  return (
    <div
      data-testid="thought-block"
      role={toggleable ? "button" : undefined}
      tabIndex={toggleable ? 0 : undefined}
      aria-expanded={toggleable ? true : undefined}
      aria-label={toggleable ? "Collapse thinking" : undefined}
      onClick={toggleable
        ? (event) => {
            if (isInteractiveTarget(event.target) || hasTextSelection()) return;
            onToggle?.();
          }
        : undefined}
      onKeyDown={toggleable
        ? (event) => {
            if (event.target !== event.currentTarget) return;
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onToggle?.();
            }
          }
        : undefined}
      className={cn(
        "ade-thinking-card mt-1.5 rounded-lg px-4 py-3 text-fg/60 text-[length:calc(var(--chat-font-size)*12/14)] leading-relaxed",
        toggleable && "cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-violet-300/40",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Lines the live block grows to before older lines scroll up under the fade. */
export const THINKING_LIVE_MAX_LINES = 4;

/**
 * The growing tail of the live thought, painted at the assistant text's pace.
 * A leaf, like `AssistantTextBody`: the reveal re-renders only this subtree.
 * The reveal runs over the whole text; only the last ~4,000 characters of the
 * revealed part are mounted (`thinkingPreviewTail`), split into a settled
 * prefix and a growing tail so each frame parses only the tail.
 */
const LiveThoughtText = React.memo(function LiveThoughtText({ text }: { text: string }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const fenceIndexRef = useRef<FenceIndex>({
    scannedLength: 0,
    overlap: "",
    fenceEnds: [],
    linePrefixWhitespace: true,
    linePrefixBackticks: 0,
  });
  const revealedLength = useRevealedLength(text, true, hostRef);
  const cut = thinkingPreviewCut(text, THINKING_PREVIEW_TAIL_CHARS);
  appendFenceIndex(text, fenceIndexRef.current);
  const droppedFences = countThinkingFencesBeforeCut(fenceIndexRef.current.fenceEnds, cut);
  const fencePrefix = droppedFences % 2 === 1 ? "```\n" : "";
  const windowText = useMemo(() => text.slice(cut), [text, cut]);
  // Synthetic fence repair is settled; provider characters not yet painted
  // remain at the end of the actual tail.
  const windowRevealed = fencePrefix.length + Math.max(0, windowText.length - (text.length - revealedLength));
  // Constant while the tail's cut point holds; a moved cut starts a fresh split.
  const cutKey = cut;
  const renderedWindowText = `${fencePrefix}${windowText}`;
  return (
    <div ref={hostRef} className="min-w-0">
      <PacedThoughtMarkdown key={cutKey} text={renderedWindowText} revealedLength={windowRevealed} />
    </div>
  );
});

function PacedThoughtMarkdown({ text, revealedLength }: { text: string; revealedLength: number }) {
  const { settled, tail } = useSplitRevealed(text, revealedLength);
  return <MarkdownBlock markdown={settled} tailMarkdown={tail.length > 0 ? tail : undefined} tone="thought" />;
}

/**
 * The live thinking block: the streamed text at the thought's own size, with
 * no box and no empty space. It grows with the text up to four lines
 * (`.ade-thinking-live-viewport`, `max-height: calc(4 * 1lh)`); past that the
 * newest line stays at the bottom and older lines scroll up under a top fade.
 * It scrolls only inside itself (`overflow: hidden`, so it never captures the
 * wheel). Clicking it opens the full text.
 */
function ThinkingLiveBlock({
  text,
  onExpand,
  reducedMotion,
}: {
  text: string;
  onExpand: () => void;
  reducedMotion: boolean;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<number | null>(null);

  /** Marks whether older lines are out of view (the fade); returns the tail offset. */
  const measure = useCallback((node: HTMLDivElement): number => {
    const max = node.scrollHeight - node.clientHeight;
    const overflowing = max >= 1 ? "true" : "false";
    if (node.dataset.overflowing !== overflowing) node.dataset.overflowing = overflowing;
    return max;
  }, []);

  // At most one scroll write per frame, however many deltas or paced reveal
  // steps land in it.
  const follow = useCallback(() => {
    if (frameRef.current != null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      const node = viewportRef.current;
      if (!node) return;
      const max = measure(node);
      if (max >= 1 && Math.abs(node.scrollTop - max) >= 1) node.scrollTop = max;
    });
  }, [measure]);

  // First paint already shows the tail, with no smooth scroll from the top.
  useLayoutEffect(() => {
    const node = viewportRef.current;
    if (!node) return;
    const max = measure(node);
    if (max < 1) return;
    if (typeof node.scrollTo === "function") node.scrollTo({ top: max, behavior: "instant" });
    else node.scrollTop = max;
  }, [measure]);

  // Store deltas. The paced reveal grows the text between deltas without a
  // render here, so the content's own size changes drive the follow as well.
  useLayoutEffect(() => {
    follow();
  }, [follow, text]);

  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => follow());
    observer.observe(content);
    return () => observer.disconnect();
  }, [follow]);

  useEffect(() => () => {
    if (frameRef.current != null) cancelAnimationFrame(frameRef.current);
  }, []);

  return (
    <div
      data-testid="thinking-preview-card"
      role="button"
      tabIndex={0}
      aria-expanded={false}
      aria-label="Show full thinking"
      onClick={(event) => {
        if (isInteractiveTarget(event.target) || hasTextSelection()) return;
        onExpand();
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onExpand();
        }
      }}
      className="mt-0.5 block w-full cursor-pointer rounded-sm pl-[18px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-violet-300/40"
    >
      <div
        ref={viewportRef}
        data-testid="thinking-preview-scroll"
        data-max-lines={THINKING_LIVE_MAX_LINES}
        className={cn(
          "ade-thinking-live-viewport text-[length:calc(var(--chat-font-size)*12/14)] leading-[1.65]",
          !reducedMotion && "ade-thinking-live-smooth",
        )}
      >
        <div ref={contentRef}>
          <LiveThoughtText text={text} />
        </div>
      </div>
    </div>
  );
}

/**
 * The live reasoning row: header plus either the compact live block or, once
 * the reader expands it, the full text in a grey block.
 */
export function ThinkingPreview({
  text,
  label,
  startedAtMs,
  expanded,
  onToggleExpanded,
}: {
  text: string;
  /** Provider/agent display label ("Claude"); null draws plain "Thinking". */
  label: string | null;
  startedAtMs: number | null;
  expanded: boolean;
  onToggleExpanded: () => void;
}) {
  const reducedMotion = usePrefersReducedMotion();
  const heading = label ? `${label} is thinking` : "Thinking";
  const body = text.trim().length ? text : "…";
  return (
    <div className="w-full font-sans" data-testid="thinking-preview">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggleExpanded}
        className="flex max-w-full items-center gap-1.5 py-0.5 text-left text-[length:calc(var(--chat-font-size)*11/14)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-violet-300/40"
      >
        <CircleNotch
          size={12}
          weight="bold"
          aria-hidden
          data-testid="thinking-spinner"
          className={cn("shrink-0 text-fg/45", !reducedMotion && "animate-spin")}
        />
        <span
          data-testid="thinking-heading"
          className={cn("min-w-0 truncate font-medium", reducedMotion ? "text-fg/60" : "ade-thinking-shimmer")}
        >
          {heading}
        </span>
        <ThinkingElapsed startedAtMs={startedAtMs} />
      </button>
      {expanded ? (
        <ThoughtBlock onToggle={onToggleExpanded}>
          <MarkdownBlock markdown={body} tone="thought" />
        </ThoughtBlock>
      ) : (
        <ThinkingLiveBlock text={body} onExpand={onToggleExpanded} reducedMotion={reducedMotion} />
      )}
    </div>
  );
}
