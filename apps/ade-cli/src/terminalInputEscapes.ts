/**
 * The escapes `daex terminal write --data` reads, so an agent can type a key
 * a shell argument cannot hold: `\n`, `\r` (Enter in a TUI), `\t`, `\\` and
 * `\xNN` (one byte by its hex code, `\x03` for Ctrl+C). A backslash before
 * anything else, or a `\x` without two hex digits, stays as typed. Without
 * this, a parent agent's `--data "ok\r"` typed a literal `\r` into Devin's
 * input (live pass 19). `--raw` skips the decoding.
 */
const SIMPLE_ESCAPES: Readonly<Record<string, string>> = { n: "\n", r: "\r", t: "\t", "\\": "\\" };

export function decodeTerminalInputEscapes(text: string): string {
  return text.replace(/\\(x[0-9a-fA-F]{2}|[nrt\\])/gu, (_match, code: string) =>
    code.length === 3 ? String.fromCharCode(Number.parseInt(code.slice(1), 16)) : SIMPLE_ESCAPES[code]!);
}
