/**
 * What a line rebuilt from an agent CLI's screen is: the CLI's own chrome, or
 * something the agent said or did.
 *
 * A TUI repaints its spinner, footer and input box far more often than the
 * agent writes, and it draws them with separate cursor moves, so a line read
 * back from the screen is often a fragment: a bare spinner verb ("Marinating…"),
 * a verb with a hole in it ("Mari ing…"), a lone glyph, the prompt mark, a
 * footer of key hints. `isTerminalChromeLine` names the chrome DAEX knows by
 * shape; `isAgentCliContentLine` is the stricter test a Work row's subtitle
 * needs: the line must read as words, not as screen furniture.
 *
 * Shared so the brain (which picks the line) and the Work row (which may hold
 * a line an older brain picked) apply the same rule.
 */

export function isTerminalChromeLine(raw: string): boolean {
  const line = raw.trim();
  if (!line) return true;
  if (/^[╭╮╯╰─│┌┐└┘├┤┬┴┼▌▐▛▜▘▝▄▀█▒░\s]+$/u.test(line)) return true;
  if (/\bClaude Codev?\d/i.test(line) || /^Claude Code\b/i.test(line)) return true;
  if (/\b(?:for shortcuts|for agents|bypass permissions|auto mode on)\b/i.test(line)) return true;
  // Claude Code 2.x TUI chrome: the spinner line (a glyph, a verb, an
  // ellipsis: "✢ Gesticulating…"), the turn-time line ("✻ Sautéed for 12s"),
  // the footer's mode, goal and effort hints, and its tips.
  if (/^[✢✳✶✻✽✺*·]\s*\S+…/u.test(line)) return true;
  if (/^[✢✳✶✻✽✺*·]\s*\S+ for (?:\d+[hm] )*\d+s\b/u.test(line)) return true;
  if (/\besc to interrupt\b|\(shift\+tab\b|\/goal active\b|·\s*\/effort\b|\b(?:accept edits|plan mode) on\b/i.test(line)) return true;
  if (/^(?:⎿\s*)?Tip:/u.test(line)) return true;
  if (/^Resume this session with:/i.test(line)) return true;
  if (/^(?:claude\s+--resume|codex\s+resume|cursor-agent\s+--resume|droid\s+--resume|opencode\s+--(?:continue|session)|pi\s+--(?:continue|session))\b/i.test(line)) return true;
  if (/^\[?esc\]?\s+close\b/i.test(line)) return true;
  // Muse Code 1.4.7 TUI chrome: the composer rule, the busy spinner line, the
  // exit hint, and the startup banner.
  if (/^To continue this session, run muse resume\b/i.test(line) || /^muse\s+resume\b/i.test(line)) return true;
  if (/^─+\s*Voice input\b/u.test(line) || /^[◆◈◇]?\s*(?:Working|Thinking) \(\d+s · esc to interrupt\)/u.test(line)) return true;
  if (/^Muse Code \d+\.\d+/i.test(line)) return true;
  return false;
}

/** Box drawing, block and rule characters a TUI frames its panes and input box with. */
const FRAME_EDGES = /^[\s╭╮╯╰─━│┃┌┐└┘├┤┬┴┼┏┓┗┛║═╔╗╚╝▌▐▛▜▘▝▄▀█▒░]+|[\s╭╮╯╰─━│┃┌┐└┘├┤┬┴┼┏┓┗┛║═╔╗╚╝▌▐▛▜▘▝▄▀█▒░]+$/gu;

/** Everything before the first letter, digit or opening quote: bullets, spinner glyphs, prompt marks. */
const LEADING_DECORATION = /^[^\p{L}\p{N}"'`([{]*/u;

/**
 * The input box's empty-state hints, which the composer draws as if typed:
 * Claude's `Try "…"`, Qwen's (and Gemini's) "Type your message or
 * @path/to/file", Cursor's "Plan, search, build anything" and "Add a
 * follow-up". A box drawn with its prompt mark is dropped before this.
 */
const INPUT_PLACEHOLDER = /^(?:Try "|Type your message\b|Plan, search, build anything\b|Add a follow-up\b|Ask anything\b)/i;

/** A key as a footer or dialog names it. Word keys count only where a hint starts. */
const MODIFIER_KEY = String.raw`(?:ctrl|control|shift|alt|option|opt|cmd|command|meta|super)\s?\+\s?[\w⏎↵]+`;
const GLYPH_KEY = String.raw`(?:[⏎↵⇥⇧⌃⌥⌘]\S*|[↑↓←→]{1,4})`;
const WORD_KEY = String.raw`(?:enter|esc|escape|tab)`;

/**
 * "<key> to <verb>" or "<key> for <thing>": "Enter to confirm · Esc to cancel",
 * "(esc to cancel, 3s)", "ctrl+o to expand", "shift+tab to cycle". A word key
 * must start the hint (the line, a bracket, or a `·`/`•`/`|`/`,` segment), so
 * "a new tab to show it" in a reply is not a hint.
 */
const KEY_HINT = new RegExp(
  String.raw`(?:(?:^|[(\[·•|,]\s*)(?:${WORD_KEY}|${MODIFIER_KEY}|${GLYPH_KEY})|(?:^|\s)(?:${MODIFIER_KEY}|${GLYPH_KEY}))\s+(?:to|for)\s+\p{L}`,
  "iu",
);
const MODIFIER_OR_GLYPH_KEY_GLOBAL = new RegExp(String.raw`(?:^|[\s(\[·•|,])(?:${MODIFIER_KEY}|${GLYPH_KEY})(?=[\s)\],·•|]|$)`, "giu");
const WORD_KEY_GLOBAL = new RegExp(String.raw`\b${WORD_KEY}\b`, "giu");
/** One footer segment: a symbol and a word ("/ commands", "? help", "@ files", "! shell"). */
const SYMBOL_KEY_SEGMENT = /^[^\p{L}\p{N}\s]{1,2}\s+\p{L}[\p{L}-]*(?:\s\p{L}[\p{L}-]*)?$/u;

function countMatches(pattern: RegExp, text: string): number {
  pattern.lastIndex = 0;
  let count = 0;
  while (pattern.exec(text)) count += 1;
  pattern.lastIndex = 0;
  return count;
}

/**
 * A footer or dialog line made of key hints: Codex's "⏎ send ⇧⏎ newline",
 * OpenCode's "enter send ctrl+p commands", Copilot's "Ctrl+c Exit · Ctrl+r
 * Expand recent" and "/ commands · ? help", Pi's "↑↓ navigate enter select",
 * Claude's dialog footers.
 */
function isKeyHintLine(body: string): boolean {
  if (KEY_HINT.test(body)) return true;
  const modifierOrGlyphKeys = countMatches(MODIFIER_OR_GLYPH_KEY_GLOBAL, body);
  const wordKeys = countMatches(WORD_KEY_GLOBAL, body);
  if (modifierOrGlyphKeys >= 1 && modifierOrGlyphKeys + wordKeys >= 2) return true;
  if (wordKeys >= 2 && body.split(/\s+/).length <= 8) return true;
  const segments = body.split(/\s+[·•|]\s+/);
  return segments.length >= 2 && segments.filter((segment) => SYMBOL_KEY_SEGMENT.test(segment.trim())).length >= 2;
}

/**
 * Status and footer readouts: context left (Claude's "Context left until
 * auto-compact: 9%", Codex's "100% context left", Kimi's "context: 0%"), token
 * counters ("↑ 1.2k ↓ 300"), Copilot's MCP loading footer.
 */
const STATUS_READOUT = /\bcontext left\b|\bauto-compact\b|\bcontext:\s*\d+%|[↑↓]\s?[\d.,]+[kKmM]?\b.*[↑↓]\s?[\d.,]+[kKmM]?\b|\bstill waiting on mcp\b/iu;

/** A trailing "(12s · ↓ 300 tokens)" or its unclosed start, which a spinner line carries. */
const TRAILING_PARENTHETICAL = /\s*\([^)]*\)?\s*$/u;

/**
 * Whether a line from an agent CLI's screen is real content a person would
 * want as the row's subtitle: enough words, and none of the CLI's chrome. Not
 * real content:
 * - chrome `isTerminalChromeLine` knows, also under a frame or a bullet;
 * - the input box: a line whose leading marks hold a prompt mark (`❯`, `›`,
 *   `»`, `>`), and the composer's placeholder hints;
 * - key-hint footers and dialog footers ("Enter to confirm · Esc to cancel");
 * - status readouts (context left, token counters);
 * - fewer than two words of letters ("● Working", "|", "– –", "✢ ✶ * ✶ 4");
 * - a spinner verb: up to three words ending in an ellipsis, with or without
 *   its timer ("Marinating…", "Mari ing… (3s").
 */
export function isAgentCliContentLine(raw: string): boolean {
  const line = raw.trim();
  if (!line || isTerminalChromeLine(line)) return false;
  const framed = line.replace(FRAME_EDGES, "");
  if (!framed) return false;
  const lead = LEADING_DECORATION.exec(framed)?.[0] ?? "";
  if (/[❯›»]/u.test(lead) || lead.trimStart().startsWith(">")) return false;
  const body = framed.slice(lead.length).trim();
  if (!body || isTerminalChromeLine(body)) return false;
  // Key hints are read with their leading marks too: "/ commands" is one.
  if (INPUT_PLACEHOLDER.test(body) || isKeyHintLine(body) || isKeyHintLine(framed) || STATUS_READOUT.test(body)) return false;
  const words = body.split(/\s+/).filter((word) => (word.match(/\p{L}/gu)?.length ?? 0) >= 2);
  if (words.length < 2) return false;
  const letters = words.reduce((sum, word) => sum + (word.match(/\p{L}/gu)?.length ?? 0), 0);
  if (letters < 5) return false;
  const withoutTimer = body.replace(TRAILING_PARENTHETICAL, "").trim();
  if (/(?:…|\.\.\.)$/u.test(withoutTimer) && withoutTimer.split(/\s+/).length <= 3) return false;
  return true;
}
