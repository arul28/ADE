/* @vitest-environment jsdom */

import { describe, expect, it } from "vitest";
import {
  composerCursorOffsetAt,
  composerPointAtCursorOffset,
  serializeComposerDom,
  serializedComposerOffsetAt,
} from "./composerChipDom";

const URL = "https://github.com/arul28/DAEX/pull/1234";

describe("serialized composer selection offsets", () => {
  it("counts a chip's canonical token instead of its display label", () => {
    const editor = document.createElement("div");
    editor.innerHTML = [
      '<span data-composer-chip="mention" data-composer-chip-text="@chat:chat-1">',
      '<span data-composer-chip-label>a b c</span></span>',
      " follow up",
    ].join("");
    const followUp = editor.lastChild!;
    const serialized = serializeComposerDom(editor).text;

    expect(serialized).toBe("@chat:chat-1 follow up");
    expect(serializedComposerOffsetAt(editor, followUp, followUp.textContent!.length, serialized))
      .toBe(serialized.length);
  });

  it("maps a caret after a chip to the serialized token boundary", () => {
    const editor = document.createElement("div");
    editor.innerHTML = [
      '<span data-composer-chip="mention" data-composer-chip-text="@chat:chat-1">',
      '<span data-composer-chip-label>a b c</span></span>',
      " follow up",
    ].join("");
    const serialized = serializeComposerDom(editor).text;

    expect(serializedComposerOffsetAt(editor, editor, 1, serialized)).toBe("@chat:chat-1".length);
  });
});

describe("caret offsets beside chips and context cards", () => {
  it("round trips every caret point and keeps a caret after a chip after it", () => {
    const editor = document.createElement("div");
    editor.innerHTML = [
      '<span contenteditable="false" data-ios-context-id="ios-1">',
      '<span>iPhone 17 Pro Max · Button Continue · a long label that must not count</span></span>',
      " before ",
      `<span contenteditable="false" data-composer-chip="smart-link" data-composer-chip-text="${URL}">`,
      '<span data-smart-link-label>arul28/DAEX#1234</span></span>',
      "   tail<br>next",
    ].join("");

    const chip = editor.querySelector<HTMLElement>("[data-composer-chip]")!;
    const chipIndex = Array.prototype.indexOf.call(chip.parentNode!.childNodes, chip);
    const afterChipOffset = composerCursorOffsetAt(editor, editor, chipIndex + 1);
    const afterChip = composerPointAtCursorOffset(editor, afterChipOffset);
    // A caret typed after the pasted link must come back after its chip.
    expect(afterChip.node).toBe(chip.parentNode);
    expect(afterChip.offset).toBe(chipIndex + 1);

    // Every raw text point beside them reads and writes back the same offset:
    // the context card's label, the repeated spaces and the line break cannot
    // shift it.
    const texts: Text[] = [];
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode() as Text | null;
    while (node) {
      if (!node.parentElement?.closest("[data-composer-chip], [data-ios-context-id]")) texts.push(node);
      node = walker.nextNode() as Text | null;
    }
    expect(texts.length).toBeGreaterThanOrEqual(3);
    for (const text of texts) {
      for (let offset = 0; offset <= text.textContent!.length; offset += 1) {
        const cursor = composerCursorOffsetAt(editor, text, offset);
        const point = composerPointAtCursorOffset(editor, cursor);
        expect(
          composerCursorOffsetAt(editor, point.node, point.offset),
          `"${text.textContent}" at ${offset}`,
        ).toBe(cursor);
      }
    }
  });

  it("keeps a caret on the line it was on across a line break", () => {
    const editor = document.createElement("div");
    editor.innerHTML = "first<br>second";
    const second = editor.lastChild as Text;
    const startOfSecond = composerCursorOffsetAt(editor, second, 0);
    // Five letters plus the line break, so it is not the same as the end of
    // "first" (which is 5).
    expect(startOfSecond).toBe(6);
    const point = composerPointAtCursorOffset(editor, startOfSecond);
    expect(point.node).toBe(editor);
    expect(point.offset).toBe(2);
    // The other side still round-trips: the end of "first" stays there.
    expect(composerPointAtCursorOffset(editor, 5)).toEqual({ node: editor.firstChild, offset: 5 });

    const blocks = document.createElement("div");
    blocks.innerHTML = "<div>line one</div><div>line two</div>";
    const firstBlock = blocks.firstElementChild as HTMLElement;
    const secondBlock = blocks.lastElementChild as HTMLElement;
    // A caret inside a block's text picks up only the blocks before it, never the
    // ending newline of the block it is still inside.
    const insideSecondBlock = composerCursorOffsetAt(blocks, secondBlock.firstChild!, 3);
    expect(insideSecondBlock).toBe("line one".length + 1 + 3);
    expect(composerPointAtCursorOffset(blocks, insideSecondBlock)).toEqual({ node: secondBlock.firstChild, offset: 3 });
    const loneBlock = document.createElement("div");
    loneBlock.innerHTML = "<div>second</div>";
    expect(composerCursorOffsetAt(loneBlock, loneBlock.firstElementChild!.firstChild!, 3)).toBe(3);
    expect(composerPointAtCursorOffset(loneBlock, 3)).toEqual({ node: loneBlock.firstElementChild!.firstChild, offset: 3 });
    // The end of the first block stays at its text end...
    const endOfFirstBlock = composerCursorOffsetAt(blocks, firstBlock.firstChild!, "line one".length);
    expect(endOfFirstBlock).toBe("line one".length);
    expect(composerPointAtCursorOffset(blocks, endOfFirstBlock)).toEqual({ node: firstBlock.firstChild, offset: "line one".length });
    // ...and the start of the second block is inside that block, before its
    // content, so a chip inserted there sits on the second line.
    const startOfSecondBlock = composerCursorOffsetAt(blocks, secondBlock.firstChild!, 0);
    expect(startOfSecondBlock).toBe("line one".length + 1);
    expect(composerPointAtCursorOffset(blocks, startOfSecondBlock)).toEqual({ node: secondBlock, offset: 0 });
  });

  it("preserves newlines and caret offsets when Blink splits inline text before a block div", () => {
    const editor = document.createElement("div");
    editor.innerHTML = `hello first<div>${URL}</div>`;
    expect(serializeComposerDom(editor).text).toBe(`hello first\n${URL}`);

    const secondDiv = editor.lastElementChild as HTMLElement;
    const secondText = secondDiv.firstChild as Text;
    const endOfFirstLine = composerCursorOffsetAt(editor, editor.firstChild!, "hello first".length);
    expect(endOfFirstLine).toBe("hello first".length);
    expect(composerPointAtCursorOffset(editor, endOfFirstLine)).toEqual({ node: editor.firstChild, offset: "hello first".length });

    const startOfSecondLine = composerCursorOffsetAt(editor, secondText, 0);
    expect(startOfSecondLine).toBe("hello first".length + 1);
    expect(composerPointAtCursorOffset(editor, startOfSecondLine)).toEqual({ node: secondDiv, offset: 0 });

    const endOfSecondLine = composerCursorOffsetAt(editor, secondText, URL.length);
    expect(endOfSecondLine).toBe("hello first".length + 1 + URL.length);
    expect(composerPointAtCursorOffset(editor, endOfSecondLine)).toEqual({ node: secondText, offset: URL.length });

    const blankLine = document.createElement("div");
    blankLine.innerHTML = "hello<div><br></div>";
    expect(serializeComposerDom(blankLine).text).toBe("hello\n");

    const leadingBreak = document.createElement("div");
    leadingBreak.innerHTML = "<div><br>x</div>";
    expect(serializeComposerDom(leadingBreak).text).toBe("\nx");
    expect(serializedComposerOffsetAt(leadingBreak, leadingBreak.firstElementChild!, 1)).toBe(1);
  });
});
