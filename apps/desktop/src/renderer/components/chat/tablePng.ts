/*
 * Paints a rendered chat table onto a canvas from the layout the browser has
 * already computed: one read pass over the table (computed styles and client
 * rects, no DOM writes), then plain canvas draws and a PNG encode. Nothing is
 * cloned, no styles are inlined, and nothing is laid out a second time, as an
 * SVG <foreignObject> snapshot would (which also taints the canvas in Safari).
 *
 * Loaded on first use (`MarkdownTable` imports it on click), so a transcript
 * never pays for it.
 *
 * Adapted from T3 Code's table painter (pingdotgg/t3code#43435, MIT).
 */

/** Space around the table, in CSS pixels, so the outer columns are not cut at the image edge. */
const TABLE_PNG_MARGIN = 16;
const MAX_SCALE = 3;
/** iOS Safari's canvas area limit. A larger table is drawn at a lower scale to fit. */
const MAX_CANVAS_AREA = 16_777_216;
const MAX_CANVAS_SIDE = 16_384;
const ELLIPSIS = "…";
/** Stands in for "no clip" on the axis an `overflow-x`/`overflow-y` box leaves visible. */
const UNBOUNDED = 1e6;
const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";

type Context2D = CanvasRenderingContext2D;

type Surface = {
  canvas: HTMLCanvasElement;
  context: Context2D;
};

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

type DrawOp =
  | { kind: "fill"; box: Box; color: string; radius: number; alpha: number }
  | { kind: "stroke"; box: Box; color: string; width: number; radius: number; alpha: number }
  | {
      kind: "text";
      text: string;
      x: number;
      y: number;
      font: string;
      color: string;
      direction: CanvasDirection;
      letterSpacing: string;
      alpha: number;
    }
  | { kind: "image"; box: Box; image: Promise<CanvasImageSource | null>; alpha: number }
  | { kind: "clip"; box: Box }
  | { kind: "unclip" };

interface Ellipsis {
  /** The content edge that text must not cross, in viewport coordinates. */
  readonly right: number;
  done: boolean;
}

interface Scope {
  readonly style: CSSStyleDeclaration;
  readonly alpha: number;
  /** Inside an inline-level box: painted with the text, after every block background. */
  readonly inline: boolean;
  /** Decorations propagate to descendant text without being inherited in computed style. */
  readonly decorations: readonly CSSStyleDeclaration[];
  readonly ellipsis: Ellipsis | null;
}

const PRESERVED_SPACES = /^(?:pre|pre-wrap|break-spaces)$/;

function createSurface(width: number, height: number): Surface | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  return context ? { canvas, context } : null;
}

function encodePng(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), "image/png");
    } catch {
      // A tainted canvas throws instead of calling back.
      resolve(null);
    }
  });
}

function isTransparentColor(color: string): boolean {
  return !color
    || color === "transparent"
    || /^rgba\(.*,\s*0(?:\.0+)?\)$/.test(color)
    || /\/\s*0(?:\.0+)?\)$/.test(color);
}

function isOpaque(color: string): boolean {
  return !color.startsWith("rgba(") && !color.includes("/");
}

/** Relative brightness of an `rgb()`/`rgba()` colour, 0..1; null for any other notation. */
function brightness(color: string): number | null {
  const match = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(color);
  if (!match) return null;
  const [r, g, b] = [match[1], match[2], match[3]].map((channel) => Number(channel) / 255);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/**
 * The page colour under a table whose ancestors are all see-through: the
 * opposite of its text, so light text (a dark theme) lands on dark and dark
 * text (a light theme) on white.
 */
function fallbackBackdrop(textColor: string): string {
  const light = brightness(textColor);
  return light !== null && light > 0.5 ? "#16171a" : "#ffffff";
}

function px(value: string | undefined): number {
  return Number.parseFloat(value ?? "") || 0;
}

function canvasFont(style: CSSStyleDeclaration): string {
  // Canvas fonts take a keyword for oblique, not an angle.
  const fontStyle = (style.fontStyle || "normal").startsWith("oblique") ? "oblique" : style.fontStyle || "normal";
  return `${fontStyle} ${style.fontWeight || "400"} ${style.fontSize || "16px"} ${style.fontFamily || "sans-serif"}`;
}

function transformText(text: string, transform: string): string {
  if (transform === "uppercase") return text.toUpperCase();
  if (transform === "lowercase") return text.toLowerCase();
  if (transform === "capitalize") {
    return text.replace(/(^|\s)(\p{L})/gu, (_, space: string, letter: string) => space + letter.toUpperCase());
  }
  return text;
}

function cornerRadius(value: string, box: Box): number {
  const radius = px(value);
  return value.endsWith("%") ? (Math.min(box.width, box.height) * radius) / 100 : radius;
}

function roundedRect(context: Context2D, box: Box, radius: number): void {
  context.beginPath();
  if (radius > 0 && typeof context.roundRect === "function") {
    context.roundRect(box.x, box.y, box.width, box.height, radius);
  } else {
    context.rect(box.x, box.y, box.width, box.height);
  }
}

/** Replays draw ops; `images[i]` is the decoded source for an image op at index `i`. */
function paintOps(
  context: Context2D,
  scale: number,
  ops: readonly DrawOp[],
  images: readonly (CanvasImageSource | null)[],
): void {
  context.textBaseline = "alphabetic";
  context.textAlign = "left";
  // Snaps hard edges to device pixels so 1px rules stay crisp at any scale.
  const snap = (value: number) => Math.round(value * scale) / scale;
  let font = "";
  for (const [index, op] of ops.entries()) {
    switch (op.kind) {
      case "fill": {
        context.globalAlpha = op.alpha;
        context.fillStyle = op.color;
        if (op.radius > 0) {
          roundedRect(context, op.box, op.radius);
          context.fill();
        } else {
          const x = snap(op.box.x);
          const y = snap(op.box.y);
          context.fillRect(
            x,
            y,
            Math.max(snap(op.box.x + op.box.width) - x, 1 / scale),
            Math.max(snap(op.box.y + op.box.height) - y, 1 / scale),
          );
        }
        break;
      }
      case "stroke": {
        const inset = op.width / 2;
        context.globalAlpha = op.alpha;
        context.strokeStyle = op.color;
        context.lineWidth = op.width;
        roundedRect(
          context,
          { x: op.box.x + inset, y: op.box.y + inset, width: op.box.width - op.width, height: op.box.height - op.width },
          Math.max(op.radius - inset, 0),
        );
        context.stroke();
        break;
      }
      case "text": {
        context.globalAlpha = op.alpha;
        // Parsing a font string is the costly part of a text draw; most runs share one.
        if (op.font !== font) {
          font = op.font;
          context.font = op.font;
        }
        context.fillStyle = op.color;
        context.direction = op.direction;
        if ("letterSpacing" in context) context.letterSpacing = op.letterSpacing;
        context.fillText(op.text, op.x, op.y);
        break;
      }
      case "image": {
        const image = images[index];
        if (!image) break;
        context.globalAlpha = op.alpha;
        context.drawImage(image, op.box.x, op.box.y, op.box.width, op.box.height);
        break;
      }
      case "clip": {
        context.save();
        context.beginPath();
        context.rect(op.box.x, op.box.y, op.box.width, op.box.height);
        context.clip();
        break;
      }
      case "unclip": {
        context.restore();
        // A restore puts the saved font back too.
        font = "";
        break;
      }
    }
  }
}

/** The output scale: the screen's density, lowered until the canvas fits every browser's limits. */
function tablePngScale(width: number, height: number, devicePixelRatio: number): number {
  return Math.min(
    Math.max(devicePixelRatio || 1, 1),
    MAX_SCALE,
    MAX_CANVAS_SIDE / width,
    MAX_CANVAS_SIDE / height,
    Math.sqrt(MAX_CANVAS_AREA / (width * height)),
  );
}

/** What one read pass over a table yields: the draws, and the colours behind it. */
interface TableDrawOps {
  /** Block backgrounds and borders: CSS paints them before inline content, whatever the tree order. */
  readonly blockOps: DrawOp[];
  readonly contentOps: DrawOp[];
  /** Blob URLs of rasterized icons; the caller revokes them once the images are drawn. */
  readonly objectUrls: string[];
  /** Backgrounds behind the table, nearest first. */
  readonly backdrops: string[];
  /** Whether the last backdrop is opaque; when not, the page colour must be guessed. */
  readonly reachedOpaque: boolean;
}

/**
 * The read pass: computed styles and client rects of the table and every node
 * inside it, turned into draw ops in table space (`origin` is the image's
 * top-left corner in viewport coordinates). No DOM writes. `context` only
 * measures text; `scale` is the output scale, so icons rasterize sharp.
 */
function collectTableDrawOps(
  table: HTMLTableElement,
  origin: { x: number; y: number; scale: number; context: Context2D },
): TableDrawOps {
  const { x: originX, y: originY, scale, context } = origin;
  const toBox = (rect: DOMRect): Box => ({
    x: rect.left - originX,
    y: rect.top - originY,
    width: rect.width,
    height: rect.height,
  });

  const blockOps: DrawOp[] = [];
  const contentOps: DrawOp[] = [];
  const objectUrls: string[] = [];
  const range = document.createRange();
  const fontMetrics = new Map<string, { ascent: number; descent: number }>();
  let graphemes: Intl.Segmenter | undefined;

  const metricsFor = (font: string, fontSize: number) => {
    let metrics = fontMetrics.get(font);
    if (!metrics) {
      context.font = font;
      const measured = context.measureText("x");
      metrics = {
        ascent: measured.fontBoundingBoxAscent || measured.actualBoundingBoxAscent || fontSize * 0.8,
        descent: measured.fontBoundingBoxDescent || measured.actualBoundingBoxDescent || fontSize * 0.2,
      };
      fontMetrics.set(font, metrics);
    }
    return metrics;
  };

  /** A text rect is its line box or its content area; the baseline sits the same in both. */
  const baselineIn = (rect: DOMRect, style: CSSStyleDeclaration) => {
    const { ascent, descent } = metricsFor(canvasFont(style), px(style.fontSize) || 16);
    return rect.top - originY + (rect.height - ascent - descent) / 2 + ascent;
  };

  const paintBox = (rect: DOMRect, style: CSSStyleDeclaration, alpha: number, ops: DrawOp[]) => {
    const box = toBox(rect);
    if (box.width <= 0 || box.height <= 0) return;
    const radius = cornerRadius(style.borderTopLeftRadius, box);
    if (!isTransparentColor(style.backgroundColor)) {
      ops.push({ kind: "fill", box, color: style.backgroundColor, radius, alpha });
    }
    const sides = (["Top", "Right", "Bottom", "Left"] as const).map((side) => {
      const lineStyle = style[`border${side}Style`];
      return {
        side,
        width: !lineStyle || lineStyle === "none" || lineStyle === "hidden" ? 0 : px(style[`border${side}Width`]),
        color: style[`border${side}Color`],
      };
    });
    const [first] = sides;
    if (radius > 0 && first && sides.every((side) => side.width === first.width && side.color === first.color)) {
      if (first.width > 0 && !isTransparentColor(first.color)) {
        ops.push({ kind: "stroke", box, color: first.color, width: first.width, radius, alpha });
      }
      return;
    }
    for (const { side, width: lineWidth, color } of sides) {
      if (lineWidth <= 0 || isTransparentColor(color)) continue;
      const edge: Box =
        side === "Top"
          ? { ...box, height: lineWidth }
          : side === "Bottom"
            ? { ...box, y: box.y + box.height - lineWidth, height: lineWidth }
            : side === "Left"
              ? { ...box, width: lineWidth }
              : { ...box, x: box.x + box.width - lineWidth, width: lineWidth };
      ops.push({ kind: "fill", box: edge, color, radius: 0, alpha });
    }
  };

  const pushText = (text: string, rect: DOMRect, scope: Scope) => {
    const { style } = scope;
    const rtl = style.direction === "rtl";
    contentOps.push({
      kind: "text",
      text: transformText(text, style.textTransform),
      // Drawn left-aligned at the rect's left edge in either direction; the
      // canvas direction only orders a right-to-left run's glyphs.
      x: rect.left - originX,
      y: baselineIn(rect, style),
      font: canvasFont(style),
      color: style.color,
      direction: rtl ? "rtl" : "ltr",
      letterSpacing: !style.letterSpacing || style.letterSpacing === "normal" ? "0px" : style.letterSpacing,
      alpha: scope.alpha,
    });
  };

  /** A word broken across lines is drawn one line at a time. */
  const pushBrokenWord = (node: Text, offset: number, word: string, scope: Scope) => {
    graphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
    let run = "";
    let runRect: DOMRect | null = null;
    for (const { segment, index } of graphemes.segment(word)) {
      range.setStart(node, offset + index);
      range.setEnd(node, offset + index + segment.length);
      const rect = range.getBoundingClientRect();
      if (runRect && Math.abs(rect.top - runRect.top) < 1) {
        run += segment;
        runRect = new DOMRect(
          Math.min(runRect.left, rect.left),
          runRect.top,
          Math.max(runRect.right, rect.right) - Math.min(runRect.left, rect.left),
          runRect.height,
        );
        continue;
      }
      if (runRect && run) pushText(run, runRect, scope);
      run = segment;
      runRect = rect;
    }
    if (runRect && run) pushText(run, runRect, scope);
  };

  /** Draws the longest prefix that fits before the ellipsis, as `text-overflow` does. */
  const pushTruncated = (node: Text, start: number, end: number, scope: Scope, right: number) => {
    context.font = canvasFont(scope.style);
    const limit = right - context.measureText(ELLIPSIS).width;
    range.setStart(node, start);
    let low = start;
    let high = end;
    let fitRight = 0;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      range.setEnd(node, middle);
      const rect = range.getBoundingClientRect();
      if (rect.right <= limit) {
        low = middle;
        fitRight = rect.right;
      } else {
        high = middle - 1;
      }
    }
    // Never end on half of a surrogate pair.
    if (low > start && /[\uD800-\uDBFF]/.test(node.data[low - 1] ?? "")) low -= 1;
    range.setEnd(node, Math.max(low, start + 1));
    const lineRect = range.getBoundingClientRect();
    const text = node.data.slice(start, low).trimEnd();
    if (text) pushText(text, lineRect, scope);
    else fitRight = lineRect.left;
    pushText(ELLIPSIS, new DOMRect(fitRight, lineRect.top, 0, lineRect.height), scope);
  };

  const pushDecorations = (rects: DOMRectList | DOMRect[], scope: Scope) => {
    if (!scope.decorations.length) return;
    const fontSize = px(scope.style.fontSize) || 16;
    const { ascent } = metricsFor(canvasFont(scope.style), fontSize);
    for (const decoration of scope.decorations) {
      const thickness = Math.max(1, px(decoration.textDecorationThickness) || fontSize / 16);
      const lines = (decoration.textDecorationLine || "").split(" ");
      for (const rect of Array.from(rects)) {
        const baseline = baselineIn(rect, scope.style);
        for (const line of lines) {
          const y =
            line === "underline"
              ? baseline + fontSize * 0.1
              : line === "line-through"
                ? baseline - fontSize * 0.28
                : line === "overline"
                  ? baseline - ascent
                  : null;
          if (y === null) continue;
          contentOps.push({
            kind: "fill",
            box: { x: rect.left - originX, y: y - thickness / 2, width: rect.width, height: thickness },
            color: decoration.textDecorationColor || scope.style.color,
            radius: 0,
            alpha: scope.alpha,
          });
        }
      }
    }
  };

  const isVisible = (style: CSSStyleDeclaration) => style.visibility !== "hidden" && style.visibility !== "collapse";

  const visitText = (node: Text, scope: Scope) => {
    const { style } = scope;
    if (!isVisible(style)) return;
    const data = node.data;
    const start = data.search(/\S/);
    if (start < 0) return;
    const end = data.trimEnd().length;
    range.setStart(node, start);
    range.setEnd(node, end);
    const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 || rect.height > 0);
    const [firstRect] = rects;
    if (!firstRect) return;
    const { ellipsis } = scope;
    if (ellipsis?.done) return;

    const slice = data.slice(start, end);
    const text = PRESERVED_SPACES.test(style.whiteSpace) ? slice : slice.replace(/\s+/g, " ");
    // Chromium adds a rect for the part an ellipsis leaves visible, so a cut line has two.
    if (
      ellipsis
      && rects.some((rect) => rect.right > ellipsis.right + 0.5)
      && rects.every((rect) => Math.abs(rect.top - firstRect.top) < 1)
    ) {
      ellipsis.done = true;
      pushTruncated(node, start, end, scope, ellipsis.right);
    } else if (rects.length === 1 && !/[\t\n\r\f]/.test(text)) {
      pushText(text, firstRect, scope);
    } else {
      // Wrapped lines, bidi runs, and tabs: place each word where layout put it.
      for (const match of slice.matchAll(/\S+/g)) {
        const wordStart = start + (match.index ?? 0);
        range.setStart(node, wordStart);
        range.setEnd(node, wordStart + match[0].length);
        const wordRects = Array.from(range.getClientRects());
        const [wordRect] = wordRects;
        if (!wordRect) continue;
        if (wordRects.length === 1) pushText(match[0], wordRect, scope);
        else pushBrokenWord(node, wordStart, match[0], scope);
      }
    }
    pushDecorations(rects, scope);
  };

  const visitSvg = (svg: SVGSVGElement, style: CSSStyleDeclaration, alpha: number) => {
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    if (typeof URL.createObjectURL !== "function" || typeof XMLSerializer === "undefined") return;
    const clone = svg.cloneNode(true) as SVGSVGElement;
    // Sprite icons point at a shared <symbol> elsewhere in the document; carry it along.
    const defs = document.createElementNS(svg.namespaceURI, "defs");
    const copied = new Set<string>();
    const localIds = new Set(Array.from(svg.querySelectorAll("[id]"), (element) => element.id));
    const pending = Array.from(clone.querySelectorAll("use"));
    for (let use = pending.pop(); use; use = pending.pop()) {
      const href = use.getAttribute("href") ?? use.getAttributeNS(XLINK_NAMESPACE, "href");
      const id = href?.startsWith("#") ? href.slice(1) : null;
      if (!id || copied.has(id) || localIds.has(id)) continue;
      const target = document.getElementById(id);
      if (!target) continue;
      copied.add(id);
      const copy = target.cloneNode(true) as Element;
      defs.append(copy);
      pending.push(...Array.from(copy.querySelectorAll("use")));
    }
    if (copied.size) clone.prepend(defs);
    if (!clone.hasAttribute("viewBox")) clone.setAttribute("viewBox", `0 0 ${rect.width} ${rect.height}`);
    // Rasterize at the output scale so icons stay sharp.
    clone.setAttribute("width", String(rect.width * scale));
    clone.setAttribute("height", String(rect.height * scale));
    // `currentColor` inside the icon resolves against the colour it was drawn in.
    clone.style.color = style.color;
    const url = URL.createObjectURL(
      new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml" }),
    );
    objectUrls.push(url);
    const image = new Image();
    image.src = url;
    contentOps.push({
      kind: "image",
      box: toBox(rect),
      image: typeof image.decode === "function"
        ? image.decode().then(() => image, () => null)
        : Promise.resolve(null),
      alpha,
    });
  };

  const visitImage = (image: HTMLImageElement, style: CSSStyleDeclaration, alpha: number) => {
    if (!image.complete || image.naturalWidth === 0) return;
    // A cross-origin image would taint the canvas and fail the whole encode, so test it alone.
    const probe = createSurface(1, 1);
    if (!probe) return;
    try {
      probe.context.drawImage(image, 0, 0, 1, 1);
      probe.context.getImageData(0, 0, 1, 1);
    } catch {
      return;
    }
    const rect = image.getBoundingClientRect();
    const inset = (side: "Top" | "Right" | "Bottom" | "Left") =>
      px(style[`border${side}Width`]) + px(style[`padding${side}`]);
    const box = toBox(rect);
    contentOps.push({
      kind: "image",
      box: {
        x: box.x + inset("Left"),
        y: box.y + inset("Top"),
        width: box.width - inset("Left") - inset("Right"),
        height: box.height - inset("Top") - inset("Bottom"),
      },
      image: Promise.resolve(image),
      alpha,
    });
  };

  const visitElement = (element: Element, parent: Scope | null) => {
    const style = getComputedStyle(element);
    // Clipping hides visually hidden labels; other clip shapes are skipped too.
    const clipRect = style.getPropertyValue("clip");
    if (
      style.display === "none"
      || (style.clipPath !== "" && style.clipPath !== "none" && style.clipPath !== undefined)
      || (clipRect !== "" && clipRect !== "auto")
    ) {
      return;
    }
    const opacity = style.opacity === "" ? 1 : Number.parseFloat(style.opacity);
    const alpha = (parent?.alpha ?? 1) * (Number.isFinite(opacity) ? opacity : 1);
    if (alpha <= 0) return;
    const visible = isVisible(style);
    if (element instanceof SVGSVGElement) {
      if (visible) visitSvg(element, style, alpha);
      return;
    }
    // Shapes inside an SVG belong to its root; MathML still descends to its text.
    if (element instanceof SVGElement) return;
    if (element instanceof HTMLImageElement) {
      if (visible) visitImage(element, style, alpha);
      return;
    }

    const inline = (parent?.inline ?? false) || style.display.startsWith("inline");
    if (visible) {
      for (const rect of Array.from(element.getClientRects())) {
        paintBox(rect, style, alpha, inline ? contentOps : blockOps);
      }
    }

    const clipsX = style.overflowX !== "" && style.overflowX !== "visible";
    const clipsY = style.overflowY !== "" && style.overflowY !== "visible";
    let clip: Box | null = null;
    let ellipsis = parent?.ellipsis ?? null;
    // The table's own box never clips its rows: the whole table is the picture.
    if ((clipsX || clipsY) && element !== table) {
      const box = toBox(element.getBoundingClientRect());
      const left = box.x + px(style.borderLeftWidth);
      const top = box.y + px(style.borderTopWidth);
      const right = box.x + box.width - px(style.borderRightWidth);
      const bottom = box.y + box.height - px(style.borderBottomWidth);
      clip = {
        x: clipsX ? left : -UNBOUNDED,
        y: clipsY ? top : -UNBOUNDED,
        width: clipsX ? right - left : UNBOUNDED * 2,
        height: clipsY ? bottom - top : UNBOUNDED * 2,
      };
      // Both passes: a clipped block's descendants can be block-level boxes too.
      blockOps.push({ kind: "clip", box: clip });
      contentOps.push({ kind: "clip", box: clip });
      if (clipsX && style.textOverflow === "ellipsis") {
        ellipsis = { right: right - px(style.paddingRight) + originX, done: false };
      }
    }
    const decorationLine = style.textDecorationLine;
    const scope: Scope = {
      style,
      alpha,
      inline,
      decorations: !decorationLine || decorationLine === "none"
        ? (parent?.decorations ?? [])
        : [...(parent?.decorations ?? []), style],
      ellipsis,
    };
    for (const child of Array.from(element.childNodes)) {
      if (child instanceof Element) visitElement(child, scope);
      else if (child instanceof Text) visitText(child, scope);
    }
    if (clip) {
      blockOps.push({ kind: "unclip" });
      contentOps.push({ kind: "unclip" });
    }
  };

  // The backdrop: the nearest opaque background behind the table and every
  // see-through layer above it (the chat's table tint over the page colour).
  const backdrops: string[] = [];
  let reachedOpaque = false;
  for (let element = table.parentElement; element; element = element.parentElement) {
    const color = getComputedStyle(element).backgroundColor;
    if (isTransparentColor(color)) continue;
    backdrops.push(color);
    if (isOpaque(color)) {
      reachedOpaque = true;
      break;
    }
  }

  try {
    visitElement(table, null);
  } catch (error) {
    for (const url of objectUrls) URL.revokeObjectURL(url);
    throw error;
  }
  return { blockOps, contentOps, objectUrls, backdrops, reachedOpaque };
}

/**
 * Copies a rendered `<table>` (and the backdrop behind it) into a PNG. The
 * whole table is drawn, including columns scrolled out of its frame.
 */
export async function renderTablePng(table: HTMLTableElement): Promise<Blob> {
  // A detached table measures 0 x 0 and would copy an empty image over the clipboard.
  if (!table.isConnected) throw new Error("The table left the page before it was drawn.");
  const bounds = table.getBoundingClientRect();
  if (bounds.width <= 0 || bounds.height <= 0) throw new Error("The table has no size to draw.");
  const width = bounds.width + TABLE_PNG_MARGIN * 2;
  const height = bounds.height + TABLE_PNG_MARGIN * 2;
  const scale = tablePngScale(width, height, window.devicePixelRatio);
  // Rounding down keeps the canvas inside both caps; at most a pixel of margin is lost.
  const surface = createSurface(Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale)));
  if (!surface) throw new Error("A canvas is unavailable for the table image.");
  const { canvas, context } = surface;

  const { blockOps, contentOps, objectUrls, backdrops, reachedOpaque } = collectTableDrawOps(table, {
    x: bounds.left - TABLE_PNG_MARGIN,
    y: bounds.top - TABLE_PNG_MARGIN,
    scale,
    context,
  });
  try {
    const images = await Promise.all(contentOps.map((op) => (op.kind === "image" ? op.image : null)));

    // In device pixels: the canvas rounds its size, and a scaled fill could leave its last row half covered.
    if (!reachedOpaque) {
      context.fillStyle = fallbackBackdrop(getComputedStyle(table).color);
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    for (const color of [...backdrops].reverse()) {
      context.fillStyle = color;
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    context.scale(scale, scale);
    paintOps(context, scale, blockOps, []);
    paintOps(context, scale, contentOps, images);

    const blob = await encodePng(canvas);
    if (!blob) throw new Error("The table image could not be encoded.");
    return blob;
  } finally {
    for (const url of objectUrls) URL.revokeObjectURL(url);
  }
}
