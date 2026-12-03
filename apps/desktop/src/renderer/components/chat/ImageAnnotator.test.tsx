/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ImageAnnotator } from "./ImageAnnotator";

/**
 * jsdom decodes no images and lays nothing out, so the image is a stand-in
 * that "loads" with a natural size, and the canvas is laid out 1:1 with it.
 */
class FakeImage {
  naturalWidth = 400;
  naturalHeight = 200;
  width = 400;
  height = 200;
  decoding = "auto";
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_value: string) {
    queueMicrotask(() => this.onload?.());
  }
}

function stubCanvas(): void {
  vi.stubGlobal("Path2D", class {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return {
      save() {},
      restore() {},
      scale() {},
      translate() {},
      drawImage() {},
      stroke() {},
      fill() {},
      beginPath() {},
      arc() {},
      fillText() {},
      strokeText() {},
      measureText: (text: string) => ({ width: text.length * 8 }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      putImageData() {},
    } as unknown as CanvasRenderingContext2D;
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,UE5H");
}

/** jsdom has no PointerEvent; without one the pointer's position is dropped. */
class FakePointerEvent extends MouseEvent {
  pointerId: number;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
  }
}

beforeEach(() => {
  vi.stubGlobal("Image", FakeImage);
  if (typeof window.PointerEvent === "undefined") vi.stubGlobal("PointerEvent", FakePointerEvent);
  vi.spyOn(SVGElement.prototype, "getBoundingClientRect").mockReturnValue({
    left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderAnnotator(props: Partial<Parameters<typeof ImageAnnotator>[0]> = {}) {
  const onSave = props.onSave ?? vi.fn(async () => {});
  const onCancel = props.onCancel ?? vi.fn();
  const outerKeyDown = vi.fn();
  render(
    // Stands in for the preview dialog, which closes on an Escape that reaches it.
    <div onKeyDown={outerKeyDown}>
      <ImageAnnotator loadImageDataUrl={async () => "data:image/png;base64,AAAA"} title="shot.png" {...props} onSave={onSave} onCancel={onCancel} />
    </div>,
  );
  const root = await screen.findByTestId("image-annotator");
  const canvas = screen.getByLabelText("Image being marked up");
  return { root, canvas, onSave, onCancel, outerKeyDown };
}

function pressed(label: string): boolean {
  return screen.getByRole("button", { name: label }).getAttribute("aria-pressed") === "true";
}

function drawStroke(canvas: Element, from: [number, number], to: [number, number]) {
  fireEvent.pointerDown(canvas, { button: 0, pointerId: 1, clientX: from[0], clientY: from[1] });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: (from[0] + to[0]) / 2, clientY: (from[1] + to[1]) / 2 });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(canvas, { pointerId: 1, clientX: to[0], clientY: to[1] });
}

const markCount = (canvas: Element) => canvas.querySelectorAll("[data-mark-id]").length;

describe("ImageAnnotator", () => {
  it("switches tools by letter, but not while a text label is being typed", async () => {
    const { root, canvas } = await renderAnnotator();
    expect(pressed("Pen")).toBe(true);
    fireEvent.keyDown(root, { key: "a" });
    expect(pressed("Arrow")).toBe(true);
    fireEvent.keyDown(root, { key: "T" });
    expect(pressed("Text label")).toBe(true);

    fireEvent.pointerDown(canvas, { button: 0, pointerId: 1, clientX: 50, clientY: 50 });
    const field = await screen.findByLabelText("Text label", { selector: "textarea" });
    fireEvent.change(field, { target: { value: "bad" } });
    fireEvent.keyDown(field, { key: "e" });
    fireEvent.keyDown(field, { key: "z", ctrlKey: true });
    expect(pressed("Text label")).toBe(true);
    expect(screen.getByLabelText("Text label", { selector: "textarea" })).toBeTruthy();
  });

  it("keeps Escape inside while typing a label and commits the label", async () => {
    const { canvas, onCancel, outerKeyDown } = await renderAnnotator();
    fireEvent.keyDown(screen.getByTestId("image-annotator"), { key: "t" });
    fireEvent.pointerDown(canvas, { button: 0, pointerId: 1, clientX: 40, clientY: 40 });
    const field = await screen.findByLabelText("Text label", { selector: "textarea" });
    fireEvent.change(field, { target: { value: "Bug here" } });
    fireEvent.keyDown(field, { key: "Escape" });

    expect(outerKeyDown).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Text label", { selector: "textarea" })).toBeNull();
    expect(canvas.querySelector("text[data-mark-id]")?.textContent).toBe("Bug here");
  });

  it("undoes and redoes a stroke from the keyboard, Ctrl+Y included", async () => {
    const { root, canvas } = await renderAnnotator();
    drawStroke(canvas, [10, 10], [120, 80]);
    expect(markCount(canvas)).toBe(1);

    fireEvent.keyDown(root, { key: "z", ctrlKey: true });
    expect(markCount(canvas)).toBe(0);
    fireEvent.keyDown(root, { key: "z", ctrlKey: true, shiftKey: true });
    expect(markCount(canvas)).toBe(1);
    fireEvent.keyDown(root, { key: "z", metaKey: true });
    expect(markCount(canvas)).toBe(0);
    fireEvent.keyDown(root, { key: "y", ctrlKey: true });
    expect(markCount(canvas)).toBe(1);
  });

  it("erases the thin arrow inside a freehand loop, not the loop", async () => {
    const { root, canvas } = await renderAnnotator();
    // A loop, then an arrow inside it.
    fireEvent.pointerDown(canvas, { button: 0, pointerId: 1, clientX: 20, clientY: 20 });
    for (const [x, y] of [[300, 20], [300, 180], [20, 180], [20, 20]] as const) {
      fireEvent.pointerMove(canvas, { pointerId: 1, clientX: x, clientY: y });
    }
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    fireEvent.keyDown(root, { key: "a" });
    drawStroke(canvas, [100, 100], [200, 100]);
    const kinds = () => Array.from(canvas.querySelectorAll("[data-mark-id]")).map((node) => node.tagName.toLowerCase());
    expect(kinds()).toEqual(["path", "g"]);

    fireEvent.keyDown(root, { key: "e" });
    fireEvent.pointerDown(canvas, { button: 0, pointerId: 1, clientX: 150, clientY: 101 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    expect(kinds()).toEqual(["path"]);
  });

  it("leaves at once when there is nothing to lose, and asks first when there is", async () => {
    const first = await renderAnnotator();
    fireEvent.keyDown(first.root, { key: "Escape" });
    expect(first.onCancel).toHaveBeenCalledTimes(1);
    expect(first.outerKeyDown).not.toHaveBeenCalled();
    cleanup();

    const second = await renderAnnotator();
    drawStroke(second.canvas, [10, 10], [100, 100]);
    fireEvent.keyDown(second.root, { key: "Escape" });
    const confirm = await screen.findByRole("alertdialog");
    expect(within(confirm).getByText("Discard your markup?")).toBeTruthy();
    // Pressing the toolbar's Cancel while it is open never stacks another confirm.
    fireEvent.click(within(second.root).getByText("Cancel"));
    await act(async () => {});
    expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
    expect(second.onCancel).not.toHaveBeenCalled();

    // Escape in the confirm keeps editing: the marks stay.
    await act(async () => {
      fireEvent.keyDown(confirm, { key: "Escape" });
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(second.onCancel).not.toHaveBeenCalled();
    expect(markCount(second.canvas)).toBe(1);

    fireEvent.keyDown(second.root, { key: "Escape" });
    const again = await screen.findByRole("alertdialog");
    await act(async () => {
      fireEvent.click(within(again).getByRole("button", { name: "Discard" }));
    });
    expect(second.onCancel).toHaveBeenCalledTimes(1);
  });

  it("saves a flattened PNG, and shows the failure inline when saving fails", async () => {
    stubCanvas();
    const onSave = vi.fn()
      .mockRejectedValueOnce(new Error("The attachment could not be staged."))
      .mockResolvedValueOnce(undefined);
    const { canvas } = await renderAnnotator({ onSave });
    drawStroke(canvas, [10, 10], [100, 100]);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
    });
    expect(onSave).toHaveBeenCalledWith({
      data: "UE5H",
      mimeType: "image/png",
      width: 400,
      height: 200,
      originalDataUrl: "data:image/png;base64,AAAA",
    });
    expect(await screen.findByText("Couldn't save the markup")).toBeTruthy();
    expect(screen.getByText(/could not be staged/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done" }).hasAttribute("disabled")).toBe(false);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
    });
    expect(onSave).toHaveBeenCalledTimes(2);
  });

  it("crops with undo, and Done with no edits saves nothing", async () => {
    const onCancel = vi.fn();
    const { root, canvas, onSave } = await renderAnnotator({ onCancel });
    fireEvent.keyDown(root, { key: "c" });
    // Drag the bottom-right corner in.
    fireEvent.pointerDown(canvas, { button: 0, pointerId: 1, clientX: 400, clientY: 200 });
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 200, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Apply crop" }));
    expect(canvas.getAttribute("viewBox")).toBe("0 0 200 100");

    fireEvent.keyDown(root, { key: "z", ctrlKey: true });
    expect(canvas.getAttribute("viewBox")).toBe("0 0 400 200");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("offers Revert to original only when there is one", async () => {
    const onRevertToOriginal = vi.fn(async () => {});
    await renderAnnotator({ onRevertToOriginal });
    expect(screen.queryByRole("button", { name: /Revert to original/ })).toBeNull();
    cleanup();

    await renderAnnotator({ onRevertToOriginal, canRevertToOriginal: true });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Revert to original/ }));
    });
    expect(onRevertToOriginal).toHaveBeenCalledTimes(1);
  });
});
