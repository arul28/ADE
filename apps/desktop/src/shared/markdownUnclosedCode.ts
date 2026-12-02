const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/;

/**
 * Whether streamed Markdown stops inside an unclosed fenced code block or
 * inline code span. A break there (a paragraph inserted, or the reply split
 * into two bubbles around a tool row) leaves a stray backtick or fence that
 * inverts every code span after it, so the reply has to go on as one text.
 *
 * A scanner, not a parser: fences follow CommonMark (up to three spaces of
 * indent, a closer of the same character at least as long, no backtick in a
 * backtick fence's info string); an inline span closes on a backtick run of
 * its own length, ends at a blank line, and a backslash escapes the next
 * character outside a span.
 */
export function markdownEndsInsideCode(text: string): boolean {
  if (!text.includes("`") && !text.includes("~")) return false;
  let fenceChar: string | null = null;
  let fenceLength = 0;
  let inlineTicks = 0;

  const lines = text.split(/\r?\n/);
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]!;
    if (fenceChar !== null) {
      const close = FENCE_CLOSE_RE.exec(line);
      if (close && close[1]![0] === fenceChar && close[1]!.length >= fenceLength) {
        fenceChar = null;
        fenceLength = 0;
      }
      continue;
    }

    // Block structure comes first: a fence line ends the paragraph, so a
    // backtick left open in it was literal.
    const open = FENCE_OPEN_RE.exec(line);
    if (open) {
      const marker = open[1]!;
      if (marker[0] === "~" || !(open[2] ?? "").includes("`")) {
        fenceChar = marker[0]!;
        fenceLength = marker.length;
        inlineTicks = 0;
        continue;
      }
    }

    // A blank line ends an open span only once a newline completes it: the
    // empty tail after a chunk's last newline may still be followed by text.
    if (!line.trim().length) {
      if (lineIndex < lines.length - 1) inlineTicks = 0;
      continue;
    }

    for (let index = 0; index < line.length;) {
      const ch = line[index]!;
      if (inlineTicks === 0 && ch === "\\") {
        index += 2;
        continue;
      }
      if (ch !== "`") {
        index += 1;
        continue;
      }
      let end = index + 1;
      while (end < line.length && line[end] === "`") end += 1;
      const run = end - index;
      if (inlineTicks === 0) inlineTicks = run;
      else if (run === inlineTicks) inlineTicks = 0;
      index = end;
    }
  }

  return fenceChar !== null || inlineTicks > 0;
}
