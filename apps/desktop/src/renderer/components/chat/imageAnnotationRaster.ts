/**
 * The canvas half of the chat image annotator: redaction, the flattened PNG,
 * and text measuring in the annotation font. It draws with the same geometry
 * the live `<svg>` preview uses (`imageAnnotationEngine.ts`), so what the user
 * sees is what the PNG gets.
 *
 * Imported only by `ImageAnnotator.tsx`, `ImageAnnotatorMarks.tsx` and tests,
 * so it stays inside the annotator's lazy chunk.
 */
import {
  HIGHLIGHTER_OPACITY,
  annotationFont,
  approximateTextMeasure,
  arrowGeometry,
  arrowHeadStrokeWidth,
  calloutGeometry,
  clamp,
  contrastColor,
  ellipsePath,
  highlighterWidth,
  imageBounds,
  layoutTextLabel,
  markLayoutBounds,
  outputBounds,
  rectanglePath,
  smoothStrokePath,
  type AnnotationDocument,
  type AnnotationMark,
  type AnnotationRect,
  type BoxMark,
  type TextMeasure,
} from "./imageAnnotationEngine";

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

/**
 * Mosaic block size for an image: about 1/44 of the long edge and never under
 * 16px, so one block spans several characters of ordinary UI text.
 */
export function mosaicBlockSize(doc: { width: number; height: number }): number {
  return Math.max(16, Math.round(Math.max(doc.width, doc.height) / 44));
}

type PixelBuffer = { data: Uint8ClampedArray; width: number; height: number };

/** The redaction's charcoal base colour (RGB). */
const REDACTION_BASE = [38, 42, 48] as const;
/** Per-block monochrome grain: an integer in [-10, 10] added to every channel. */
const REDACTION_GRAIN = 10;

/** One redaction's block colours, on a grid of `size` px cells whose first cell starts at (`x`, `y`). */
type RedactionGrid = {
  x: number;
  y: number;
  size: number;
  cols: number;
  rows: number;
  /** RGBA per cell, row-major. */
  colors: Uint8ClampedArray;
};

/**
 * The redacted look of `rect` in an `area` of that size, as one colour per
 * block.
 *
 * Every block is opaque charcoal with a faint monochrome grain, and nothing
 * else: no colour, brightness or alpha of the pixels underneath goes into it.
 * A mosaic made from the source (even blurred, quantized and jittered) still
 * leaks a coarse copy of it, which font-matching tools (Depix and the like)
 * and plain "is that a dark or a light line" reading can use; a fill that
 * never reads the source leaks nothing.
 *
 * The grid's phase and the grain come from `seed` (the mark's random `seed`)
 * alone, so the block pattern reads as a redaction, and the preview and the
 * PNG compute the very same blocks.
 */
function redactionGrid(
  area: { width: number; height: number },
  rect: AnnotationRect,
  blockSize: number,
  seed: number,
): RedactionGrid | null {
  const x0 = clamp(Math.floor(rect.x), 0, area.width);
  const y0 = clamp(Math.floor(rect.y), 0, area.height);
  const x1 = clamp(Math.ceil(rect.x + rect.width), 0, area.width);
  const y1 = clamp(Math.ceil(rect.y + rect.height), 0, area.height);
  if (x1 <= x0 || y1 <= y0) return null;
  const size = Math.max(1, Math.round(blockSize));
  // The grid hangs off the rect's own (unclipped) corner, shifted by a phase
  // the seed picks, so a mark keeps the same cells when part of it is cropped.
  const anchorX = Math.floor(rect.x) + (hash32(seed, 1) % size) - size;
  const anchorY = Math.floor(rect.y) + (hash32(seed, 2) % size) - size;
  // First cell that touches the visible part, and its index from the anchor
  // (the grain is keyed by that index, so clipping never reshuffles it).
  const firstCol = Math.floor((x0 - anchorX) / size);
  const firstRow = Math.floor((y0 - anchorY) / size);
  const gridX = anchorX + firstCol * size;
  const gridY = anchorY + firstRow * size;
  const cols = Math.ceil((x1 - gridX) / size);
  const rows = Math.ceil((y1 - gridY) / size);

  const colors = new Uint8ClampedArray(cols * rows * 4);
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const grain = (hash32(seed, firstCol + col, firstRow + row, 3) % (REDACTION_GRAIN * 2 + 1)) - REDACTION_GRAIN;
      const out = (row * cols + col) * 4;
      colors[out] = REDACTION_BASE[0] + grain;
      colors[out + 1] = REDACTION_BASE[1] + grain;
      colors[out + 2] = REDACTION_BASE[2] + grain;
      colors[out + 3] = 255;
    }
  }
  return { x: gridX, y: gridY, size, cols, rows, colors };
}

/**
 * Redacts `rect` of `pixels` in place with `redactionGrid`'s blocks. The
 * original pixels are overwritten with an opaque fill that never read them,
 * so nothing under a redaction, not even its rough colours, is in the PNG.
 */
export function pixelateRegion(
  pixels: PixelBuffer,
  rect: AnnotationRect,
  blockSize: number,
  seed: number,
): void {
  const grid = redactionGrid(pixels, rect, blockSize, seed);
  if (!grid) return;
  const x0 = clamp(Math.floor(rect.x), 0, pixels.width);
  const y0 = clamp(Math.floor(rect.y), 0, pixels.height);
  const x1 = clamp(Math.ceil(rect.x + rect.width), 0, pixels.width);
  const y1 = clamp(Math.ceil(rect.y + rect.height), 0, pixels.height);
  const { data, width } = pixels;
  for (let y = y0; y < y1; y += 1) {
    const rowStart = Math.floor((y - grid.y) / grid.size) * grid.cols;
    for (let x = x0; x < x1; x += 1) {
      const from = (rowStart + Math.floor((x - grid.x) / grid.size)) * 4;
      const i = (y * width + x) * 4;
      data[i] = grid.colors[from]!;
      data[i + 1] = grid.colors[from + 1]!;
      data[i + 2] = grid.colors[from + 2]!;
      data[i + 3] = grid.colors[from + 3]!;
    }
  }
}

/** A blur mark's redaction seed: its own random one, else (older marks) a hash of its rect. */
export function redactionSeed(mark: Pick<BoxMark, "rect" | "seed">): number {
  if (mark.seed != null) return mark.seed >>> 0;
  const { x, y, width, height } = mark.rect;
  // To 1/16 px, so sub-pixel rects differ.
  return hash32(...[x, y, width, height].map((value) => Math.round(value * 16)));
}

/** A 32-bit hash of a few integers. */
function hash32(...values: number[]): number {
  let h = 0x811c9dc5;
  for (const value of values) {
    h ^= value | 0;
    h = Math.imul(h, 0x01000193);
    h ^= h >>> 15;
    h = Math.imul(h, 0x2c1b3c6d);
    h ^= h >>> 12;
  }
  return h >>> 0;
}

// ---------------------------------------------------------------------------
// Canvas output
// ---------------------------------------------------------------------------

type AnnotationImageSource = HTMLImageElement | ImageBitmap;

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
function canvasTextMeasure(ctx: CanvasRenderingContext2D): TextMeasure {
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

/** A redaction as the live preview shows it: one pixel per block, stretched over the grid. */
export type RedactionPreview = { href: string; x: number; y: number; width: number; height: number };

/**
 * The preview of one blur mark: `redactionGrid`'s blocks for `rect`, drawn
 * one pixel per block, for an `<image>` with `image-rendering: pixelated`
 * clipped to the rect. The PNG gets the same blocks. It never reads the
 * picture. Null when there is no 2D canvas.
 */
export function createRedactionPreview(
  doc: { width: number; height: number },
  mark: Pick<BoxMark, "rect" | "seed">,
): RedactionPreview | null {
  const { rect } = mark;
  try {
    const grid = redactionGrid(doc, rect, mosaicBlockSize(doc), redactionSeed(mark));
    if (!grid) return null;
    const out = create2dCanvas(grid.cols, grid.rows);
    const blocks = out.ctx.createImageData(grid.cols, grid.rows);
    blocks.data.set(grid.colors);
    out.ctx.putImageData(blocks, 0, 0);
    return {
      href: out.canvas.toDataURL("image/png"),
      x: grid.x,
      y: grid.y,
      width: grid.cols * grid.size,
      height: grid.rows * grid.size,
    };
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
      ctx.lineWidth = arrowHeadStrokeWidth(mark.size);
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
      const layout = layoutTextLabel(mark, markLayoutBounds(mark, bounds), measure);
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
      const badge = calloutGeometry(mark, markLayoutBounds(mark, bounds));
      ctx.beginPath();
      ctx.arc(badge.center.x, badge.center.y, mark.radius, 0, Math.PI * 2);
      ctx.fillStyle = mark.color;
      ctx.fill();
      ctx.lineWidth = badge.ringWidth;
      ctx.strokeStyle = badge.ringColor;
      ctx.stroke();
      ctx.font = annotationFont(badge.fontSize);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = badge.textColor;
      ctx.fillText(badge.label, badge.center.x, badge.textY);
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
 * blur rect overwrites the pixels already drawn under it with an opaque fill,
 * so a redaction destroys both the screenshot's pixels and any mark beneath
 * it, while a mark added after it stays crisp on top.
 */
export async function flattenAnnotationsToPng(
  image: AnnotationImageSource,
  doc: AnnotationDocument,
): Promise<{ data: string; mimeType: "image/png"; width: number; height: number }> {
  const natural = sourceSize(image);
  const sx = natural.width / doc.width;
  const sy = natural.height / doc.height;
  const bounds = outputBounds(doc);
  const width = Math.max(1, Math.round(bounds.width * sx));
  const height = Math.max(1, Math.round(bounds.height * sy));
  const { canvas, ctx } = create2dCanvas(width, height);
  const measure = canvasTextMeasure(ctx);
  const block = mosaicBlockSize(doc);
  // Marks lay out in the whole image (or the rect they were placed in); the
  // crop-sized canvas clips them.
  const layoutBounds = imageBounds(doc);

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
        // The mark's own seed, so the preview computes the same blocks.
        redactionSeed(mark),
      );
      ctx.putImageData(pixels, x, y);
      continue;
    }
    ctx.save();
    ctx.scale(sx, sy);
    ctx.translate(-bounds.x, -bounds.y);
    drawMark(ctx, mark, layoutBounds, measure);
    ctx.restore();
  }

  // A canvas that can't encode (too large, out of memory) returns "data:,";
  // that must fail here, never stage as an empty attachment.
  const dataUrl = canvas.toDataURL("image/png");
  const prefix = "data:image/png;base64,";
  const data = dataUrl.startsWith(prefix) ? dataUrl.slice(prefix.length) : "";
  if (!data) throw new Error("Couldn't encode the annotated image.");
  return { data, mimeType: "image/png", width, height };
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
