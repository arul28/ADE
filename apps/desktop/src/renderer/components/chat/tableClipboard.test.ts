/* @vitest-environment jsdom */

import { afterEach, describe, expect, it } from "vitest";

import { monospaceWidth, serializeTableForChat, serializeTableToMarkdown } from "./tableClipboard";

function mountTable(html: string): HTMLTableElement {
  const host = document.createElement("div");
  host.innerHTML = `<table>${html}</table>`;
  document.body.append(host);
  return host.querySelector("table")!;
}

const fenced = (lines: string[], fence = "```") => `${fence}\n${lines.join("\n")}\n${fence}`;
const pre = (lines: string[]) => `<meta charset="utf-8"><pre>${lines.join("\n")}</pre>`;

afterEach(() => {
  document.body.innerHTML = "";
});

describe("serializeTableToMarkdown", () => {
  it("writes a padded GFM table with each column's alignment and inline Markdown", () => {
    const table = mountTable(`
      <thead><tr><th>A</th><th style="text-align: center">B</th><th style="text-align: right">C</th><th align="left">D</th></tr></thead>
      <tbody>
        <tr><td><code>x|y</code></td><td><strong>b</strong></td><td>1</td><td><a href="https://x.dev">site</a></td></tr>
        <tr><td colspan="2">wide</td><td>22</td><td><em>it</em> <a href="/local/path">path</a></td></tr>
      </tbody>`);

    expect(serializeTableToMarkdown(table)).toBe([
      "| A      |   B   |   C | D                     |",
      "| ------ | :---: | --: | :-------------------- |",
      "| `x\\|y` | **b** |   1 | [site](https://x.dev) |",
      "| wide   |       |  22 | *it* path             |",
    ].join("\n"));
  });

  it("grows an inline code span past the backticks inside it and folds line breaks", () => {
    const table = mountTable(`<tr><th>X</th></tr><tr><td><code>a\`b</code><br>next<p>para</p></td></tr>`);

    expect(serializeTableToMarkdown(table)).toBe([
      `| X${" ".repeat(16)} |`,
      `| ${"-".repeat(17)} |`,
      "| ``a`b`` next para |",
    ].join("\n"));
  });

  it("escapes literal Markdown characters but keeps real formatting and code as they are", () => {
    const table = mountTable(`<tr><th>Role</th></tr><tr><td>*admin* <em>italic</em> <code>*raw*</code> a_b [x] ~y~ \\ <a href="https://x.dev/a_b">https://x.dev/a_b</a> <a href="https://x.dev">see *docs*</a></td></tr>`);

    expect(serializeTableToMarkdown(table).split("\n")[2]).toBe(
      "| \\*admin\\* *italic* `*raw*` a\\_b \\[x\\] \\~y\\~ \\\\ https://x.dev/a_b [see \\*docs\\*](https://x.dev) |",
    );
  });

  it("returns nothing for a table with no cells", () => {
    expect(serializeTableToMarkdown(mountTable(""))).toBe("");
    expect(serializeTableForChat(mountTable("<tbody><tr></tr></tbody>"))).toEqual({ text: "", html: "" });
  });
});

describe("serializeTableForChat", () => {
  it("aligns columns by display width: CJK and emoji take two, text-style symbols one", () => {
    const table = mountTable(`
      <thead><tr><th>Name</th><th style="text-align: right">Qty</th><th style="text-align: center">Tag</th></tr></thead>
      <tbody>
        <tr><td>東京</td><td>5</td><td>😀</td></tr>
        <tr><td>Ada</td><td>1,200</td><td>©</td></tr>
        <tr><td>🇺🇸</td><td>7</td><td>1️⃣</td></tr>
      </tbody>`);
    const lines = [
      "Name    Qty  Tag",
      "----  -----  ---",
      `東京${" ".repeat(6)}5  😀`,
      "Ada   1,200   ©",
      `🇺🇸${" ".repeat(8)}7  1️⃣`,
    ];

    expect(serializeTableForChat(table)).toEqual({ text: fenced(lines), html: pre(lines) });
  });

  it.each([
    ["ascii", "abc", 3],
    ["CJK", "東京", 4],
    ["Hangul", "한국", 4],
    ["full-width", "ＡＢ", 4],
    ["emoji", "😀", 2],
    ["ZWJ family", "👨‍👩‍👧", 2],
    ["flag", "🇯🇵", 2],
    ["keycap", "1️⃣", 2],
    ["text-style symbol", "©", 1],
    ["emoji-style symbol", "©️", 2],
  ])("counts %s as its monospace width", (_label, text, width) => {
    expect(monospaceWidth(text)).toBe(width);
  });

  it("keeps values under their headers across spans and puts the footer last", () => {
    const table = mountTable(`
      <thead><tr><th>A</th><th>B</th><th>C</th></tr></thead>
      <tfoot><tr><td>total</td><td></td><td>9</td></tr></tfoot>
      <tbody>
        <tr><td rowspan="2">tall</td><td colspan="2">wide</td></tr>
        <tr><td>b2</td><td>c2</td></tr>
      </tbody>`);

    expect(serializeTableForChat(table).text).toBe(fenced([
      "A      B     C",
      "-----  ----  --",
      "tall   wide",
      "       b2    c2",
      "total        9",
    ]));
  });

  it("bounds a rowspan by its row group and runs rowspan=0 to the group's end", () => {
    const table = mountTable(`
      <thead><tr><th rowspan="0">A</th><th>B</th></tr></thead>
      <tbody>
        <tr><td rowspan="2">X</td><td rowspan="2">P</td></tr>
        <tr></tr>
        <tr><td>Y</td><td>Z</td></tr>
      </tbody>`);

    expect(serializeTableForChat(table).text).toBe(fenced(["A  B", "-  -", "X  P", "Y  Z"]));
  });

  it("grows the fence past backtick runs in a cell and escapes the HTML flavor", () => {
    const table = mountTable(`<tr><th>Code</th><th>Op</th></tr><tr><td>\`\`\`js</td><td>a &lt; b &amp; "c"</td></tr>`);
    const lines = ["Code   Op", "-----  -----------", "```js  a < b & \"c\""];

    expect(serializeTableForChat(table)).toEqual({
      text: fenced(lines, "````"),
      html: `<meta charset="utf-8"><pre>Code   Op\n-----  -----------\n\`\`\`js  a &lt; b &amp; &quot;c&quot;</pre>`,
    });
  });

  it("leaves hidden labels and icons out of a cell", () => {
    const table = mountTable(`<tr><th>File</th></tr><tr><td><svg><title>icon</title></svg><span aria-hidden="true">•</span>app.ts<span hidden>secret</span></td></tr>`);

    expect(serializeTableForChat(table).text).toBe(fenced(["File", "------", "app.ts"]));
  });
});
