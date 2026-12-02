/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderTablePng } from "./tablePng";

/** The space the image leaves around the table, in CSS pixels. */
const TABLE_PNG_MARGIN = 16;

/*
 * jsdom has no layout and no canvas. The browser boundary is stubbed: element
 * rects come from `layout`, text rects from the words each text node is given,
 * and the 2D context records what it was asked to draw.
 */

type Draw =
  | { op: "fillRect"; x: number; y: number; width: number; height: number; color: string }
  | { op: "fillText"; text: string; x: number; y: number; color: string; direction: string }
  | { op: "scale"; x: number; y: number }
  | { op: "clip" };

const elementRects = new Map<Element, DOMRect>();
/** Per text node, one rect per whitespace-separated word, in order. */
const wordRects = new Map<Text, DOMRect[]>();
let draws: Draw[] = [];
let canvasSize = { width: 0, height: 0 };
let contextAvailable = true;
let encodedBlob: Blob | null = new Blob(["png"], { type: "image/png" });

function fakeContext(canvas: HTMLCanvasElement) {
  const state = { fillStyle: "", font: "", direction: "ltr" };
  return {
    get fillStyle() { return state.fillStyle; },
    set fillStyle(value: string) { state.fillStyle = value; },
    get font() { return state.font; },
    set font(value: string) { state.font = value; },
    get direction() { return state.direction; },
    set direction(value: string) { state.direction = value; },
    globalAlpha: 1,
    strokeStyle: "",
    lineWidth: 1,
    textAlign: "left",
    textBaseline: "alphabetic",
    fillRect(x: number, y: number, width: number, height: number) {
      canvasSize = { width: canvas.width, height: canvas.height };
      draws.push({ op: "fillRect", x, y, width, height, color: state.fillStyle });
    },
    fillText(text: string, x: number, y: number) {
      draws.push({ op: "fillText", text, x, y, color: state.fillStyle, direction: state.direction });
    },
    measureText(text: string) {
      return { width: text.length * 7, fontBoundingBoxAscent: 11, fontBoundingBoxDescent: 3 };
    },
    scale(x: number, y: number) { draws.push({ op: "scale", x, y }); },
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    roundRect() {},
    fill() {},
    stroke() {},
    clip() { draws.push({ op: "clip" }); },
    drawImage() {},
    getImageData() { return { data: new Uint8ClampedArray(4) }; },
  };
}

function wordsOf(node: Text): Array<{ start: number; end: number; rect: DOMRect }> {
  const rects = wordRects.get(node) ?? [];
  return [...node.data.matchAll(/\S+/g)].map((match, index) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
    rect: rects[index] ?? new DOMRect(),
  }));
}

/** A range's rects: one per line it touches, each the union of its words there. */
function rangeRects(range: Range): DOMRect[] {
  const node = range.startContainer;
  if (!(node instanceof Text)) return [];
  const lines = new Map<number, DOMRect>();
  for (const word of wordsOf(node)) {
    if (word.end <= range.startOffset || word.start >= range.endOffset) continue;
    const line = lines.get(word.rect.top);
    lines.set(word.rect.top, line
      ? new DOMRect(line.left, line.top, word.rect.right - line.left, line.height)
      : word.rect);
  }
  return [...lines.values()];
}

beforeEach(() => {
  draws = [];
  contextAvailable = true;
  encodedBlob = new Blob(["png"], { type: "image/png" });
  vi.stubGlobal("devicePixelRatio", 2);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return (contextAvailable ? fakeContext(this) : null) as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => callback(encodedBlob));
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return elementRects.get(this) ?? new DOMRect();
  });
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
    const rect = elementRects.get(this);
    return (rect ? [rect] : []) as unknown as DOMRectList;
  });
  Object.assign(Range.prototype, {
    getClientRects(this: Range) { return rangeRects(this); },
    getBoundingClientRect(this: Range) { return rangeRects(this)[0] ?? new DOMRect(); },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  elementRects.clear();
  wordRects.clear();
  document.body.innerHTML = "";
});

/** Mounts `html` (a table inside whatever wraps it) and returns the table. */
function mount(html: string): HTMLTableElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.append(host);
  return host.querySelector("table")!;
}

function place(element: Element, left: number, top: number, width: number, height: number) {
  elementRects.set(element, new DOMRect(left, top, width, height));
}

/** Gives a cell's text node one rect per word. */
function words(cell: Element, ...rects: Array<[left: number, top: number, width: number]>) {
  const node = [...cell.childNodes].find((child): child is Text => child instanceof Text)!;
  wordRects.set(node, rects.map(([left, top, width]) => new DOMRect(left, top, width, 20)));
}

const texts = () => draws.filter((draw): draw is Extract<Draw, { op: "fillText" }> => draw.op === "fillText");
const fills = () => draws.filter((draw): draw is Extract<Draw, { op: "fillRect" }> => draw.op === "fillRect");

describe("renderTablePng", () => {
  it("draws the whole table at the screen's density over the backdrop behind it", async () => {
    // The scroll frame is narrower than the table: the scrolled-off column is drawn too.
    const table = mount(`
      <div style="background-color: rgb(12, 34, 56)">
        <div style="overflow-x: auto; background-color: rgba(255, 255, 255, 0.05)">
          <table><tbody><tr>
            <td style="border-bottom: 2px solid rgb(255, 0, 0); color: rgb(200, 200, 200)">Name</td>
            <td style="color: rgb(200, 200, 200)">Offscreen</td>
          </tr></tbody></table>
        </div>
      </div>`);
    const [name, offscreen] = table.querySelectorAll("td");
    place(table, 10, 20, 600, 40);
    place(name!, 10, 20, 100, 40);
    place(offscreen!, 500, 20, 110, 40);
    words(name!, [18, 30, 40]);
    words(offscreen!, [508, 30, 70]);

    const blob = await renderTablePng(table);

    expect(blob.type).toBe("image/png");
    expect(canvasSize).toEqual({ width: (600 + TABLE_PNG_MARGIN * 2) * 2, height: (40 + TABLE_PNG_MARGIN * 2) * 2 });
    // The page colour first, then the see-through tint over it, both edge to edge in device pixels.
    expect(fills().slice(0, 2)).toEqual([
      { op: "fillRect", x: 0, y: 0, width: canvasSize.width, height: canvasSize.height, color: "rgb(12, 34, 56)" },
      { op: "fillRect", x: 0, y: 0, width: canvasSize.width, height: canvasSize.height, color: "rgba(255, 255, 255, 0.05)" },
    ]);
    expect(draws).toContainEqual({ op: "scale", x: 2, y: 2 });
    // The rule under the first cell, at its bottom edge in table space.
    expect(fills()).toContainEqual({
      op: "fillRect",
      x: TABLE_PNG_MARGIN,
      y: TABLE_PNG_MARGIN + 38,
      width: 100,
      height: 2,
      color: "rgb(255, 0, 0)",
    });
    expect(texts().map(({ text, x, color }) => ({ text, x, color }))).toEqual([
      { text: "Name", x: 18 - 10 + TABLE_PNG_MARGIN, color: "rgb(200, 200, 200)" },
      { text: "Offscreen", x: 508 - 10 + TABLE_PNG_MARGIN, color: "rgb(200, 200, 200)" },
    ]);
    // An ancestor's scroll clip never cuts the picture.
    expect(draws).not.toContainEqual({ op: "clip" });
  });

  it("draws each line of wrapped text where layout put it", async () => {
    const table = mount(`<table><tbody><tr><td>alpha beta gamma</td></tr></tbody></table>`);
    const cell = table.querySelector("td")!;
    place(table, 0, 0, 80, 60);
    words(cell, [4, 0, 40], [46, 0, 30], [4, 20, 45]);

    await renderTablePng(table);

    expect(texts().map(({ text, x, y }) => ({ text, x, y }))).toEqual([
      { text: "alpha", x: 4 + TABLE_PNG_MARGIN, y: TABLE_PNG_MARGIN + 3 + 11 },
      { text: "beta", x: 46 + TABLE_PNG_MARGIN, y: TABLE_PNG_MARGIN + 3 + 11 },
      { text: "gamma", x: 4 + TABLE_PNG_MARGIN, y: TABLE_PNG_MARGIN + 20 + 3 + 11 },
    ]);
  });

  it("draws right-to-left text in its own direction", async () => {
    const table = mount(`<table><tbody><tr><td style="direction: rtl">שלום</td></tr></tbody></table>`);
    place(table, 0, 0, 80, 20);
    words(table.querySelector("td")!, [30, 0, 40]);

    await renderTablePng(table);

    expect(texts()).toMatchObject([{ text: "שלום", x: 30 + TABLE_PNG_MARGIN, direction: "rtl" }]);
  });

  it("leaves out text that is hidden, transparent or clipped away", async () => {
    const table = mount(`<table><tbody><tr>
      <td>shown</td>
      <td style="display: none">none</td>
      <td style="visibility: hidden">invisible</td>
      <td style="opacity: 0">transparent</td>
      <td><span style="position: absolute; clip-path: inset(50%)">label</span></td>
    </tr></tbody></table>`);
    place(table, 0, 0, 300, 20);
    const cells = [...table.querySelectorAll("td")];
    words(cells[0]!, [0, 0, 40]);
    words(cells[1]!, [50, 0, 40]);
    words(cells[2]!, [100, 0, 40]);
    words(cells[3]!, [150, 0, 40]);
    words(cells[4]!.querySelector("span")!, [200, 0, 40]);

    await renderTablePng(table);

    expect(texts().map((draw) => draw.text)).toEqual(["shown"]);
  });

  it.each([
    ["light text (a dark theme) on a dark page", "rgb(240, 240, 240)", "#16171a"],
    ["dark text (a light theme) on white", "rgb(20, 20, 20)", "#ffffff"],
  ])("fills %s when nothing behind the table is opaque", async (_label, color, backdrop) => {
    const table = mount(`<table style="color: ${color}"><tbody><tr><td>x</td></tr></tbody></table>`);
    place(table, 0, 0, 40, 20);

    await renderTablePng(table);

    expect(fills()[0]).toMatchObject({ x: 0, y: 0, color: backdrop });
  });

  it.each([
    ["the table left the page", () => {
      const table = mount(`<table><tbody><tr><td>x</td></tr></tbody></table>`);
      table.remove();
      return table;
    }, /left the page/],
    ["the table has no size", () => mount(`<table><tbody><tr><td>x</td></tr></tbody></table>`), /no size/],
    ["no 2D canvas is available", () => {
      contextAvailable = false;
      const table = mount(`<table><tbody><tr><td>x</td></tr></tbody></table>`);
      place(table, 0, 0, 40, 20);
      return table;
    }, /canvas is unavailable/],
    ["the encode yields nothing", () => {
      encodedBlob = null;
      const table = mount(`<table><tbody><tr><td>x</td></tr></tbody></table>`);
      place(table, 0, 0, 40, 20);
      return table;
    }, /could not be encoded/],
  ])("rejects when %s", async (_label, setup, message) => {
    await expect(renderTablePng(setup())).rejects.toThrow(message);
  });
});

describe("the image's scale", () => {
  it.each([
    ["the screen's density", 400, 200, 2, 2],
    ["at least 1 on a low-density screen", 400, 200, 0.5, 1],
    ["at most 3", 400, 200, 4, 3],
    ["inside the 16,384 px side limit", 20_000, 100, 2, 16_384 / (20_000 + 2 * TABLE_PNG_MARGIN)],
    ["inside Safari's canvas area limit", 5_000, 5_000, 3, 4_096 / (5_000 + 2 * TABLE_PNG_MARGIN)],
  ])("keeps %s", async (_label, width, height, density, scale) => {
    vi.stubGlobal("devicePixelRatio", density);
    const table = mount(`<table style="background-color: rgb(0, 0, 0)"><tbody><tr><td></td></tr></tbody></table>`);
    place(table, 0, 0, width, height);

    await renderTablePng(table);

    const expected = {
      width: (width + 2 * TABLE_PNG_MARGIN) * scale,
      height: (height + 2 * TABLE_PNG_MARGIN) * scale,
    };
    // Rounded down to whole device pixels.
    expect(expected.width - canvasSize.width).toBeGreaterThanOrEqual(0);
    expect(expected.width - canvasSize.width).toBeLessThan(1.001);
    expect(expected.height - canvasSize.height).toBeGreaterThanOrEqual(0);
    expect(expected.height - canvasSize.height).toBeLessThan(1.001);
    expect(canvasSize.width * canvasSize.height).toBeLessThanOrEqual(16_777_216);
    expect(Math.max(canvasSize.width, canvasSize.height)).toBeLessThanOrEqual(16_384);
  });
});
