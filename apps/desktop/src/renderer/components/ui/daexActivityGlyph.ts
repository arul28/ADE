/**
 * Parametric geometry and 20 fps sprite-strip generator for DAEX's Tier 2 agent
 * activity glyphs.
 *
 * Every state starts from the continuous DAEX "æ" ribbon and either pulses
 * inside it (`editing`) or smoothly morphs into a single-stroke state icon and
 * back over a 4-second loop (80 frames at 20 fps — the shared 50 ms workBeat).
 *
 * Pure data only (zero DOM access), lazily cached per activity kind so unused
 * states cost nothing and mounted indicators render as a single compositor-only
 * `translateX` sprite strip with zero main-thread JS per frame.
 */

export type DaexActivityKind =
  | "working"
  | "thinking"
  | "searching"
  | "editing"
  | "compacting"
  | "command"
  | "reading"
  | "web_searching"
  | "retrying"
  | "subagent";

export const DAEX_ACTIVITY_KINDS: readonly DaexActivityKind[] = [
  "working",
  "thinking",
  "searching",
  "editing",
  "compacting",
  "command",
  "reading",
  "web_searching",
  "retrying",
  "subagent",
] as const;

export const GLYPH_CELL_W = 32;
export const GLYPH_CELL_H = 24;
export const GLYPH_LOOP_SECONDS = 4;
export const GLYPH_FPS = 20;
export const GLYPH_FRAMES = GLYPH_LOOP_SECONDS * GLYPH_FPS; // 80 frames (one every 50 ms)

export type GlyphStroke = {
  d: string;
  opacity: number;
  strokeWidth: number;
};

export type GlyphEye = {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  opacity: number;
};

export type ActivityGlyphFrame = {
  strokes: GlyphStroke[];
  eyes?: GlyphEye[];
};

type Point = readonly [number, number];
type CubicSegment = readonly [number, number, number, number, number, number, number, number];

const SAMPLE_COUNT = 36;
const CELL_CX = GLYPH_CELL_W / 2;
// Optically centered against Geist/SF lowercase x-height inside a flex line box
// (flex centers the glyph box on full line-height including descenders, which
// sits ~0.6 units above the visual midline of the text).
const CELL_CY = GLYPH_CELL_H / 2 + 0.6;
const UNIT_SCALE = 9.4;
const BASE_STROKE_WIDTH = 2.25;

const round1 = (value: number): number => Math.round(value * 10) / 10;
const round2 = (value: number): number => Math.round(value * 100) / 100;

function sampleBeziers(segments: readonly CubicSegment[], total: number): Point[] {
  const points: Point[] = [];
  for (let i = 0; i < total; i += 1) {
    const u = (i / (total - 1)) * segments.length;
    const idx = Math.min(segments.length - 1, Math.floor(u));
    const t = u - idx;
    const s = segments[idx]!;
    const mt = 1 - t;
    const x = mt * mt * mt * s[0] + 3 * mt * mt * t * s[2] + 3 * mt * t * t * s[4] + t * t * t * s[6];
    const y = mt * mt * mt * s[1] + 3 * mt * mt * t * s[3] + 3 * mt * t * t * s[5] + t * t * t * s[7];
    points.push([x, y]);
  }
  return points;
}

/** Continuous calligraphic centerline for the DAEX "æ" mark (~1.31:1 aspect). */
const AE_POINTS: readonly Point[] = sampleBeziers(
  [
    [-0.92, -0.34, -0.78, -0.82, -0.16, -0.80, -0.02, -0.18],
    [-0.02, -0.18, 0.06, 0.22, -0.54, 0.86, -1.00, 0.54],
    [-1.00, 0.54, -1.26, 0.30, -1.12, -0.14, -0.32, -0.06],
    [-0.32, -0.06, 0.22, -0.02, 0.90, -0.04, 1.02, -0.18],
    [1.02, -0.18, 1.16, -0.58, 0.62, -0.86, 0.16, -0.44],
    [0.16, -0.44, -0.12, -0.16, -0.12, 0.34, 0.22, 0.64],
    [0.22, 0.64, 0.50, 0.86, 0.88, 0.72, 1.02, 0.36],
  ],
  SAMPLE_COUNT,
);

/** Rounded robot head with top antenna stem (echoes DAEX's CTO bot mark), optically Y-centered. */
const BOT_HEAD_POINTS: readonly Point[] = sampleBeziers(
  [
    [0.00, -0.76, 0.00, -0.64, 0.00, -0.50, 0.00, -0.40],
    [0.00, -0.40, 0.42, -0.40, 0.74, -0.40, 0.74, -0.10],
    [0.74, -0.10, 0.74, 0.20, 0.74, 0.44, 0.74, 0.52],
    [0.74, 0.52, 0.74, 0.78, 0.46, 0.78, 0.00, 0.78],
    [0.00, 0.78, -0.46, 0.78, -0.74, 0.78, -0.74, 0.52],
    [-0.74, 0.52, -0.74, 0.44, -0.74, 0.20, -0.74, -0.10],
    [-0.74, -0.10, -0.74, -0.40, -0.42, -0.40, 0.00, -0.40],
  ],
  SAMPLE_COUNT,
);

const OPEN_BOOK_POINTS: readonly Point[] = sampleBeziers(
  [
    [-0.92, 0.46, -0.92, 0.00, -0.92, -0.34, -0.92, -0.46],
    [-0.92, -0.46, -0.52, -0.56, -0.18, -0.44, 0.00, -0.22],
    [0.00, -0.22, 0.18, -0.44, 0.52, -0.56, 0.92, -0.46],
    [0.92, -0.46, 0.92, 0.00, 0.92, 0.34, 0.92, 0.46],
    [0.92, 0.46, 0.50, 0.36, 0.18, 0.46, 0.00, 0.64],
    [0.00, 0.64, -0.18, 0.46, -0.50, 0.36, -0.92, 0.46],
  ],
  SAMPLE_COUNT,
);

function buildTargetShape(kind: DaexActivityKind): readonly Point[] {
  if (kind === "editing") return AE_POINTS;
  if (kind === "subagent") return BOT_HEAD_POINTS;
  if (kind === "reading") return OPEN_BOOK_POINTS;

  const out: Point[] = [];
  if (kind === "command") {
    const chevronCount = 22;
    for (let i = 0; i < SAMPLE_COUNT; i += 1) {
      if (i < chevronCount) {
        const k = i / (chevronCount - 1);
        const x = k < 0.5 ? -0.78 + k * 1.44 : -0.06 - (k - 0.5) * 1.44;
        out.push([x, -0.48 + k * 0.96]);
      } else {
        const k2 = (i - chevronCount) / (SAMPLE_COUNT - 1 - chevronCount);
        out.push([0.12 + k2 * 0.78, 0.48]);
      }
    }
    return out;
  }

  for (let i = 0; i < SAMPLE_COUNT; i += 1) {
    const u = i / (SAMPLE_COUNT - 1);
    const a = u * Math.PI * 2;
    switch (kind) {
      case "working": {
        // 6-lobe soft organic petal (W3)
        const r = 0.56 + 0.14 * Math.cos(a * 6);
        out.push([Math.cos(a) * r, Math.sin(a) * r]);
        break;
      }
      case "thinking": {
        // Neural reasoning sine-wave (T3)
        out.push([-0.95 + u * 1.9, Math.sin(u * Math.PI * 3) * 0.46 * Math.sin(u * Math.PI)]);
        break;
      }
      case "searching": {
        // Circular magnifying glass lens + 45° handle
        const lensCount = 27;
        if (i < lensCount) {
          const al = (i / (lensCount - 1)) * Math.PI * 2 + Math.PI * 0.25;
          out.push([-0.18 + Math.cos(al) * 0.54, -0.16 + Math.sin(al) * 0.54]);
        } else {
          const h = (i - (lensCount - 1)) / (SAMPLE_COUNT - lensCount);
          out.push([0.20 + h * 0.56, 0.22 + h * 0.56]);
        }
        break;
      }
      case "compacting": {
        // Tight diamond knot
        const cd = Math.cos(a);
        const sd = Math.sin(a);
        const s = 1 / (Math.abs(cd) + Math.abs(sd));
        out.push([cd * s * 0.42, sd * s * 0.42]);
        break;
      }
      case "web_searching": {
        // Outer globe + sweeping equator arc
        const rimCount = 24;
        if (i < rimCount) {
          const aw = (i / (rimCount - 1)) * Math.PI * 2;
          out.push([Math.cos(aw) * 0.64, Math.sin(aw) * 0.64]);
        } else {
          const am = ((i - rimCount) / (SAMPLE_COUNT - 1 - rimCount)) * Math.PI - Math.PI / 2;
          out.push([Math.sin(am) * 0.64, Math.cos(am) * 0.28]);
        }
        break;
      }
      case "retrying": {
        // 300° open refresh arc
        const ar = -Math.PI * 0.75 + u * Math.PI * 1.65;
        out.push([Math.cos(ar) * 0.60, Math.sin(ar) * 0.60]);
        break;
      }
    }
  }
  return out;
}

function polylinePath(
  points: readonly Point[],
  xOffset: number,
  startIdx = 0,
  endIdx = points.length - 1,
): string {
  const from = Math.max(0, startIdx);
  const to = Math.min(points.length - 1, endIdx);
  if (to <= from) return "";
  let d = "";
  for (let i = from; i <= to; i += 1) {
    const px = round1(xOffset + CELL_CX + points[i]![0] * UNIT_SCALE);
    const py = round1(CELL_CY + points[i]![1] * UNIT_SCALE);
    d += i === from ? `M${px} ${py}` : `L${px} ${py}`;
  }
  return d;
}

function smoothstep(x: number): number {
  const clamped = Math.max(0, Math.min(1, x));
  return clamped * clamped * (3 - 2 * clamped);
}

function buildStrip(kind: DaexActivityKind): readonly ActivityGlyphFrame[] {
  const target = buildTargetShape(kind);
  const frames: ActivityGlyphFrame[] = [];

  for (let frame = 0; frame < GLYPH_FRAMES; frame += 1) {
    const ph = frame / GLYPH_FRAMES; // [0, 1)
    const t = ph * GLYPH_LOOP_SECONDS; // [0, 4)
    const xOffset = GLYPH_CELL_W * frame;

    if (kind === "editing") {
      // Living æ ribbon with crisp stepped pulses zipping along the stroke.
      const step = Math.floor(ph * 12) % 4;
      const start = Math.floor((step / 4) * (SAMPLE_COUNT - 8));
      const end = Math.min(SAMPLE_COUNT - 1, start + 9);
      frames.push({
        strokes: [
          { d: polylinePath(AE_POINTS, xOffset), opacity: 0.34, strokeWidth: BASE_STROKE_WIDTH },
          { d: polylinePath(AE_POINTS, xOffset, start, end), opacity: 1, strokeWidth: round2(BASE_STROKE_WIDTH * 1.12) },
        ],
      });
      continue;
    }

    // Frame 0 is crisp resting æ; morphs smoothly into the state glyph, holds
    // with alive micro-motion, then melts cleanly back into æ.
    let rawMix = 0;
    if (ph < 0.12) rawMix = 0;
    else if (ph < 0.30) rawMix = (ph - 0.12) / 0.18;
    else if (ph < 0.72) rawMix = 1;
    else if (ph < 0.90) rawMix = 1 - (ph - 0.72) / 0.18;
    const mix = smoothstep(rawMix);

    let rot = 0;
    let ox = 0;
    let oy = 0;
    if ((kind === "working" || kind === "compacting" || kind === "retrying") && mix > 0.25) {
      // Whole-turn multiples across the 4s loop so frame 79 wraps cleanly to 0.
      const turns = kind === "retrying" ? 2 : 1;
      rot = ph * Math.PI * 2 * turns * mix;
    } else if (kind === "searching" && mix > 0.25) {
      const orbit = ph * Math.PI * 4;
      ox = Math.cos(orbit) * 0.08 * mix;
      oy = Math.sin(orbit) * 0.06 * mix;
    } else if (kind === "subagent" && mix > 0.35) {
      oy = Math.sin(ph * Math.PI * 4) * 0.04 * mix;
    }

    const cr = Math.cos(rot);
    const sr = Math.sin(rot);
    const points: Point[] = [];
    for (let i = 0; i < SAMPLE_COUNT; i += 1) {
      const tx = target[i]![0];
      let ty = target[i]![1];
      if (kind === "thinking" && mix > 0.15) {
        const u = i / (SAMPLE_COUNT - 1);
        ty = Math.sin(u * Math.PI * 3 - ph * Math.PI * 6) * 0.44 * Math.sin(u * Math.PI);
      }
      const x = AE_POINTS[i]![0] + (tx - AE_POINTS[i]![0]) * mix;
      const y = AE_POINTS[i]![1] + (ty - AE_POINTS[i]![1]) * mix;
      points.push([x * cr - y * sr + ox, x * sr + y * cr + oy]);
    }

    const strokes: GlyphStroke[] = [];
    if (kind === "command" && mix > 0.65) {
      const blink = Math.floor(t * 2.5) % 2 === 0 ? 0.96 : 0.26;
      strokes.push({ d: polylinePath(points, xOffset, 0, 21), opacity: 0.94, strokeWidth: BASE_STROKE_WIDTH });
      strokes.push({ d: polylinePath(points, xOffset, 22, SAMPLE_COUNT - 1), opacity: blink, strokeWidth: BASE_STROKE_WIDTH });
    } else if (kind === "web_searching" && mix > 0.65) {
      strokes.push({ d: polylinePath(points, xOffset, 0, 23), opacity: 0.88, strokeWidth: BASE_STROKE_WIDTH });
      strokes.push({ d: polylinePath(points, xOffset, 24, SAMPLE_COUNT - 1), opacity: 0.48, strokeWidth: round2(BASE_STROKE_WIDTH * 0.82) });
    } else {
      const baseOpacity = round2(0.32 + 0.52 * mix);
      strokes.push({ d: polylinePath(points, xOffset), opacity: baseOpacity, strokeWidth: BASE_STROKE_WIDTH });
      // Luminous comet riding along the stroke; at frame 0 it sits across the æ crossing.
      const cometHead = frame === 0
        ? Math.floor(SAMPLE_COUNT * 0.58)
        : Math.floor(((ph * 3) % 1) * (SAMPLE_COUNT - 1));
      const cometTail = Math.max(0, cometHead - 8);
      if (cometHead > cometTail) {
        strokes.push({
          d: polylinePath(points, xOffset, cometTail, cometHead),
          opacity: 1,
          strokeWidth: round2(BASE_STROKE_WIDTH * 1.1),
        });
      }
    }

    let eyes: GlyphEye[] | undefined;
    if (kind === "subagent" && mix > 0.55) {
      const detailOpacity = round2(Math.min(1, (mix - 0.55) / 0.32));
      const blinkScale = ph > 0.48 && ph < 0.55 ? 0.22 : 1;
      const eyeY = round1(CELL_CY + (0.18 + oy) * UNIT_SCALE);
      const rx = round1(BASE_STROKE_WIDTH * 0.62);
      const ry = round1(BASE_STROKE_WIDTH * 0.74 * blinkScale);
      eyes = [
        { cx: round1(xOffset + CELL_CX - 0.28 * UNIT_SCALE), cy: eyeY, rx, ry, opacity: detailOpacity },
        { cx: round1(xOffset + CELL_CX + 0.28 * UNIT_SCALE), cy: eyeY, rx, ry, opacity: detailOpacity },
      ];
    }

    frames.push(eyes ? { strokes, eyes } : { strokes });
  }

  return frames;
}

const stripCache = new Map<DaexActivityKind, readonly ActivityGlyphFrame[]>();

/** Lazily builds and caches the 80-frame strip for one activity kind. */
export function getActivityGlyphStrip(kind: DaexActivityKind): readonly ActivityGlyphFrame[] {
  let cached = stripCache.get(kind);
  if (!cached) {
    cached = buildStrip(kind);
    stripCache.set(kind, cached);
  }
  return cached;
}

/** Frame 0 (resting æ) for static / reduced-motion surfaces. */
export function getRestingActivityGlyphFrame(kind: DaexActivityKind): ActivityGlyphFrame {
  return getActivityGlyphStrip(kind)[0]!;
}
