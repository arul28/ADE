import { memo, useEffect, useLayoutEffect, useRef, useState, type RefObject, type TransitionEvent } from "react";
import { useWindowFocused } from "../../lib/windowFocus";
import { alignLoopsToBeat } from "../../lib/workBeat";
import { cn } from "./cn";
import {
  GLYPH_CELL_H,
  GLYPH_CELL_W,
  GLYPH_FRAMES,
  getActivityGlyphStrip,
  type DaexActivityKind,
} from "./daexActivityGlyph";

export type { DaexActivityKind } from "./daexActivityGlyph";

const ActivityGlyphStrip = memo(function ActivityGlyphStrip({
  activity,
  resting,
  className,
  "data-testid": testId,
  rootRef,
}: {
  activity: DaexActivityKind;
  resting: boolean;
  className?: string;
  "data-testid"?: string;
  rootRef?: RefObject<HTMLSpanElement>;
}) {
  const strip = getActivityGlyphStrip(activity);
  return (
    <span
      ref={rootRef}
      data-testid={testId}
      data-activity-kind={activity}
      data-resting={resting ? "true" : undefined}
      data-loop-clock="off"
      className={cn(
        "ade-activity-glyph relative inline-block h-[1.2em] w-[1.6em] shrink-0 overflow-hidden",
        className,
      )}
      aria-hidden
    >
      {/* An HTML box moves the strip: Chrome cannot composite a transform on an `<svg>` element. */}
      <span className="ade-thinking-glyph-strip absolute inset-y-0 left-0">
        <svg
          viewBox={`0 0 ${GLYPH_CELL_W * GLYPH_FRAMES} ${GLYPH_CELL_H}`}
          className="h-full w-full"
          fill="none"
        >
          {strip.map((frame, index) => (
            <g key={index}>
              {frame.strokes.map((stroke, strokeIdx) => (
                <path
                  key={strokeIdx}
                  d={stroke.d}
                  stroke="currentColor"
                  strokeOpacity={stroke.opacity}
                  strokeWidth={stroke.strokeWidth}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ))}
              {frame.eyes?.map((eye, eyeIdx) => (
                <ellipse
                  key={eyeIdx}
                  cx={eye.cx}
                  cy={eye.cy}
                  rx={eye.rx}
                  ry={eye.ry}
                  fill="currentColor"
                  fillOpacity={eye.opacity}
                />
              ))}
            </g>
          ))}
        </svg>
      </span>
    </span>
  );
});

const ManagedActivityGlyph = memo(function ManagedActivityGlyph({
  activity,
  className,
  "data-testid": testId,
}: {
  activity: DaexActivityKind;
  className?: string;
  "data-testid"?: string;
}) {
  const focused = useWindowFocused();
  const rootRef = useRef<HTMLSpanElement>(null);
  const onScreen = useOnScreen(rootRef);
  const resting = !focused || !onScreen;

  useLayoutEffect(() => {
    if (!resting) alignLoopsToBeat(rootRef.current);
  }, [resting, activity]);

  return (
    <ActivityGlyphStrip
      rootRef={rootRef}
      activity={activity}
      resting={resting}
      className={className}
      data-testid={testId}
    />
  );
});

/**
 * Standalone DAEX æ-morph activity glyph.
 *
 * Pre-baked as an 80-frame horizontal SVG strip (4 s at 20 fps — the shared
 * 50 ms `workBeat` in `lib/workBeat.ts`) slid behind a one-frame window by a
 * compositor-only `translateX` on an HTML `<span>` wrapper (Chromium cannot
 * composite a transform on `<svg>` directly). Zero main-thread JS per frame,
 * zero path-morph repaints, and stays off the stepped loop clock
 * (`data-loop-clock="off"`).
 *
 * When the window is unfocused or the glyph is scrolled off-screen
 * (`data-resting`), the CSS loop is removed so nobody pays frames for a hidden
 * indicator; frame 0 is the crisp resting DAEX "æ" mark.
 */
export const ActivityGlyph = memo(function ActivityGlyph({
  activity = "working",
  resting: restingProp,
  className,
  "data-testid": testId,
}: {
  activity?: DaexActivityKind;
  /** Pass when an ancestor already tracks focus + visibility; otherwise tracked internally. */
  resting?: boolean;
  className?: string;
  "data-testid"?: string;
}) {
  if (restingProp !== undefined) {
    return (
      <ActivityGlyphStrip
        activity={activity}
        resting={restingProp}
        className={className}
        data-testid={testId}
      />
    );
  }
  return (
    <ManagedActivityGlyph
      activity={activity}
      className={className}
      data-testid={testId}
    />
  );
});

/**
 * A live agent working status: the DAEX æ-morph glyph for the current activity
 * paired with a compositor-sheened label.
 *
 * Every loop runs at 20 steps/s on the shared 50 ms `workBeat`, moving only
 * `transform` so the compositor draws one frame for the glyph, the sheen, and
 * every other live indicator on screen. Auto-rests (`data-resting`) when DAEX
 * is unfocused or the indicator is scrolled out of view.
 */
export const ThinkingIndicator = memo(function ThinkingIndicator({
  label,
  activity = "working",
  className,
}: {
  label: string;
  activity?: DaexActivityKind;
  className?: string;
}) {
  const focused = useWindowFocused();
  const rootRef = useRef<HTMLSpanElement>(null);
  const onScreen = useOnScreen(rootRef);
  const resting = !focused || !onScreen;
  // The loops start when the indicator mounts, when a new label or activity
  // lands, and when the rest ends (they were `animation: none`). Each time
  // they align to the 50 ms beat before their first frame, so their steps
  // share frames with each other and with every other working loop.
  useLayoutEffect(() => {
    if (!resting) alignLoopsToBeat(rootRef.current);
  }, [resting, label, activity]);
  // The label's box glides to each new label's width (CSS `width` transition),
  // so the text after the indicator (the elapsed timer) slides once instead of
  // jumping on every swap. The width is set in em so a chat font-size change
  // scales it with the text.
  const boxRef = useRef<HTMLSpanElement>(null);
  // The label's text alone: the label span also holds the sheen window
  // (absolute, 250% wide), which would count in the span's scrollWidth.
  const textRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const box = boxRef.current;
    const text = textRef.current;
    if (!box || !text) return;
    // offsetWidth, not getBoundingClientRect: an ancestor's transform (a list
    // entrance) would scale the rect.
    const textWidth = text.offsetWidth;
    // Not laid out (a hidden pane): let the box size itself until it is.
    if (textWidth === 0) {
      box.style.width = "";
      delete box.dataset.growing;
      return;
    }
    const style = getComputedStyle(box);
    const fontSize = Number.parseFloat(style.fontSize) || 14;
    const nextEm = (textWidth + 1) / fontSize;
    const nextWidth = `${nextEm}em`;
    if (box.style.width === nextWidth) return;
    // While it grows, the new label is clipped, not shown as "Calling to…".
    // With no transition (reduced motion) no transitionend would clear it.
    const animates = style.transitionDuration.split(",").some((value) => Number.parseFloat(value) > 0);
    if (animates && box.style.width && Number.parseFloat(box.style.width) < nextEm) box.dataset.growing = "true";
    else delete box.dataset.growing;
    box.style.width = nextWidth;
  }, [label]);
  return (
    <span
      ref={rootRef}
      className={cn("ade-thinking-indicator inline-flex min-w-0 items-center gap-[0.45em]", className)}
      data-resting={resting ? "true" : undefined}
      data-activity-kind={activity}
      data-loop-clock="off"
    >
      <ActivityGlyphStrip activity={activity} resting={resting} />
      <span
        ref={boxRef}
        className="ade-thinking-label-box min-w-0"
        onTransitionEnd={endGrowing}
      >
        <span key={label} className="ade-thinking-label relative inline-block max-w-full truncate align-top font-medium">
          <span ref={textRef}>{label}</span>
          {/* The bright copy is the window's `::before` (`content: attr(data-label)`), so the label's text is in the DOM once. */}
          <span className="ade-thinking-sheen-window" data-label={label} aria-hidden />
        </span>
      </span>
    </span>
  );
});

function endGrowing(event: TransitionEvent<HTMLSpanElement>): void {
  if (event.propertyName === "width") delete event.currentTarget.dataset.growing;
}

/**
 * False while the element is outside the viewport or clipped away by a
 * scroller, and inside a `display: none` or `content-visibility: hidden`
 * surface. True until the first answer, and always where the browser has no
 * IntersectionObserver, so the loops never start late.
 */
function useOnScreen(ref: RefObject<Element | null>): boolean {
  const [onScreen, setOnScreen] = useState(true);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver !== "function") return undefined;
    const observer = new IntersectionObserver((entries) => {
      const latest = entries[entries.length - 1];
      if (latest) setOnScreen(latest.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return onScreen;
}
