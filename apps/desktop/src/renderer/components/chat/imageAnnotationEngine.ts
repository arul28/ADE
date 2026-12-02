/**
 * The pure model behind the chat image annotator.
 *
 * Every mark is stored in the image's natural pixel space (the full original
 * image, before any crop). A crop is one more rect in that space, so cropping,
 * un-cropping and undoing a crop never moves a mark. Stroke widths are stored
 * in natural pixels too, sized at creation from the space the user saw
 * (`annotationScale`), so a 4K retina screenshot and a 600px crop both get
 * strokes that look the same weight on screen.
 *
 * Geometry is produced once, as SVG path strings, and used twice: the live
 * preview draws them in an `<svg>`, and the flattener strokes the same strings
 * on a canvas through `Path2D`. What the user sees is what the PNG gets.
 *
 * Nothing here touches React. The only DOM use is `flattenAnnotationsToPng`
 * and `createMosaicDataUrl`, which need a canvas.
 */

export type AnnotationTool =
  | "pen"
  | "highlighter"
  | "arrow"
  | "rectangle"
  | "ellipse"
  | "text"
  | "callout"
  | "blur"
  | "crop"
  | "eraser";

export type AnnotationPoint = { x: number; y: number };
export type AnnotationRect = { x: number; y: number; width: number; height: number };

export type AnnotationStrokePreset = "thin" | "medium" | "thick";

/** Reference widths (at a 1000px long edge) for each stroke preset. */
export const ANNOTATION_STROKE_PRESETS: ReadonlyArray<{ id: AnnotationStrokePreset; label: string; width: number }> = [
  { id: "thin", label: "Thin", width: 2 },
  { id: "medium", label: "Medium", width: 4 },
  { id: "thick", label: "Thick", width: 8 },
];

/**
 * Screenshot markup colours: each reads on both a dark and a light capture.
 * The first is the default.
 */
export const ANNOTATION_COLORS: ReadonlyArray<{ id: string; label: string; value: string }> = [
  { id: "red", label: "Red", value: "#FF453A" },
  { id: "amber", label: "Amber", value: "#FFD60A" },
  { id: "green", label: "Green", value: "#30D158" },
  { id: "blue", label: "Blue", value: "#0A84FF" },
  { id: "violet", label: "Violet", value: "#BF5AF2" },
  { id: "white", label: "White", value: "#FFFFFF" },
  { id: "black", label: "Black", value: "#1C1C1E" },
];

export const HIGHLIGHTER_OPACITY = 0.38;
const HIGHLIGHTER_WIDTH_MULTIPLIER = 4;
const HISTORY_LIMIT = 100;
/** The font every text label and callout number uses, in preview and output alike. */
export const ANNOTATION_FONT_FAMILY = `-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`;
const TEXT_LINE_HEIGHT = 1.25;

type MarkBase = {
  id: string;
  color: string;
  /** Stroke width in natural image pixels. */
  size: number;
};

export type FreehandMark = MarkBase & { kind: "pen" | "highlighter"; points: AnnotationPoint[] };
export type ArrowMark = MarkBase & { kind: "arrow"; from: AnnotationPoint; to: AnnotationPoint };
export type BoxMark = MarkBase & { kind: "rectangle" | "ellipse" | "blur"; rect: AnnotationRect };
export type TextMark = MarkBase & { kind: "text"; at: AnnotationPoint; text: string; fontSize: number };
export type CalloutMark = MarkBase & { kind: "callout"; at: AnnotationPoint; number: number; radius: number };

export type AnnotationMark = FreehandMark | ArrowMark | BoxMark | TextMark | CalloutMark;

/** One snapshot of the picture: what the next PNG would contain. */
export type AnnotationDocument = {
  /** Natural size of the original image. */
  width: number;
  height: number;
  marks: readonly AnnotationMark[];
  /** Active crop in natural pixels, or null for the whole image. */
  crop: AnnotationRect | null;
};

/** The document plus its undo and redo stacks. Every update returns a new state. */
export type AnnotationState = {
  doc: AnnotationDocument;
  past: readonly AnnotationDocument[];
  future: readonly AnnotationDocument[];
};

// ---------------------------------------------------------------------------
// State and history
// ---------------------------------------------------------------------------

export function createAnnotationState(width: number, height: number): AnnotationState {
  return {
    doc: { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)), marks: [], crop: null },
    past: [],
    future: [],
  };
}

function commit(state: AnnotationState, doc: AnnotationDocument): AnnotationState {
  if (doc === state.doc) return state;
  const past = [...state.past, state.doc];
  if (past.length > HISTORY_LIMIT) past.splice(0, past.length - HISTORY_LIMIT);
  return { doc, past, future: [] };
}

export function addMark(state: AnnotationState, mark: AnnotationMark): AnnotationState {
  return commit(state, { ...state.doc, marks: [...state.doc.marks, mark] });
}

/** Removes every listed mark as one undo step; no-op when none of them exist. */
export function eraseMarks(state: AnnotationState, ids: Iterable<string>): AnnotationState {
  const remove = new Set(ids);
  if (remove.size === 0) return state;
  const marks = state.doc.marks.filter((mark) => !remove.has(mark.id));
  if (marks.length === state.doc.marks.length) return state;
  return commit(state, { ...state.doc, marks });
}

/** Removes every mark (the crop stays). One undo step; no-op on an empty picture. */
export function clearMarks(state: AnnotationState): AnnotationState {
  if (state.doc.marks.length === 0) return state;
  return commit(state, { ...state.doc, marks: [] });
}

/** Applies a crop (null resets to the whole image). A crop equal to the current one is a no-op. */
export function setCrop(state: AnnotationState, crop: AnnotationRect | null): AnnotationState {
  const next = crop ? normalizeCrop(crop, state.doc) : null;
  const current = state.doc.crop;
  if (next && isFullImage(next, state.doc)) {
    if (!current) return state;
    return commit(state, { ...state.doc, crop: null });
  }
  if (rectsEqual(next, current)) return state;
  return commit(state, { ...state.doc, crop: next });
}

export function undo(state: AnnotationState): AnnotationState {
  const previous = state.past[state.past.length - 1];
  if (!previous) return state;
  return { doc: previous, past: state.past.slice(0, -1), future: [state.doc, ...state.future] };
}

export function redo(state: AnnotationState): AnnotationState {
  const [next, ...rest] = state.future;
  if (!next) return state;
  return { doc: next, past: [...state.past, state.doc], future: rest };
}

export const canUndo = (state: AnnotationState): boolean => state.past.length > 0;
export const canRedo = (state: AnnotationState): boolean => state.future.length > 0;

/** True when the picture differs from a plain copy of the original image. */
export function hasEdits(doc: AnnotationDocument): boolean {
  return doc.marks.length > 0 || doc.crop != null;
}

/** The next callout number: one past the highest on the picture, so an erased or undone badge frees its number. */
export function nextCalloutNumber(doc: AnnotationDocument): number {
  let max = 0;
  for (const mark of doc.marks) if (mark.kind === "callout" && mark.number > max) max = mark.number;
  return max + 1;
}

let markCounter = 0;
export function createMarkId(): string {
  markCounter += 1;
  return `m${Date.now().toString(36)}${markCounter.toString(36)}`;
}

// ---------------------------------------------------------------------------
// Space and sizing
// ---------------------------------------------------------------------------

/** The rect the output covers: the crop, or the whole image. */
export function outputBounds(doc: AnnotationDocument): AnnotationRect {
  return doc.crop ?? { x: 0, y: 0, width: doc.width, height: doc.height };
}

/**
 * Natural pixels per reference pixel for a space this size. A 1000px long
 * edge is 1:1; a 4K capture is ~3.8; a small crop never goes below 0.5 so a
 * thin stroke stays visible.
 */
export function annotationScale(bounds: { width: number; height: number }): number {
  return Math.max(0.5, Math.max(bounds.width, bounds.height) / 1000);
}

export function strokeWidthFor(preset: AnnotationStrokePreset, bounds: { width: number; height: number }): number {
  const reference = ANNOTATION_STROKE_PRESETS.find((entry) => entry.id === preset)?.width ?? 4;
  return reference * annotationScale(bounds);
}

/** Text size in natural px for a stroke width: thin 14, medium 20, thick 28 (reference px). */
export function fontSizeForStroke(strokeWidth: number, bounds: { width: number; height: number }): number {
  const scale = annotationScale(bounds);
  const reference = strokeWidth / scale;
  return (reference <= 2 ? 14 : reference <= 4 ? 20 : 28) * scale;
}

export function calloutRadiusForStroke(strokeWidth: number, bounds: { width: number; height: number }): number {
  const scale = annotationScale(bounds);
  const reference = strokeWidth / scale;
  return (reference <= 2 ? 10 : reference <= 4 ? 13 : 17) * scale;
}

/** The highlighter's drawn width for a stored stroke width. */
export function highlighterWidth(size: number): number {
  return size * HIGHLIGHTER_WIDTH_MULTIPLIER;
}

export function clampPoint(point: AnnotationPoint, bounds: AnnotationRect): AnnotationPoint {
  return {
    x: clamp(point.x, bounds.x, bounds.x + bounds.width),
    y: clamp(point.y, bounds.y, bounds.y + bounds.height),
  };
}

/** A positive-size rect from two corners. */
export function rectFromPoints(a: AnnotationPoint, b: AnnotationPoint): AnnotationRect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

/** Shift-drag: a square from the anchor, in the drag's direction. */
export function constrainSquare(anchor: AnnotationPoint, point: AnnotationPoint): AnnotationPoint {
  const dx = point.x - anchor.x;
  const dy = point.y - anchor.y;
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  return { x: anchor.x + Math.sign(dx || 1) * side, y: anchor.y + Math.sign(dy || 1) * side };
}

/** Shift-drag: snap a line to the nearest 45°. */
export function constrainAngle(anchor: AnnotationPoint, point: AnnotationPoint): AnnotationPoint {
  const dx = point.x - anchor.x;
  const dy = point.y - anchor.y;
  const length = Math.hypot(dx, dy);
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;
  return { x: anchor.x + Math.cos(angle) * length, y: anchor.y + Math.sin(angle) * length };
}

/** The crop a user can apply: inside the image, at least 8px each way, whole pixels. */
export function normalizeCrop(rect: AnnotationRect, doc: { width: number; height: number }): AnnotationRect {
  const x0 = clamp(Math.round(Math.min(rect.x, rect.x + rect.width)), 0, doc.width - 1);
  const y0 = clamp(Math.round(Math.min(rect.y, rect.y + rect.height)), 0, doc.height - 1);
  const x1 = clamp(Math.round(Math.max(rect.x, rect.x + rect.width)), x0 + 1, doc.width);
  const y1 = clamp(Math.round(Math.max(rect.y, rect.y + rect.height)), y0 + 1, doc.height);
  const minSize = Math.min(8, doc.width, doc.height);
  let width = Math.max(x1 - x0, minSize);
  let height = Math.max(y1 - y0, minSize);
  width = Math.min(width, doc.width);
  height = Math.min(height, doc.height);
  return { x: Math.min(x0, doc.width - width), y: Math.min(y0, doc.height - height), width, height };
}

export type CropHandle = "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/** Drags one crop handle (or the whole rect, for "move") by a delta in natural px. */
export function dragCropHandle(
  start: AnnotationRect,
  handle: CropHandle,
  delta: AnnotationPoint,
  doc: { width: number; height: number },
): AnnotationRect {
  const minSize = Math.min(8, doc.width, doc.height);
  if (handle === "move") {
    return {
      ...start,
      x: clamp(start.x + delta.x, 0, doc.width - start.width),
      y: clamp(start.y + delta.y, 0, doc.height - start.height),
    };
  }
  let left = start.x;
  let top = start.y;
  let right = start.x + start.width;
  let bottom = start.y + start.height;
  if (handle.includes("w")) left = clamp(left + delta.x, 0, right - minSize);
  if (handle.includes("e")) right = clamp(right + delta.x, left + minSize, doc.width);
  if (handle.includes("n")) top = clamp(top + delta.y, 0, bottom - minSize);
  if (handle.includes("s")) bottom = clamp(bottom + delta.y, top + minSize, doc.height);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

// ---------------------------------------------------------------------------
// Geometry (SVG path strings, shared by the preview and the flattener)
// ---------------------------------------------------------------------------

const fmt = (value: number): string => (Math.round(value * 100) / 100).toString();

/**
 * A freehand stroke through its points as midpoint quadratic Béziers: each
 * sampled point becomes a control point and the curve passes through the
 * midpoints between samples, so the line is smooth instead of a polyline.
 */
export function smoothStrokePath(points: readonly AnnotationPoint[]): string {
  if (points.length === 0) return "";
  const first = points[0]!;
  if (points.length === 1) return `M${fmt(first.x)} ${fmt(first.y)}L${fmt(first.x)} ${fmt(first.y)}`;
  if (points.length === 2) {
    const last = points[1]!;
    return `M${fmt(first.x)} ${fmt(first.y)}L${fmt(last.x)} ${fmt(last.y)}`;
  }
  let d = `M${fmt(first.x)} ${fmt(first.y)}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const control = points[i]!;
    const next = points[i + 1]!;
    d += `Q${fmt(control.x)} ${fmt(control.y)} ${fmt((control.x + next.x) / 2)} ${fmt((control.y + next.y) / 2)}`;
  }
  const last = points[points.length - 1]!;
  d += `L${fmt(last.x)} ${fmt(last.y)}`;
  return d;
}

/**
 * Appends a pointer sample unless it is closer than `minDistance` to the last
 * one, which keeps paths small and stops jitter from roughening a slow stroke.
 */
export function appendStrokePoint(
  points: AnnotationPoint[],
  point: AnnotationPoint,
  minDistance: number,
): boolean {
  const last = points[points.length - 1];
  if (last && Math.hypot(point.x - last.x, point.y - last.y) < minDistance) return false;
  points.push(point);
  return true;
}

export type ArrowGeometry = {
  /** The shaft, ending at the head's base so the tip stays a sharp point. */
  shaft: string;
  /** The filled head triangle. */
  head: string;
  tip: AnnotationPoint;
  left: AnnotationPoint;
  right: AnnotationPoint;
};

const ARROW_HEAD_ANGLE = (28 * Math.PI) / 180;

/**
 * An arrow whose head is proportional to its stroke and never longer than
 * 45% of the arrow. Near an edge the head shrinks (down to a floor) until both
 * wings are inside `bounds`, so it is never clipped into a stub.
 */
export function arrowGeometry(
  from: AnnotationPoint,
  to: AnnotationPoint,
  size: number,
  bounds?: AnnotationRect,
): ArrowGeometry {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  const angle = Math.atan2(dy, dx);
  const ideal = size * 3.2 + 8 * Math.max(0.5, size / 4);
  let headLength = Math.min(ideal, length * 0.45);
  const floor = Math.min(headLength, Math.max(size * 1.6, 4));
  const wings = (len: number) => ({
    left: { x: to.x - len * Math.cos(angle - ARROW_HEAD_ANGLE), y: to.y - len * Math.sin(angle - ARROW_HEAD_ANGLE) },
    right: { x: to.x - len * Math.cos(angle + ARROW_HEAD_ANGLE), y: to.y - len * Math.sin(angle + ARROW_HEAD_ANGLE) },
  });
  let { left, right } = wings(headLength);
  if (bounds) {
    const inside = (p: AnnotationPoint) =>
      p.x >= bounds.x && p.x <= bounds.x + bounds.width && p.y >= bounds.y && p.y <= bounds.y + bounds.height;
    while ((!inside(left) || !inside(right)) && headLength > floor) {
      headLength = Math.max(floor, headLength * 0.85);
      ({ left, right } = wings(headLength));
    }
  }
  // The shaft stops a little inside the head so the round cap never pokes past the tip.
  const baseDistance = Math.max(0, length - headLength * Math.cos(ARROW_HEAD_ANGLE) * 0.8);
  const base = length > 0
    ? { x: from.x + (dx / length) * baseDistance, y: from.y + (dy / length) * baseDistance }
    : from;
  return {
    shaft: `M${fmt(from.x)} ${fmt(from.y)}L${fmt(base.x)} ${fmt(base.y)}`,
    head: `M${fmt(to.x)} ${fmt(to.y)}L${fmt(left.x)} ${fmt(left.y)}L${fmt(right.x)} ${fmt(right.y)}Z`,
    tip: to,
    left,
    right,
  };
}

/** A stroked rectangle with slightly rounded corners (radius follows the stroke). */
export function rectanglePath(rect: AnnotationRect, size: number): string {
  const r = Math.min(size * 1.5, rect.width / 2, rect.height / 2);
  const { x, y, width: w, height: h } = rect;
  if (r <= 0.01) return `M${fmt(x)} ${fmt(y)}H${fmt(x + w)}V${fmt(y + h)}H${fmt(x)}Z`;
  return [
    `M${fmt(x + r)} ${fmt(y)}`,
    `H${fmt(x + w - r)}`,
    `A${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(x + w)} ${fmt(y + r)}`,
    `V${fmt(y + h - r)}`,
    `A${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(x + w - r)} ${fmt(y + h)}`,
    `H${fmt(x + r)}`,
    `A${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(x)} ${fmt(y + h - r)}`,
    `V${fmt(y + r)}`,
    `A${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(x + r)} ${fmt(y)}`,
    "Z",
  ].join("");
}

export function ellipsePath(rect: AnnotationRect): string {
  const rx = Math.max(rect.width / 2, 0.5);
  const ry = Math.max(rect.height / 2, 0.5);
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  return `M${fmt(cx - rx)} ${fmt(cy)}A${fmt(rx)} ${fmt(ry)} 0 1 0 ${fmt(cx + rx)} ${fmt(cy)}A${fmt(rx)} ${fmt(ry)} 0 1 0 ${fmt(cx - rx)} ${fmt(cy)}Z`;
}

/** Relative luminance (0..1) of a `#RRGGBB` colour. */
export function colorLuminance(hex: string): number {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return 0;
  const value = parseInt(match[1]!, 16);
  const channel = (shift: number) => {
    const c = ((value >> shift) & 0xff) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
}

/** The outline (or badge number) colour that stands out against `hex`. */
export function contrastColor(hex: string): string {
  return colorLuminance(hex) > 0.45 ? "#111111" : "#FFFFFF";
}

export type TextMeasure = (text: string, fontSize: number) => number;

/** A width guess for when no canvas is around (tests, a renderer without 2D). */
export const approximateTextMeasure: TextMeasure = (text, fontSize) => text.length * fontSize * 0.56;

export type TextLayout = {
  lines: string[];
  x: number;
  /** Baseline y of the first line. */
  y: number;
  lineHeight: number;
  width: number;
  height: number;
  /** Outline width drawn behind the fill. */
  outline: number;
};

/**
 * Lays a label out inside `bounds`: words wrap at the space left to the right
 * edge (or the whole width, when that is too narrow), a word longer than a
 * line breaks by characters, and the box shifts left/up so it never spills
 * past the image's edge.
 */
export function layoutTextLabel(
  mark: Pick<TextMark, "at" | "text" | "fontSize">,
  bounds: AnnotationRect,
  measure: TextMeasure = approximateTextMeasure,
): TextLayout {
  const { fontSize } = mark;
  const outline = Math.max(2, fontSize * 0.16);
  const pad = outline;
  const rightRoom = bounds.x + bounds.width - mark.at.x - pad;
  const maxWidth = Math.max(fontSize * 2, rightRoom >= Math.min(bounds.width * 0.35, fontSize * 8) ? rightRoom : bounds.width - pad * 2);
  const lines: string[] = [];
  for (const paragraph of mark.text.replace(/\r\n?/g, "\n").split("\n")) {
    const words = paragraph.split(/(\s+)/).filter((part) => part.length > 0);
    let line = "";
    for (const word of words) {
      const candidate = line + word;
      if (measure(candidate.trimEnd(), fontSize) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line.trim() !== "") lines.push(line.trimEnd());
      line = "";
      if (/^\s+$/.test(word)) continue;
      if (measure(word, fontSize) <= maxWidth) {
        line = word;
        continue;
      }
      // A single word wider than a line: break it by characters.
      for (const char of word) {
        if (line !== "" && measure(line + char, fontSize) > maxWidth) {
          lines.push(line);
          line = "";
        }
        line += char;
      }
    }
    lines.push(line.trimEnd());
  }
  const lineHeight = fontSize * TEXT_LINE_HEIGHT;
  const width = Math.min(maxWidth, Math.max(0, ...lines.map((line) => measure(line, fontSize))));
  const height = lines.length * lineHeight;
  const x = clamp(mark.at.x, bounds.x + pad, Math.max(bounds.x + pad, bounds.x + bounds.width - pad - width));
  const top = clamp(mark.at.y - lineHeight / 2, bounds.y + pad, Math.max(bounds.y + pad, bounds.y + bounds.height - pad - height));
  return { lines, x, y: top + fontSize * 0.95, lineHeight, width, height, outline };
}

export function annotationFont(fontSize: number): string {
  return `600 ${fmt(fontSize)}px ${ANNOTATION_FONT_FAMILY}`;
}

/** A callout's centre, pulled inside `bounds` so the whole badge shows. */
export function calloutCenter(mark: Pick<CalloutMark, "at" | "radius">, bounds: AnnotationRect): AnnotationPoint {
  const r = mark.radius * 1.15;
  return {
    x: clamp(mark.at.x, bounds.x + r, Math.max(bounds.x + r, bounds.x + bounds.width - r)),
    y: clamp(mark.at.y, bounds.y + r, Math.max(bounds.y + r, bounds.y + bounds.height - r)),
  };
}

// ---------------------------------------------------------------------------
// Hit testing (the eraser)
// ---------------------------------------------------------------------------

/**
 * Lower ranks win. A precise, small mark (a callout, a label, a thin arrow)
 * beats a stroke or shape that merely passes nearby, and a blur region, which
 * is hit anywhere inside it, comes last, so a thin arrow drawn over a redaction
 * or across a freehand loop can still be erased.
 */
const HIT_RANK: Record<AnnotationMark["kind"], number> = {
  callout: 0,
  text: 0,
  arrow: 1,
  pen: 2,
  highlighter: 2,
  rectangle: 2,
  ellipse: 2,
  blur: 3,
};

function distanceToSegment(p: AnnotationPoint, a: AnnotationPoint, b: AnnotationPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function distanceToPolyline(p: AnnotationPoint, points: readonly AnnotationPoint[]): number {
  if (points.length === 1) return Math.hypot(p.x - points[0]!.x, p.y - points[0]!.y);
  let best = Infinity;
  for (let i = 1; i < points.length; i += 1) best = Math.min(best, distanceToSegment(p, points[i - 1]!, points[i]!));
  return best;
}

function distanceToRectOutline(p: AnnotationPoint, r: AnnotationRect): number {
  const corners = [
    { x: r.x, y: r.y },
    { x: r.x + r.width, y: r.y },
    { x: r.x + r.width, y: r.y + r.height },
    { x: r.x, y: r.y + r.height },
  ];
  return distanceToPolyline(p, [...corners, corners[0]!]);
}

function distanceToEllipseOutline(p: AnnotationPoint, r: AnnotationRect): number {
  const rx = Math.max(r.width / 2, 0.5);
  const ry = Math.max(r.height / 2, 0.5);
  const cx = r.x + rx;
  const cy = r.y + ry;
  // Distance along the ray from the centre: exact for circles, close for ellipses.
  const nx = (p.x - cx) / rx;
  const ny = (p.y - cy) / ry;
  const k = Math.hypot(nx, ny);
  if (k === 0) return Math.min(rx, ry);
  return Math.abs(k - 1) * Math.hypot(p.x - cx, p.y - cy) / k;
}

function insideRect(p: AnnotationPoint, r: AnnotationRect, slack = 0): boolean {
  return p.x >= r.x - slack && p.x <= r.x + r.width + slack && p.y >= r.y - slack && p.y <= r.y + r.height + slack;
}

/** How far `point` is from `mark`'s ink, or Infinity when it is not a hit within `tolerance`. */
export function markHitDistance(
  mark: AnnotationMark,
  point: AnnotationPoint,
  tolerance: number,
  bounds: AnnotationRect,
  measure: TextMeasure = approximateTextMeasure,
): number {
  switch (mark.kind) {
    case "pen":
    case "highlighter": {
      const half = (mark.kind === "highlighter" ? highlighterWidth(mark.size) : mark.size) / 2;
      const distance = distanceToPolyline(point, mark.points) - half;
      return distance <= tolerance ? Math.max(0, distance) : Infinity;
    }
    case "arrow": {
      const geometry = arrowGeometry(mark.from, mark.to, mark.size, bounds);
      const distance = Math.min(
        distanceToSegment(point, mark.from, mark.to) - mark.size / 2,
        distanceToPolyline(point, [geometry.left, geometry.tip, geometry.right]),
      );
      return distance <= tolerance ? Math.max(0, distance) : Infinity;
    }
    case "rectangle": {
      const distance = distanceToRectOutline(point, mark.rect) - mark.size / 2;
      return distance <= tolerance ? Math.max(0, distance) : Infinity;
    }
    case "ellipse": {
      const distance = distanceToEllipseOutline(point, mark.rect) - mark.size / 2;
      return distance <= tolerance ? Math.max(0, distance) : Infinity;
    }
    case "blur":
      return insideRect(point, mark.rect, tolerance) ? 0 : Infinity;
    case "text": {
      const layout = layoutTextLabel(mark, bounds, measure);
      const box = { x: layout.x, y: layout.y - mark.fontSize * 0.95, width: layout.width, height: layout.height };
      return insideRect(point, box, tolerance) ? 0 : Infinity;
    }
    case "callout": {
      const center = calloutCenter(mark, bounds);
      const distance = Math.hypot(point.x - center.x, point.y - center.y) - mark.radius;
      return distance <= tolerance ? Math.max(0, distance) : Infinity;
    }
  }
}

/**
 * The mark the eraser takes at `point`: lowest `HIT_RANK` first, then the
 * nearest, then the topmost. Null when nothing is within `tolerance`.
 */
export function hitTestMarks(
  marks: readonly AnnotationMark[],
  point: AnnotationPoint,
  tolerance: number,
  bounds: AnnotationRect,
  measure: TextMeasure = approximateTextMeasure,
): AnnotationMark | null {
  let best: { mark: AnnotationMark; rank: number; distance: number } | null = null;
  for (let i = marks.length - 1; i >= 0; i -= 1) {
    const mark = marks[i]!;
    const distance = markHitDistance(mark, point, tolerance, bounds, measure);
    if (!Number.isFinite(distance)) continue;
    const rank = HIT_RANK[mark.kind];
    if (!best || rank < best.rank || (rank === best.rank && distance < best.distance)) {
      best = { mark, rank, distance };
    }
  }
  return best?.mark ?? null;
}

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

/** Mosaic block size for an image: coarse enough that small text cannot be read back. */
export function mosaicBlockSize(doc: { width: number; height: number }): number {
  return Math.max(8, Math.round(Math.max(doc.width, doc.height) / 90));
}

type PixelBuffer = { data: Uint8ClampedArray; width: number; height: number };

/**
 * Pixelates `rect` of `pixels` in place: every block of the grid (anchored at
 * `gridOrigin`, so the preview's mosaic lines up with the output's) is filled
 * with its average colour. The original pixels are overwritten, so nothing
 * under a redaction can be recovered from the PNG.
 */
export function pixelateRegion(
  pixels: PixelBuffer,
  rect: AnnotationRect,
  blockSize: number,
  gridOrigin: AnnotationPoint = { x: 0, y: 0 },
): void {
  const x0 = clamp(Math.floor(rect.x), 0, pixels.width);
  const y0 = clamp(Math.floor(rect.y), 0, pixels.height);
  const x1 = clamp(Math.ceil(rect.x + rect.width), 0, pixels.width);
  const y1 = clamp(Math.ceil(rect.y + rect.height), 0, pixels.height);
  if (x1 <= x0 || y1 <= y0) return;
  const size = Math.max(1, Math.round(blockSize));
  const startX = gridOrigin.x + Math.floor((x0 - gridOrigin.x) / size) * size;
  const startY = gridOrigin.y + Math.floor((y0 - gridOrigin.y) / size) * size;
  const { data, width } = pixels;
  for (let by = startY; by < y1; by += size) {
    const cy0 = Math.max(by, y0);
    const cy1 = Math.min(by + size, y1);
    for (let bx = startX; bx < x1; bx += size) {
      const cx0 = Math.max(bx, x0);
      const cx1 = Math.min(bx + size, x1);
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let count = 0;
      for (let y = cy0; y < cy1; y += 1) {
        for (let x = cx0; x < cx1; x += 1) {
          const i = (y * width + x) * 4;
          r += data[i]!;
          g += data[i + 1]!;
          b += data[i + 2]!;
          a += data[i + 3]!;
          count += 1;
        }
      }
      if (count === 0) continue;
      r = Math.round(r / count);
      g = Math.round(g / count);
      b = Math.round(b / count);
      a = Math.round(a / count);
      for (let y = cy0; y < cy1; y += 1) {
        for (let x = cx0; x < cx1; x += 1) {
          const i = (y * width + x) * 4;
          data[i] = r;
          data[i + 1] = g;
          data[i + 2] = b;
          data[i + 3] = a;
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Canvas output
// ---------------------------------------------------------------------------

export type AnnotationImageSource = HTMLImageElement | ImageBitmap;

function sourceSize(image: AnnotationImageSource): { width: number; height: number } {
  if (typeof HTMLImageElement !== "undefined" && image instanceof HTMLImageElement) {
    return { width: image.naturalWidth || image.width, height: image.naturalHeight || image.height };
  }
  return { width: image.width, height: image.height };
}

function create2dCanvas(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("This window can't draw images right now.");
  return { canvas, ctx };
}

/** Width of text in the annotation font, measured on `ctx`. */
export function canvasTextMeasure(ctx: CanvasRenderingContext2D): TextMeasure {
  return (text, fontSize) => {
    ctx.font = annotationFont(fontSize);
    return ctx.measureText(text).width;
  };
}

let sharedMeasureCtx: CanvasRenderingContext2D | null | undefined;
/**
 * The measure the live preview uses: the same font on a canvas, so a label
 * wraps on screen exactly where it will wrap in the PNG. Falls back to an
 * estimate where there is no 2D canvas.
 */
export function browserTextMeasure(): TextMeasure {
  if (sharedMeasureCtx === undefined) {
    try {
      sharedMeasureCtx = typeof document !== "undefined" ? document.createElement("canvas").getContext("2d") : null;
    } catch {
      sharedMeasureCtx = null;
    }
  }
  return sharedMeasureCtx ? canvasTextMeasure(sharedMeasureCtx) : approximateTextMeasure;
}

/**
 * A blocky copy of the whole image (one pixel per mosaic block), for the live
 * preview to show inside each blur rect with `image-rendering: pixelated`.
 * Null when there is no 2D canvas.
 */
export function createMosaicDataUrl(image: AnnotationImageSource, doc: { width: number; height: number }): string | null {
  try {
    const block = mosaicBlockSize(doc);
    const width = Math.max(1, Math.ceil(doc.width / block));
    const height = Math.max(1, Math.ceil(doc.height / block));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    // One mosaic pixel per block, anchored at the image's origin like the output's grid.
    ctx.drawImage(image, 0, 0, doc.width / block, doc.height / block);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

function drawMark(
  ctx: CanvasRenderingContext2D,
  mark: AnnotationMark,
  bounds: AnnotationRect,
  measure: TextMeasure,
): void {
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  switch (mark.kind) {
    case "pen":
    case "highlighter": {
      ctx.strokeStyle = mark.color;
      ctx.lineWidth = mark.kind === "highlighter" ? highlighterWidth(mark.size) : mark.size;
      if (mark.kind === "highlighter") ctx.globalAlpha = HIGHLIGHTER_OPACITY;
      ctx.stroke(new Path2D(smoothStrokePath(mark.points)));
      break;
    }
    case "arrow": {
      const geometry = arrowGeometry(mark.from, mark.to, mark.size, bounds);
      ctx.strokeStyle = mark.color;
      ctx.fillStyle = mark.color;
      ctx.lineWidth = mark.size;
      ctx.stroke(new Path2D(geometry.shaft));
      const head = new Path2D(geometry.head);
      ctx.lineWidth = Math.max(1, mark.size * 0.5);
      ctx.fill(head);
      ctx.stroke(head);
      break;
    }
    case "rectangle":
      ctx.strokeStyle = mark.color;
      ctx.lineWidth = mark.size;
      ctx.stroke(new Path2D(rectanglePath(mark.rect, mark.size)));
      break;
    case "ellipse":
      ctx.strokeStyle = mark.color;
      ctx.lineWidth = mark.size;
      ctx.stroke(new Path2D(ellipsePath(mark.rect)));
      break;
    case "text": {
      const layout = layoutTextLabel(mark, bounds, measure);
      ctx.font = annotationFont(mark.fontSize);
      ctx.textBaseline = "alphabetic";
      ctx.lineWidth = layout.outline * 2;
      ctx.strokeStyle = contrastColor(mark.color);
      ctx.fillStyle = mark.color;
      layout.lines.forEach((line, index) => {
        const y = layout.y + index * layout.lineHeight;
        ctx.strokeText(line, layout.x, y);
        ctx.fillText(line, layout.x, y);
      });
      break;
    }
    case "callout": {
      const center = calloutCenter(mark, bounds);
      ctx.beginPath();
      ctx.arc(center.x, center.y, mark.radius, 0, Math.PI * 2);
      ctx.fillStyle = mark.color;
      ctx.fill();
      ctx.lineWidth = Math.max(1.5, mark.radius * 0.14);
      ctx.strokeStyle = contrastColor(mark.color) === "#FFFFFF" ? "rgba(255,255,255,0.92)" : "rgba(17,17,17,0.85)";
      ctx.stroke();
      const label = String(mark.number);
      const fontSize = mark.radius * (label.length > 1 ? 1.0 : 1.2);
      ctx.font = annotationFont(fontSize);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = contrastColor(mark.color);
      ctx.fillText(label, center.x, center.y + fontSize * 0.04);
      break;
    }
    case "blur":
      // Drawn on the pixels by the flattener, not here.
      break;
  }
  ctx.restore();
}

/**
 * Renders the picture at full natural resolution (cropped to the active crop)
 * and returns PNG base64 without the `data:` prefix. Marks draw in order; a
 * blur rect pixelates the pixels already drawn under it, so a redaction
 * destroys both the screenshot's pixels and any mark beneath it, while a mark
 * added after it stays crisp on top.
 */
export async function flattenAnnotationsToPng(
  image: AnnotationImageSource,
  state: AnnotationState | AnnotationDocument,
): Promise<{ data: string; mimeType: "image/png"; width: number; height: number }> {
  const doc = "doc" in state ? state.doc : state;
  const natural = sourceSize(image);
  const sx = natural.width / doc.width;
  const sy = natural.height / doc.height;
  const bounds = outputBounds(doc);
  const width = Math.max(1, Math.round(bounds.width * sx));
  const height = Math.max(1, Math.round(bounds.height * sy));
  const { canvas, ctx } = create2dCanvas(width, height);
  const measure = canvasTextMeasure(ctx);
  const block = mosaicBlockSize(doc);

  ctx.save();
  ctx.scale(sx, sy);
  ctx.translate(-bounds.x, -bounds.y);
  ctx.drawImage(image, 0, 0, doc.width, doc.height);
  ctx.restore();

  for (const mark of doc.marks) {
    if (mark.kind === "blur") {
      const rect = {
        x: (mark.rect.x - bounds.x) * sx,
        y: (mark.rect.y - bounds.y) * sy,
        width: mark.rect.width * sx,
        height: mark.rect.height * sy,
      };
      const x = Math.max(0, Math.floor(rect.x));
      const y = Math.max(0, Math.floor(rect.y));
      const w = Math.min(width, Math.ceil(rect.x + rect.width)) - x;
      const h = Math.min(height, Math.ceil(rect.y + rect.height)) - y;
      if (w <= 0 || h <= 0) continue;
      const pixels = ctx.getImageData(x, y, w, h);
      pixelateRegion(
        pixels,
        { x: rect.x - x, y: rect.y - y, width: rect.width, height: rect.height },
        block * sx,
        { x: -bounds.x * sx - x, y: -bounds.y * sy - y },
      );
      ctx.putImageData(pixels, x, y);
      continue;
    }
    ctx.save();
    ctx.scale(sx, sy);
    ctx.translate(-bounds.x, -bounds.y);
    drawMark(ctx, mark, bounds, measure);
    ctx.restore();
  }

  const dataUrl = canvas.toDataURL("image/png");
  const comma = dataUrl.indexOf(",");
  return { data: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl, mimeType: "image/png", width, height };
}

/** Decodes a data URL (or any URL the renderer may load) into an image element. */
export function loadAnnotationImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The image couldn't be decoded."));
    image.src = src;
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

function isFullImage(rect: AnnotationRect, doc: { width: number; height: number }): boolean {
  return rect.x <= 0 && rect.y <= 0 && rect.width >= doc.width && rect.height >= doc.height;
}

function rectsEqual(a: AnnotationRect | null, b: AnnotationRect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
