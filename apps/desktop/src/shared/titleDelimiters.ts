/**
 * One cleanup for every title DAEX makes (a chat's or a CLI's, from the prompt
 * or from a model): quotes and brackets come in pairs.
 *
 *  1. A pair that wraps the whole title goes (`"Fix the parser"`, `(WIP)`).
 *  2. A quote or bracket left without its partner (the title was cut, or one
 *     edge was trimmed off a quoted word) is closed when it opens a word that
 *     runs to the end (`Reply with only "ok` gets its `"`), and dropped
 *     otherwise. A stray closer is dropped.
 *
 * A straight `'` counts as a quote only at a word's edge, so an apostrophe
 * (`don't`) or a plural possessive (`users' settings`) stays as it is.
 */

const BRACKET_CLOSER: Readonly<Record<string, string>> = {
  "(": ")",
  "[": "]",
  "{": "}",
  "“": "”",
  "«": "»",
};
// Curly single quotes are left out: `’` is far more often an apostrophe.
const BRACKET_OPENER: ReadonlyMap<string, string> = new Map(
  Object.entries(BRACKET_CLOSER).map(([open, close]) => [close, open]),
);
/** Quotes whose opener and closer are the same character. */
const SYMMETRIC_QUOTES = ["\"", "`"] as const;

const isSpaceAt = (text: string, index: number): boolean => index < 0 || index >= text.length || /\s/u.test(text[index]!);
const isWordAt = (text: string, index: number): boolean =>
  index >= 0 && index < text.length && /[\p{L}\p{N}]/u.test(text[index]!);

/** A straight `'` that opens a quote: at the start or after a space or bracket, with text after it. */
const opensSingleQuote = (text: string, index: number): boolean =>
  (index === 0 || /[\s([{]/u.test(text[index - 1]!)) && !isSpaceAt(text, index + 1);

/** A straight `'` that closes a quote: after text, at the end or before a space or punctuation. */
const closesSingleQuote = (text: string, index: number): boolean =>
  !isSpaceAt(text, index - 1) && !isWordAt(text, index + 1);

/** The index of the bracket that closes the one at `openIndex`, or -1. */
function matchingCloseIndex(text: string, openIndex: number): number {
  const open = text[openIndex]!;
  const close = BRACKET_CLOSER[open];
  if (!close) return -1;
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    if (text[i] === open && open !== close) depth += 1;
    else if (text[i] === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function countOf(text: string, char: string): number {
  let count = 0;
  for (const ch of text) if (ch === char) count += 1;
  return count;
}

function wrapsWholeTitle(text: string): boolean {
  if (text.length < 2) return false;
  const first = text[0]!;
  const last = text[text.length - 1]!;
  if ((SYMMETRIC_QUOTES as readonly string[]).includes(first)) return last === first && countOf(text, first) === 2;
  if (first === "'") {
    if (last !== "'") return false;
    for (let i = 1; i < text.length - 1; i += 1) {
      if (text[i] === "'" && (opensSingleQuote(text, i) || closesSingleQuote(text, i))) return false;
    }
    return true;
  }
  return BRACKET_CLOSER[first] === last && matchingCloseIndex(text, 0) === text.length - 1;
}

export function balanceTitleDelimiters(raw: string): string {
  let text = raw.trim();
  for (let guard = 0; guard < 4 && wrapsWholeTitle(text); guard += 1) {
    text = text.slice(1, -1).trim();
  }
  if (!text) return "";

  const drop = new Set<number>();
  // Unpaired openers, in the order they opened; each is closed or dropped below.
  const unpairedOpeners: number[] = [];

  for (const quote of SYMMETRIC_QUOTES) {
    const at: number[] = [];
    for (let i = 0; i < text.length; i += 1) if (text[i] === quote) at.push(i);
    if (at.length % 2 === 1) unpairedOpeners.push(at[at.length - 1]!);
  }

  const singleStack: number[] = [];
  const bracketStack: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === "'") {
      const closes = closesSingleQuote(text, i);
      if (closes && singleStack.length) singleStack.pop();
      else if (opensSingleQuote(text, i)) singleStack.push(i);
      // A stray closer that ends the title, unless it ends a plural possessive.
      else if (closes && i === text.length - 1 && !/s/iu.test(text[i - 1] ?? "")) drop.add(i);
      // Anything else is an apostrophe or a possessive: left as it is.
    } else if (BRACKET_CLOSER[ch]) {
      bracketStack.push(i);
    } else if (BRACKET_OPENER.has(ch)) {
      const top = bracketStack[bracketStack.length - 1];
      if (top != null && text[top] === BRACKET_OPENER.get(ch)) bracketStack.pop();
      else drop.add(i);
    }
  }
  unpairedOpeners.push(...singleStack, ...bracketStack);

  // Closed at the end only when it opens a word that runs to the end and
  // nothing else needs closing after it; otherwise it goes.
  unpairedOpeners.sort((a, b) => a - b);
  const closers: string[] = [];
  for (const index of unpairedOpeners) {
    const opensWord = isSpaceAt(text, index - 1) && !isSpaceAt(text, index + 1) && index < text.length - 1;
    if (opensWord && unpairedOpeners.length === 1) {
      const ch = text[index]!;
      closers.push(BRACKET_CLOSER[ch] ?? ch);
    } else {
      drop.add(index);
    }
  }

  let out = "";
  for (let i = 0; i < text.length; i += 1) if (!drop.has(i)) out += text[i];
  out = out.replace(/\s+/gu, " ").trim();
  if (!out) return "";
  const closed = `${out}${closers.join("")}`;
  // `"Fix the parser` closed is a pair around the whole title, which goes too.
  return closers.length && wrapsWholeTitle(closed) ? closed.slice(1, -1).trim() : closed;
}

/** Trailing characters a title never ends on: anything but a letter, a digit, or a closing quote or bracket. */
const TITLE_TRAILING_JUNK = /[^\p{L}\p{N})\]}"'`”»’]+$/u;

/**
 * `balanceTitleDelimiters`, and no trailing punctuation: for a title a model
 * wrote. Closing quotes and brackets stay at the end; the old trim took them
 * with the punctuation and left `Reply with only "ok`.
 */
export function tidyGeneratedTitle(raw: string): string {
  const once = balanceTitleDelimiters(raw).replace(TITLE_TRAILING_JUNK, "").trim();
  return balanceTitleDelimiters(once).replace(TITLE_TRAILING_JUNK, "").trim();
}
