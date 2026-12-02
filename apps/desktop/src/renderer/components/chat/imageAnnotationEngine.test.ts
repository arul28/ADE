/* @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addMark,
  arrowGeometry,
  canRedo,
  canUndo,
  clearMarks,
  createAnnotationState,
  dragCropHandle,
  eraseMarks,
  flattenAnnotationsToPng,
  hitTestMarks,
  layoutTextLabel,
  mosaicBlockSize,
  nextCalloutNumber,
  normalizeCrop,
  pixelateRegion,
  redo,
  setCrop,
  smoothStrokePath,
  strokeWidthFor,
  undo,
  type AnnotationMark,
  type AnnotationRect,
  type AnnotationState,
} from "./imageAnnotationEngine";

const pen = (id: string, points: Array<[number, number]>, size = 4): AnnotationMark => ({
  id,
  kind: "pen",
  color: "#FF453A",
  size,
  points: points.map(([x, y]) => ({ x, y })),
});
const arrow = (id: string, from: [number, number], to: [number, number]): AnnotationMark => ({
  id,
  kind: "arrow",
  color: "#FF453A",
  size: 2,
  from: { x: from[0], y: from[1] },
  to: { x: to[0], y: to[1] },
});
const callout = (id: string, number: number, at: [number, number] = [50, 50]): AnnotationMark => ({
  id,
  kind: "callout",
  color: "#0A84FF",
  size: 4,
  number,
  radius: 12,
  at: { x: at[0], y: at[1] },
});
const blur = (id: string, rect: AnnotationRect): AnnotationMark => ({ id, kind: "blur", color: "#000000", size: 4, rect });

const FULL: AnnotationRect = { x: 0, y: 0, width: 1000, height: 800 };

describe("annotation history", () => {
  it("undoes and redoes every add, erase, clear and crop in order", () => {
    let state = createAnnotationState(1000, 800);
    state = addMark(state, pen("a", [[10, 10], [20, 20]]));
    state = addMark(state, arrow("b", [100, 100], [200, 200]));
    state = eraseMarks(state, ["a"]);
    state = setCrop(state, { x: 100, y: 100, width: 400, height: 300 });
    state = clearMarks(state);

    const snapshots: string[] = [];
    const describeDoc = (s: AnnotationState) => `${s.doc.marks.map((m) => m.id).join(",")}|${s.doc.crop ? "crop" : "full"}`;
    snapshots.push(describeDoc(state));
    while (canUndo(state)) {
      state = undo(state);
      snapshots.push(describeDoc(state));
    }
    expect(snapshots).toEqual(["|crop", "b|crop", "b|full", "a,b|full", "a|full", "|full"]);

    while (canRedo(state)) state = redo(state);
    expect(describeDoc(state)).toBe("|crop");
  });

  it("drops the redo stack on a new edit and ignores edits that change nothing", () => {
    let state = createAnnotationState(1000, 800);
    state = addMark(state, pen("a", [[1, 1]]));
    state = undo(state);
    expect(canRedo(state)).toBe(true);
    state = addMark(state, pen("b", [[2, 2]]));
    expect(canRedo(state)).toBe(false);

    const before = state;
    expect(eraseMarks(state, ["missing"])).toBe(before);
    expect(eraseMarks(state, [])).toBe(before);
    expect(clearMarks(createAnnotationState(10, 10)).past).toHaveLength(0);
    // A crop that covers the whole image is no crop at all.
    expect(setCrop(state, { x: 0, y: 0, width: 1000, height: 800 })).toBe(before);
  });

  it("resets a crop with a full-image rect or null, and a repeated crop is one step", () => {
    let state = createAnnotationState(1000, 800);
    state = setCrop(state, { x: 10, y: 10, width: 100, height: 100 });
    const once = state;
    state = setCrop(state, { x: 10, y: 10, width: 100, height: 100 });
    expect(state).toBe(once);
    expect(setCrop(state, { x: -5, y: -5, width: 2000, height: 2000 }).doc.crop).toBeNull();
    expect(setCrop(state, null).doc.crop).toBeNull();
  });
});

describe("numbered markers", () => {
  it("numbers one past the highest badge, so erasing or undoing the last frees its number", () => {
    let state = createAnnotationState(1000, 800);
    expect(nextCalloutNumber(state.doc)).toBe(1);
    state = addMark(state, callout("c1", 1));
    state = addMark(state, callout("c2", 2));
    state = addMark(state, callout("c3", 3));
    expect(nextCalloutNumber(state.doc)).toBe(4);
    expect(nextCalloutNumber(undo(state).doc)).toBe(3);
    // Erasing a middle badge never reuses a number still on the picture.
    expect(nextCalloutNumber(eraseMarks(state, ["c2"]).doc)).toBe(4);
    expect(nextCalloutNumber(eraseMarks(state, ["c3"]).doc)).toBe(3);
  });
});

describe("eraser hit testing", () => {
  const loop = pen("loop", [[100, 100], [400, 100], [400, 400], [100, 400], [100, 100]], 6);

  it.each([
    { name: "a thin arrow inside a freehand loop", marks: [arrow("arrow", [200, 250], [300, 250]), loop], at: [250, 251], want: "arrow" },
    { name: "an arrow drawn under a loop still wins near its ink", marks: [arrow("arrow", [90, 250], [300, 250]), loop], at: [101, 250], want: "arrow" },
    { name: "a callout over a redaction", marks: [callout("badge", 1, [200, 200]), blur("redact", { x: 150, y: 150, width: 200, height: 200 })], at: [205, 200], want: "badge" },
    { name: "a redaction hit anywhere inside", marks: [blur("redact", { x: 150, y: 150, width: 200, height: 200 })], at: [300, 300], want: "redact" },
    { name: "a loop by its ink, not its bounds", marks: [loop], at: [250, 250], want: null },
    { name: "a loop near its stroke", marks: [loop], at: [250, 104], want: "loop" },
  ])("$name", ({ marks, at, want }) => {
    const hit = hitTestMarks(marks, { x: at[0]!, y: at[1]! }, 4, FULL);
    expect(hit?.id ?? null).toBe(want);
  });

  it("picks the topmost of two equal marks", () => {
    const lower = pen("lower", [[0, 50], [100, 50]]);
    const upper = pen("upper", [[0, 50], [100, 50]]);
    expect(hitTestMarks([lower, upper], { x: 50, y: 50 }, 4, FULL)?.id).toBe("upper");
  });
});

describe("redaction", () => {
  it("overwrites every pixel in the rect with its block's average and leaves the rest alone", () => {
    const width = 8;
    const height = 4;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i += 1) {
      data[i * 4] = i * 7;
      data[i * 4 + 1] = 255 - i * 5;
      data[i * 4 + 2] = (i * 31) % 256;
      data[i * 4 + 3] = 255;
    }
    const original = new Uint8ClampedArray(data);
    pixelateRegion({ data, width, height }, { x: 0, y: 0, width: 4, height: 4 }, 4);

    const pixel = (x: number, y: number) => Array.from(data.slice((y * width + x) * 4, (y * width + x) * 4 + 4));
    const first = pixel(0, 0);
    for (let y = 0; y < 4; y += 1) for (let x = 0; x < 4; x += 1) expect(pixel(x, y)).toEqual(first);
    // No original pixel value survives inside the block.
    for (let y = 0; y < 4; y += 1) {
      for (let x = 0; x < 4; x += 1) {
        const i = (y * width + x) * 4;
        if (original[i] !== first[0] || original[i + 1] !== first[1] || original[i + 2] !== first[2]) continue;
        throw new Error("an original pixel survived the redaction");
      }
    }
    for (let y = 0; y < 4; y += 1) {
      for (let x = 4; x < 8; x += 1) {
        const i = (y * width + x) * 4;
        expect(Array.from(data.slice(i, i + 4))).toEqual(Array.from(original.slice(i, i + 4)));
      }
    }
  });

  it("uses blocks coarse enough to hide text on large and small captures", () => {
    expect(mosaicBlockSize({ width: 3840, height: 2160 })).toBeGreaterThanOrEqual(40);
    expect(mosaicBlockSize({ width: 300, height: 200 })).toBeGreaterThanOrEqual(8);
  });
});

describe("geometry", () => {
  it("draws a freehand stroke as midpoint quadratic curves from its first to its last point", () => {
    const d = smoothStrokePath([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 0 }, { x: 30, y: 10 }]);
    expect(d.startsWith("M0 0")).toBe(true);
    expect(d.match(/Q/g)).toHaveLength(2);
    expect(d).toContain("Q10 10 15 5");
    expect(d.endsWith("L30 10")).toBe(true);
    expect(smoothStrokePath([{ x: 5, y: 5 }])).toBe("M5 5L5 5");
  });

  it("keeps an arrowhead inside the image near an edge, and never longer than 45% of the arrow", () => {
    const bounds = { x: 0, y: 0, width: 200, height: 200 };
    const headLength = (g: ReturnType<typeof arrowGeometry>) => Math.hypot(g.left.x - g.tip.x, g.left.y - g.tip.y);
    const middle = arrowGeometry({ x: 20, y: 100 }, { x: 180, y: 100 }, 8, bounds);
    const nearEdge = arrowGeometry({ x: 20, y: 10 }, { x: 180, y: 10 }, 8, bounds);
    for (const p of [nearEdge.left, nearEdge.right]) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(200);
    }
    expect(headLength(nearEdge)).toBeLessThan(headLength(middle));
    const short = arrowGeometry({ x: 0, y: 100 }, { x: 20, y: 100 }, 8, bounds);
    expect(Math.hypot(short.left.x - 20, short.left.y - 100)).toBeLessThanOrEqual(9 + 1e-6);
  });

  it("scales stroke presets with the space the user sees", () => {
    expect(strokeWidthFor("medium", { width: 1000, height: 600 })).toBe(4);
    expect(strokeWidthFor("medium", { width: 3840, height: 2160 })).toBeCloseTo(15.36);
    expect(strokeWidthFor("thick", { width: 600, height: 300 })).toBeCloseTo(4.8);
  });

  it("wraps a label inside the image and slides it left at the right edge", () => {
    const bounds = { x: 0, y: 0, width: 300, height: 200 };
    const measure = (text: string, fontSize: number) => text.length * fontSize * 0.5;
    const layout = layoutTextLabel({ at: { x: 280, y: 50 }, text: "a fairly long label that must wrap", fontSize: 20 }, bounds, measure);
    expect(layout.lines.length).toBeGreaterThan(1);
    expect(layout.x + layout.width).toBeLessThanOrEqual(300);
    for (const line of layout.lines) expect(measure(line, 20)).toBeLessThanOrEqual(300);
  });

  it("keeps a crop inside the image and at least 8px", () => {
    expect(normalizeCrop({ x: -20, y: 790, width: 50, height: 50 }, { width: 1000, height: 800 })).toEqual({ x: 0, y: 790, width: 30, height: 10 });
    expect(normalizeCrop({ x: 995, y: 10, width: 2, height: -2 }, { width: 1000, height: 800 })).toEqual({ x: 992, y: 8, width: 8, height: 8 });
    const doc = { width: 1000, height: 800 };
    const start = { x: 100, y: 100, width: 200, height: 200 };
    expect(dragCropHandle(start, "se", { x: 5000, y: 5000 }, doc)).toEqual({ x: 100, y: 100, width: 900, height: 700 });
    expect(dragCropHandle(start, "nw", { x: 500, y: 500 }, doc)).toEqual({ x: 292, y: 292, width: 8, height: 8 });
    expect(dragCropHandle(start, "move", { x: -500, y: 2000 }, doc)).toEqual({ x: 0, y: 600, width: 200, height: 200 });
  });
});

/**
 * A 2D canvas over a real pixel buffer: `drawImage` paints a known gradient,
 * `getImageData`/`putImageData` read and write it. Enough to check where the
 * redaction lands in the output and that the PNG covers only the crop.
 */
function installFakeCanvas() {
  const canvases: Array<{ width: number; height: number; pixels: Uint8ClampedArray; transform: { sx: number; sy: number; tx: number; ty: number } }> = [];
  vi.stubGlobal("Path2D", class {
    constructor(public d?: string) {}
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    const canvas = this;
    const record = { width: canvas.width, height: canvas.height, pixels: new Uint8ClampedArray(canvas.width * canvas.height * 4), transform: { sx: 1, sy: 1, tx: 0, ty: 0 } };
    canvases.push(record);
    const stack: Array<typeof record.transform> = [];
    const ctx = {
      save: () => stack.push({ ...record.transform }),
      restore: () => {
        record.transform = stack.pop() ?? { sx: 1, sy: 1, tx: 0, ty: 0 };
      },
      scale: (sx: number, sy: number) => {
        record.transform.sx *= sx;
        record.transform.sy *= sy;
      },
      translate: (x: number, y: number) => {
        record.transform.tx += x * record.transform.sx;
        record.transform.ty += y * record.transform.sy;
      },
      // Paints each output pixel with the source pixel it maps to: red = source x, green = source y.
      drawImage: () => {
        const { sx, sy, tx, ty } = record.transform;
        for (let y = 0; y < record.height; y += 1) {
          for (let x = 0; x < record.width; x += 1) {
            const i = (y * record.width + x) * 4;
            record.pixels[i] = Math.round((x - tx) / sx) % 256;
            record.pixels[i + 1] = Math.round((y - ty) / sy) % 256;
            record.pixels[i + 2] = 0;
            record.pixels[i + 3] = 255;
          }
        }
      },
      getImageData: (x: number, y: number, w: number, h: number) => {
        const data = new Uint8ClampedArray(w * h * 4);
        for (let row = 0; row < h; row += 1) {
          data.set(record.pixels.subarray(((y + row) * record.width + x) * 4, ((y + row) * record.width + x + w) * 4), row * w * 4);
        }
        return { data, width: w, height: h };
      },
      putImageData: (image: { data: Uint8ClampedArray; width: number; height: number }, x: number, y: number) => {
        for (let row = 0; row < image.height; row += 1) {
          record.pixels.set(image.data.subarray(row * image.width * 4, (row + 1) * image.width * 4), ((y + row) * record.width + x) * 4);
        }
      },
      measureText: (text: string) => ({ width: text.length * 8 }),
      stroke: () => {},
      fill: () => {},
      beginPath: () => {},
      arc: () => {},
      fillText: () => {},
      strokeText: () => {},
    };
    return ctx as unknown as CanvasRenderingContext2D;
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,AAAA");
  return canvases;
}

describe("flattenAnnotationsToPng", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("outputs only the crop and pixelates a redaction at its place inside the crop", async () => {
    const canvases = installFakeCanvas();
    let state = createAnnotationState(200, 100);
    state = setCrop(state, { x: 40, y: 20, width: 100, height: 60 });
    state = addMark(state, blur("secret", { x: 60, y: 30, width: 40, height: 20 }));
    const image = { width: 200, height: 100 } as ImageBitmap;

    const result = await flattenAnnotationsToPng(image, state);

    expect(result).toEqual({ data: "AAAA", mimeType: "image/png", width: 100, height: 60 });
    const out = canvases[0]!;
    const at = (x: number, y: number) => Array.from(out.pixels.slice((y * out.width + x) * 4, (y * out.width + x) * 4 + 3));
    // Outside the redaction the crop shows the source pixel it maps to.
    expect(at(0, 0)).toEqual([40, 20, 0]);
    expect(at(99, 59)).toEqual([139, 79, 0]);
    // Inside it (source 60..100 x 30..50 → output 20..60 x 10..30) every
    // 8px block of the image's grid is one colour: its average.
    const inside = new Set<string>();
    for (let y = 10; y < 30; y += 1) for (let x = 20; x < 60; x += 1) inside.add(at(x, y).join(","));
    expect(inside.size).toBeLessThanOrEqual(24);
    // The block over source 64..72 x 32..40 holds the average of its source coordinates.
    for (let y = 32; y < 40; y += 1) for (let x = 64; x < 72; x += 1) expect(at(x - 40, y - 20)).toEqual([68, 36, 0]);
    // Right next to it, untouched.
    expect(at(19, 15)).toEqual([59, 35, 0]);
    expect(at(60, 15)).toEqual([100, 35, 0]);
  });
});
