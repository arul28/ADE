/** Small safe markdown renderer shared by chat transcripts and PR descriptions (`textContent` only). */
import { h } from "./dom";

const NUM_CELL = /^[$€£¥+-]?\d[\d.,%¢]*$/;

export function mdBlocks(text: string, container: HTMLElement): HTMLElement {
  // HTML comments (bot markers) and `<details>`-style tags say nothing here.
  const clean = text.replace(/<!--[\s\S]*?-->/g, "").replace(/<\/?(details|summary|br|sub|sup|p|div)[^>]*>/gi, "");
  const parts = clean.split(/\n?```[^\n]*\n?/);
  parts.forEach((part, i) => {
    if (i % 2 === 1) { container.appendChild(h("pre", null, part.replace(/\n$/, ""))); return; }
    for (const para of part.split(/\n{2,}/)) {
      let t = para.trim();
      if (!t) continue;
      const lines = t.split("\n");
      const table = mdTable(lines);
      if (table) { container.appendChild(table); continue; }
      const heading = /^#{1,6}\s+(.*)$/.exec(lines[0]!);
      if (heading) {
        container.appendChild(inlineMd(h("p", { cls: "mdh" }), heading[1]!));
        lines.shift();
        t = lines.join("\n").trim();
        if (!t) continue;
      } else if (/^\*\*[^*\n]+\*\*:?$/.test(lines[0]!.trim())) {
        const inner = lines[0]!.trim().replace(/^\*\*/, "").replace(/\*\*:?$/, (m) => m.endsWith(":") ? ":" : "");
        container.appendChild(inlineMd(h("p", { cls: "mdh" }), inner));
        lines.shift();
        t = lines.join("\n").trim();
        if (!t) continue;
      }
      // Runs of list lines become lists; the lines between them stay text.
      const item = /^(\s*)([-*+]|\d+\.)\s+/;
      let textLines: string[] = [];
      let list: HTMLElement | null = null;
      const flush = () => { if (textLines.length) container.appendChild(inlineMd(h("p"), textLines.join("\n"))); textLines = []; };
      for (const l of t.split("\n")) {
        const m = item.exec(l);
        if (m) {
          flush();
          if (!list) { list = h("ul"); container.appendChild(list); }
          list.appendChild(inlineMd(h("li", m[1]!.length >= 2 ? { cls: "sub" } : null), l.slice(m[0].length)));
        } else {
          list = null;
          textLines.push(l);
        }
      }
      flush();
    }
  });
  return container;
}

/** A GitHub table (`| a | b |` over `|---|---|`), compactly sized with right-aligned numeric columns. */
function mdTable(lines: string[]): HTMLElement | null {
  const sep = lines.findIndex((l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l));
  if (sep < 1 || !lines.slice(sep - 1).every((l) => l.includes("|"))) return null;
  const cells = (l: string) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  const headCells = cells(lines[sep - 1]!);
  const bodyRows = lines.slice(sep + 1).map(cells);
  const numericCol = headCells.map((_, ci) => bodyRows.length > 0 && bodyRows.every((r) => !r[ci] || NUM_CELL.test(r[ci]!)));
  const wrap = h("div", { cls: "mdt" });
  const lead = lines.slice(0, sep - 1).join("\n").trim();
  if (lead) wrap.appendChild(inlineMd(h("p"), lead));
  const head = h("tr");
  headCells.forEach((c, ci) => head.appendChild(inlineMd(h("th", numericCol[ci] ? { cls: "num-cell" } : null), c)));
  const body = h("tbody");
  for (const r of bodyRows) {
    const tr = h("tr");
    r.forEach((c, ci) => tr.appendChild(inlineMd(h("td", numericCol[ci] ? { cls: "num-cell" } : null), c)));
    body.appendChild(tr);
  }
  wrap.appendChild(h("div", { cls: "mdt-scroll" }, h("table", null, h("thead", null, head), body)));
  return wrap;
}

function inlineMd(el: HTMLElement, t: string): HTMLElement {
  // Links keep their words; images and their alt text are dropped.
  const plain = t.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  for (const b of plain.split(/(`[^`\n]+`|\*\*[^*\n]+?\*\*)/)) {
    if (!b) continue;
    if (b.charAt(0) === "`" && b.length > 1) el.appendChild(h("code", null, b.slice(1, -1)));
    else if (b.slice(0, 2) === "**" && b.length > 4) el.appendChild(inlineMd(h("strong"), b.slice(2, -2)));
    else el.appendChild(document.createTextNode(b));
  }
  return el;
}
