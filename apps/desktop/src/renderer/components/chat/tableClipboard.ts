/**
 * Text forms of a rendered chat table, for its copy toolbar (`MarkdownTable`).
 *
 * Both read the table the renderer drew, not the reply's source, so what is
 * copied is what the reader sees: a span stays under its header, and a footer
 * comes last whatever its place in the markup. Spans are laid onto the grid
 * the HTML table model renders (a row group bounds every rowspan, an empty row
 * still takes a row), and each spanned slot is left empty.
 */

type TableColumnAlign = "left" | "center" | "right" | "";

export type TableChatClipboard = {
  /** A code fence of space-aligned columns: WhatsApp, Slack and Teams show it monospaced. */
  text: string;
  /** The same columns as `<pre>`, which rich paste targets (Slack, Teams) keep as a code block. */
  html: string;
};

type GridSlot = { cell: Element; origin: boolean };

const TABLE_SECTION_TAGS = new Set(["THEAD", "TBODY", "TFOOT"]);
/** Elements that start a new line inside a cell; a copied cell is one line. */
const CELL_BLOCK_TAGS = new Set(["P", "DIV", "LI", "UL", "OL", "PRE", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6"]);

function isSkipped(element: Element): boolean {
  return element.tagName === "svg"
    || element.tagName === "SVG"
    || element.tagName === "SCRIPT"
    || element.tagName === "STYLE"
    || element.hasAttribute("hidden")
    || element.getAttribute("aria-hidden") === "true";
}

function parseSpan(value: string | null): number {
  if (value === null) return 1;
  const span = Number.parseInt(value, 10);
  return Number.isNaN(span) || span < 0 ? 1 : span;
}

/** The DOM normalizes spans; the attribute covers elements that never went through it. */
function cellSpan(cell: Element, property: "colSpan" | "rowSpan", attribute: "colspan" | "rowspan"): number {
  const span = (cell as Partial<HTMLTableCellElement>)[property];
  return typeof span === "number" ? span : parseSpan(cell.getAttribute(attribute));
}

/** Row groups in render order: header and body groups as written, footers last. */
function tableRowGroups(table: Element): Element[][] {
  const groups: Element[][] = [];
  const footers: Element[][] = [];
  // Consecutive rows directly in the table form one group.
  let looseRows: Element[] | undefined;
  for (const child of Array.from(table.children)) {
    if (child.tagName === "TR") {
      if (!looseRows) groups.push((looseRows = []));
      looseRows.push(child);
      continue;
    }
    looseRows = undefined;
    if (TABLE_SECTION_TAGS.has(child.tagName)) {
      const rows = Array.from(child.children).filter((row) => row.tagName === "TR");
      (child.tagName === "TFOOT" ? footers : groups).push(rows);
    }
  }
  return [...groups, ...footers];
}

/** Rows of slots as the table renders them; rows with no cell of their own are dropped. */
function tableGrid(table: Element): GridSlot[][] {
  const grid: Array<{ slots: GridSlot[]; hasCells: boolean }> = [];
  for (const groupRows of tableRowGroups(table)) {
    const start = grid.length;
    for (let index = 0; index < groupRows.length; index++) grid.push({ slots: [], hasCells: false });
    groupRows.forEach((row, offset) => {
      const gridRow = grid[start + offset]!;
      let column = 0;
      for (const cell of Array.from(row.children)) {
        if (cell.tagName !== "TH" && cell.tagName !== "TD") continue;
        gridRow.hasCells = true;
        while (gridRow.slots[column]) column++;
        const colSpan = Math.max(1, cellSpan(cell, "colSpan", "colspan"));
        const remaining = groupRows.length - offset;
        // rowspan="0" runs to the end of its row group.
        const rowSpan = Math.min(cellSpan(cell, "rowSpan", "rowspan") || remaining, remaining);
        for (let down = 0; down < rowSpan; down++) {
          for (let across = 0; across < colSpan; across++) {
            grid[start + offset + down]!.slots[column + across] = { cell, origin: down === 0 && across === 0 };
          }
        }
        column += colSpan;
      }
    });
  }
  return grid.filter((row) => row.hasCells).map((row) => row.slots);
}

function cellAlign(cell: Element | undefined): TableColumnAlign {
  if (!cell) return "";
  const value = ((cell as HTMLElement).style?.textAlign || cell.getAttribute("align") || "").toLowerCase();
  if (value === "center") return "center";
  if (value === "right" || value === "end") return "right";
  if (value === "left" || value === "start") return "left";
  return "";
}

/** Each column's alignment, read from the header row (where GFM puts it). */
function columnAligns(grid: GridSlot[][], columns: number): TableColumnAlign[] {
  return Array.from({ length: columns }, (_, column) => cellAlign(grid[0]?.[column]?.cell));
}

/** Text of a node with every line break and run of spaces folded into one space. */
function plainCellText(node: Node): string {
  return collectText(node, false).replace(/\s+/g, " ").trim();
}

function longestBacktickRun(text: string): number {
  let longest = 0;
  for (const match of text.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  return longest;
}

function inlineCode(text: string): string {
  const ticks = "`".repeat(longestBacktickRun(text) + 1);
  // A span that starts or ends with a backtick needs a space inside its fence.
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${ticks}${pad}${text}${pad}${ticks}`;
}

function markdownHref(href: string | null): string | null {
  if (!href) return null;
  return /^(?:https?:|mailto:)/i.test(href) ? href : null;
}

/**
 * Backslash-escapes what Markdown would read as syntax in a cell's literal
 * text, so `*admin*` shown on screen copies as `\*admin\*`, not italics.
 * Pipes are left to `markdownCellText`, which escapes every one once (code
 * spans included).
 */
function escapeMarkdownText(text: string): string {
  return text.replace(/[\\`*_[\]~<]/g, "\\$&");
}

function collectText(node: Node, markdown: boolean): string {
  if (node.nodeType === 3) return markdown ? escapeMarkdownText((node as Text).data) : (node as Text).data;
  if (node.nodeType !== 1) return "";
  const element = node as Element;
  if (isSkipped(element)) return "";
  const tag = element.tagName;
  if (tag === "BR") return " ";
  if (tag === "IMG") {
    const alt = element.getAttribute("alt") ?? "";
    return markdown ? escapeMarkdownText(alt) : alt;
  }
  const inner = Array.from(element.childNodes).map((child) => collectText(child, markdown)).join("");
  if (CELL_BLOCK_TAGS.has(tag)) return ` ${inner} `;
  if (!markdown) return inner;
  const text = inner.replace(/\s+/g, " ").trim();
  if (!text) return inner;
  switch (tag) {
    case "CODE":
      // A code span's contents are literal: its own backtick fence keeps them so.
      return inlineCode(element.textContent?.replace(/\s+/g, " ").trim() ?? text);
    case "STRONG":
    case "B":
      return `**${text}**`;
    case "EM":
    case "I":
      return `*${text}*`;
    case "DEL":
    case "S":
      return `~~${text}~~`;
    case "A": {
      const href = markdownHref(element.getAttribute("href"));
      const label = element.textContent?.replace(/\s+/g, " ").trim() ?? "";
      if (!href) return text;
      // A bare URL stays a bare URL (an autolink): escapes would break it.
      return href === label ? href : `[${text}](${href})`;
    }
    default:
      return inner;
  }
}

function markdownCellText(cell: Element): string {
  return collectText(cell, true)
    .replace(/\s+/g, " ")
    .trim()
    // A pipe would end the cell; in GFM a backslash keeps it, even inside code.
    .replace(/\|/g, "\\|");
}

// CJK, Hangul, full-width forms, emoji, flags and keycaps take two columns in
// the monospace fonts chat apps use. A pictograph that defaults to text
// (©, ®, ↔) takes one unless a variation selector asks for the emoji form.
const WIDE_GRAPHEME =
  /\p{Emoji_Presentation}|\p{Extended_Pictographic}️|\p{Regional_Indicator}|⃣|[ᄀ-ᅟ⺀-〾ぁ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]|[\u{20000}-\u{3fffd}]/u;
let graphemes: Intl.Segmenter | undefined;

/** Columns a string takes in a monospace font: wide graphemes count two. */
export function monospaceWidth(text: string): number {
  graphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let width = 0;
  for (const { segment } of graphemes.segment(text)) width += WIDE_GRAPHEME.test(segment) ? 2 : 1;
  return width;
}

function padToWidth(text: string, width: number, align: TableColumnAlign): string {
  const gap = Math.max(0, width - monospaceWidth(text));
  if (align === "right") return " ".repeat(gap) + text;
  if (align === "center") {
    const left = Math.floor(gap / 2);
    return " ".repeat(left) + text + " ".repeat(gap - left);
  }
  return text + " ".repeat(gap);
}

/** A backtick fence longer than any backtick run inside `text`, so the text cannot close it. */
function codeFenceFor(text: string): string {
  return "`".repeat(Math.max(3, longestBacktickRun(text) + 1));
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function cellTexts(grid: GridSlot[][], read: (cell: Element) => string): { texts: string[][]; columns: number } {
  const columns = Math.max(0, ...grid.map((row) => row.length));
  const cache = new Map<Element, string>();
  const texts = grid.map((row) => Array.from({ length: columns }, (_, column) => {
    const slot = row[column];
    if (!slot?.origin) return "";
    let text = cache.get(slot.cell);
    if (text === undefined) {
      text = read(slot.cell);
      cache.set(slot.cell, text);
    }
    return text;
  }));
  return { texts, columns };
}

/**
 * A GFM table: the first rendered row is the header, each column keeps its
 * alignment (`:---`, `:---:`, `---:`), and cells are padded so the source
 * reads as a table too. Inline code, bold, italics, strikethrough and web
 * links stay Markdown; line breaks inside a cell fold to spaces.
 */
export function serializeTableToMarkdown(table: Element): string {
  const grid = tableGrid(table);
  if (grid.length === 0) return "";
  const { texts, columns } = cellTexts(grid, markdownCellText);
  if (columns === 0) return "";
  const aligns = columnAligns(grid, columns);
  const widths = Array.from({ length: columns }, (_, column) =>
    Math.max(3, ...texts.map((row) => monospaceWidth(row[column] ?? ""))));
  const line = (cells: string[]) =>
    `| ${widths.map((width, column) => padToWidth(cells[column] ?? "", width, aligns[column] ?? "")).join(" | ")} |`;
  const rule = widths.map((width, column) => {
    const align = aligns[column];
    if (align === "center") return `:${"-".repeat(width - 2)}:`;
    if (align === "right") return `${"-".repeat(width - 1)}:`;
    if (align === "left") return `:${"-".repeat(width - 1)}`;
    return "-".repeat(width);
  });
  const [header = [], ...body] = texts;
  return [line(header), `| ${rule.join(" | ")} |`, ...body.map(line)].join("\n");
}

/**
 * Space-aligned columns for chat apps that draw no tables. The plain text is
 * a code fence (grown past any backtick run in the cells), which WhatsApp and
 * Slack show monospaced; the HTML flavor is the same text in a `<pre>`, which
 * Slack and Teams paste as a code block.
 */
export function serializeTableForChat(table: Element): TableChatClipboard {
  const grid = tableGrid(table);
  if (grid.length === 0) return { text: "", html: "" };
  const { texts, columns } = cellTexts(grid, plainCellText);
  if (columns === 0) return { text: "", html: "" };
  const aligns = columnAligns(grid, columns);
  const widths = Array.from({ length: columns }, (_, column) =>
    Math.max(1, ...texts.map((row) => monospaceWidth(row[column] ?? ""))));
  const line = (cells: string[]) =>
    widths.map((width, column) => padToWidth(cells[column] ?? "", width, aligns[column] ?? "")).join("  ").trimEnd();
  const [header = [], ...body] = texts;
  const aligned = [line(header), widths.map((width) => "-".repeat(width)).join("  "), ...body.map(line)].join("\n");
  const fence = codeFenceFor(aligned);
  return {
    text: `${fence}\n${aligned}\n${fence}`,
    html: `<meta charset="utf-8"><pre>${escapeHtml(aligned)}</pre>`,
  };
}
