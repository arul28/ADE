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

/** Box-blur passes run before block averaging (three box passes approximate a Gaussian). */
const REDACTION_BLUR_PASSES = 3;
/** Each block's channels snap to multiples of this before the jitter. */
const REDACTION_QUANTUM = 24;
/** Per-block, per-channel jitter: an integer in [-18, 18]. */
const REDACTION_JITTER = 18;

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
 * The redacted look of `rect` in `pixels`, as one colour per block.
 *
 * A plain mosaic (each block the exact average of the pixels under it, on a
 * grid fixed to the image's origin) can be read back: Depix-style tools render
 * candidate text in the same font, pixelate it on the same grid and match the
 * block averages. Three steps break that match:
 *
 * 1. The region is box-blurred first (three passes, radius half a block), so
 *    every block's colour also carries its neighbours' ink and no block holds
 *    one glyph run's own average.
 * 2. Each block's average snaps to a coarse step and then gets a per-block
 *    jitter of up to ±18 per channel, which swamps the small differences
 *    between candidate strings that matching depends on.
 * 3. The grid's phase and the jitter come from `seed` (the mark's random
 *    `seed`), not from the image's origin or the visible rect, so an attacker
 *    can neither assume where cells fall nor recompute the noise.
 *
 * The result is still a mosaic of roughly the right colours, so it reads as a
 * redaction. Every value is a pure function of the pixels and `seed`, so the
 * preview and the PNG compute the same blocks. Pixels outside `rect` are
 * never read.
 */
function redactionGrid(
  pixels: PixelBuffer,
  rect: AnnotationRect,
  blockSize: number,
  seed: number,
): RedactionGrid | null {
  const x0 = clamp(Math.floor(rect.x), 0, pixels.width);
  const y0 = clamp(Math.floor(rect.y), 0, pixels.height);
  const x1 = clamp(Math.ceil(rect.x + rect.width), 0, pixels.width);
  const y1 = clamp(Math.ceil(rect.y + rect.height), 0, pixels.height);
  if (x1 <= x0 || y1 <= y0) return null;
  const size = Math.max(1, Math.round(blockSize));
  // The grid hangs off the rect's own (unclipped) corner, shifted by a phase
  // the seed picks, so a mark keeps the same cells when part of it is cropped.
  const anchorX = Math.floor(rect.x) + (hash32(seed, 1) % size) - size;
  const anchorY = Math.floor(rect.y) + (hash32(seed, 2) % size) - size;
  // First cell that touches the visible part, and its index from the anchor
  // (the jitter is keyed by that index, so clipping never reshuffles it).
  const firstCol = Math.floor((x0 - anchorX) / size);
  const firstRow = Math.floor((y0 - anchorY) / size);
  const gridX = anchorX + firstCol * size;
  const gridY = anchorY + firstRow * size;
  const cols = Math.ceil((x1 - gridX) / size);
  const rows = Math.ceil((y1 - gridY) / size);

  const regionWidth = x1 - x0;
  const regionHeight = y1 - y0;
  const region = new Float32Array(regionWidth * regionHeight * 4);
  for (let y = 0; y < regionHeight; y += 1) {
    const from = ((y0 + y) * pixels.width + x0) * 4;
    region.set(pixels.data.subarray(from, from + regionWidth * 4), y * regionWidth * 4);
  }
  const radius = Math.max(1, Math.round(size / 2));
  const scratch = new Float32Array(region.length);
  for (let pass = 0; pass < REDACTION_BLUR_PASSES; pass += 1) {
    boxBlurAxis(region, scratch, regionWidth, regionHeight, radius, true);
    boxBlurAxis(scratch, region, regionWidth, regionHeight, radius, false);
  }

  const colors = new Uint8ClampedArray(cols * rows * 4);
  for (let row = 0; row < rows; row += 1) {
    const cy0 = Math.max(gridY + row * size, y0) - y0;
    const cy1 = Math.min(gridY + (row + 1) * size, y1) - y0;
    for (let col = 0; col < cols; col += 1) {
      const cx0 = Math.max(gridX + col * size, x0) - x0;
      const cx1 = Math.min(gridX + (col + 1) * size, x1) - x0;
      if (cx1 <= cx0 || cy1 <= cy0) continue;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let y = cy0; y < cy1; y += 1) {
        for (let x = cx0; x < cx1; x += 1) {
          const i = (y * regionWidth + x) * 4;
          r += region[i]!;
          g += region[i + 1]!;
          b += region[i + 2]!;
          a += region[i + 3]!;
        }
      }
      const count = (cx1 - cx0) * (cy1 - cy0);
      const out = (row * cols + col) * 4;
      const cellCol = firstCol + col;
      const cellRow = firstRow + row;
      [r, g, b].forEach((sum, channel) => {
        const quantized = Math.round(sum / count / REDACTION_QUANTUM) * REDACTION_QUANTUM;
        const jitter = (hash32(seed, cellCol, cellRow, channel + 3) % (REDACTION_JITTER * 2 + 1)) - REDACTION_JITTER;
        colors[out + channel] = quantized + jitter;
      });
      colors[out + 3] = Math.round(a / count);
    }
  }
  return { x: gridX, y: gridY, size, cols, rows, colors };
}

/**
 * Redacts `rect` of `pixels` in place with `redactionGrid`'s blocks. The
 * original pixels are overwritten, so nothing under a redaction is in the PNG,
 * and what replaces them is blurred, quantized and jittered, not the plain
 * block average a font-matching attack inverts.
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

/** One box-blur pass along x (`horizontal`) or y, repeating edge pixels. */
function boxBlurAxis(
  source: Float32Array,
  target: Float32Array,
  width: number,
  height: number,
  radius: number,
  horizontal: boolean,
): void {
  const length = horizontal ? width : height;
  const lines = horizontal ? height : width;
  const step = horizontal ? 4 : width * 4;
  const span = radius * 2 + 1;
  const last = length - 1;
  for (let line = 0; line < lines; line += 1) {
    const base = horizontal ? line * width * 4 : line * 4;
    for (let c = 0; c < 4; c += 1) {
      const origin = base + c;
      let sum = 0;
      for (let k = -radius; k <= radius; k += 1) sum += source[origin + clamp(k, 0, last) * step]!;
      for (let i = 0; i < length; i += 1) {
        target[origin + i * step] = sum / span;
        sum += source[origin + Math.min(i + radius + 1, last) * step]! - source[origin + Math.max(i - radius, 0) * step]!;
      }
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
 * The preview of one blur mark: `redactionGrid` run on the image's pixels
 * under `rect`, drawn one pixel per block, for an `<image>` with
 * `image-rendering: pixelated` clipped to the rect. The PNG gets the same
 * blocks. Null when there is no 2D canvas.
 */
export function createRedactionPreview(
  image: AnnotationImageSource,
  doc: { width: number; height: number },
  mark: Pick<BoxMark, "rect" | "seed">,
): RedactionPreview | null {
  const { rect } = mark;
  try {
    const x = Math.max(0, Math.floor(rect.x));
    const y = Math.max(0, Math.floor(rect.y));
    const w = Math.min(doc.width, Math.ceil(rect.x + rect.width)) - x;
    const h = Math.min(doc.height, Math.ceil(rect.y + rect.height)) - y;
    if (w <= 0 || h <= 0) return null;
    const source = create2dCanvas(w, h);
    source.ctx.drawImage(image, -x, -y, doc.width, doc.height);
    const grid = redactionGrid(
      source.ctx.getImageData(0, 0, w, h),
      { x: rect.x - x, y: rect.y - y, width: rect.width, height: rect.height },
      mosaicBlockSize(doc),
      redactionSeed(mark),
    );
    if (!grid) return null;
    const out = create2dCanvas(grid.cols, grid.rows);
    const blocks = out.ctx.createImageData(grid.cols, grid.rows);
    blocks.data.set(grid.colors);
    out.ctx.putImageData(blocks, 0, 0);
    return {
      href: out.canvas.toDataURL("image/png"),
      x: x + grid.x,
      y: y + grid.y,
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
 * blur rect pixelates the pixels already drawn under it, so a redaction
 * destroys both the screenshot's pixels and any mark beneath it, while a mark
 * added after it stays crisp on top.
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
