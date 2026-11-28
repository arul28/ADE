/**
 * When the text DAEX pasted into an interactive Codex TUI has landed in its
 * composer, read off the screen.
 *
 * On Windows, ConPTY hands Codex a paste as one key event per character, and
 * Codex folds a fast run of keys into one paste. A 3 KB paste takes it about
 * 1.5 s to read once it is idle and 3 to 4 s while it is still starting
 * (measured on 0.169.0 and 0.172.0). An Enter sent during that run is read as
 * part of the paste, not as a submit, so a fixed wait after the paste loses
 * the first prompt: it sits in the composer and no turn starts. On macOS and
 * Linux the paste arrives as one bracketed paste and lands at once, so the
 * same check passes right away there.
 */

/** Codex shows a paste longer than this as a `[Pasted Content N chars]` chip. */
export const CODEX_LARGE_PASTE_CHARS = 1_000;

/**
 * The chip, matched with all whitespace removed. A narrow composer wraps it
 * itself: 0.172.0 at 20 columns draws `› [Pasted Content` and then
 * `  1246 chars]` on the next row, indented. Terminal soft-wrap flags do not
 * mark that break (Codex places its rows with cursor moves, and the flags it
 * leaves are on unrelated rows), so joining wrapped rows would not catch it.
 */
const CODEX_PASTE_CHIP = /\[PastedContent\d+chars\]/;
/** Letters and digits from the end of the text that must show in the composer. */
const CODEX_PASTE_TAIL_CHARS = 16;
/** Fewer letters and digits than this cannot tell this text from other text. */
const CODEX_PASTE_MIN_TAIL_CHARS = 8;

const lettersAndDigits = (text: string): string =>
  text.normalize("NFC").replace(/[^\p{L}\p{N}]/gu, "");

/**
 * Whether Codex's composer shows `inputText`: its paste chip, or the end of
 * the text (compared on letters and digits only, so line wrapping, the
 * composer's indent and Codex's line-break handling do not matter).
 * `unknown` when no composer is on screen or the text has too few letters
 * and digits to recognize.
 */
export function codexComposerPasteState(
  screenText: string,
  inputText: string,
): "shown" | "absent" | "unknown" {
  // The composer is the last `›` prompt; the transcript's earlier messages
  // carry the same glyph, so only the text after the last one counts.
  const promptAt = screenText.lastIndexOf("›");
  if (promptAt < 0) return "unknown";
  const composer = screenText.slice(promptAt + 1);
  if (CODEX_PASTE_CHIP.test(composer.replace(/\s+/g, ""))) return "shown";
  const inputLetters = lettersAndDigits(inputText);
  if (inputLetters.length < CODEX_PASTE_MIN_TAIL_CHARS) return "unknown";
  return lettersAndDigits(composer).includes(inputLetters.slice(-CODEX_PASTE_TAIL_CHARS))
    ? "shown"
    : "absent";
}
