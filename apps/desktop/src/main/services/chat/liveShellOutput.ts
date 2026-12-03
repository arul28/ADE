/**
 * A running shell call's output, streamed into its command row while it runs,
 * for providers whose SDK sends the output in chunks (Copilot's
 * `tool.shell_output`, Cursor's `shell-tool-call-delta`).
 *
 * A command row appends each running event's output, except that an output
 * starting with the row's whole text replaces it (`mergeWorkLogOutput` in
 * `chatTranscriptRows.ts`, which also takes Codex's full resend). These helpers
 * keep the provider's events inside that rule, so a chunk never reads as a
 * replace and a finished call's output never lands after the chunks.
 */

import { isHighSurrogate, tailTextAtCodePoint } from "../../../shared/codePointText";

/** How much of a running shell call's joined output the mapper keeps. */
export const LIVE_SHELL_OUTPUT_MAX_CHARS = 64_000;

/**
 * A running shell call's joined chunks: `text` is the last
 * LIVE_SHELL_OUTPUT_MAX_CHARS of them, `length` the whole joined length (the
 * command row's length), and `overflowed` is set once `text` lost its start to
 * that cap.
 */
export type LiveShellOutput = { text: string; length: number; overflowed: boolean };

/** The joined output after one more chunk. */
export function appendLiveShellOutput(previous: LiveShellOutput | undefined, delta: string): LiveShellOutput {
  const joined = `${previous?.text ?? ""}${delta}`;
  return {
    text: tailTextAtCodePoint(joined, LIVE_SHELL_OUTPUT_MAX_CHARS),
    length: (previous?.length ?? 0) + delta.length,
    overflowed: previous?.overflowed === true || joined.length > LIVE_SHELL_OUTPUT_MAX_CHARS,
  };
}

/**
 * The outputs the running command events for one chunk carry, given the
 * joined output before it. A chunk can be read as a replace only when it is at
 * least as long as the row and starts with it (chunks `x\n`, `x\n`), so:
 *
 * - a chunk shorter than the row's text, or the first one, goes as it is;
 * - a chunk that starts with the whole known text goes as text plus chunk,
 *   which the row takes as a replace with the same result as an append;
 * - once the kept text was cut to LIVE_SHELL_OUTPUT_MAX_CHARS, the row is
 *   longer than that cap and its start is unknown, so a chunk at least as long
 *   as the row goes in pieces of at most the cap, each shorter than the row.
 */
export function liveShellOutputChunks(delta: string, live: LiveShellOutput | undefined): string[] {
  if (!delta) return [];
  const length = live?.length ?? 0;
  if (!live || delta.length < length) return [delta];
  if (!live.overflowed) return [delta.startsWith(live.text) ? `${live.text}${delta}` : delta];
  const pieces: string[] = [];
  for (let at = 0; at < delta.length; ) {
    let end = Math.min(delta.length, at + LIVE_SHELL_OUTPUT_MAX_CHARS);
    // Never end a piece between an emoji's two halves.
    if (end < delta.length && end - 1 > at && isHighSurrogate(delta.charCodeAt(end - 1))) end -= 1;
    pieces.push(delta.slice(at, end));
    at = end;
  }
  return pieces;
}

/**
 * The output a finished command event carries to a row that streamed chunks.
 * A provider's result is not always the joined chunks (Copilot 1.0.117 ends
 * the chunks `aedfdabb5\n` and the result `aedfdabb5`), and anything that does
 * not start with the row's text would be appended after it. (Cursor sends its
 * result as `outputMode: "whole"` instead.)
 */
export function completedLiveShellOutput(result: string, live: LiveShellOutput | undefined): string {
  // No live chunks: the row is empty and the result is all of it.
  if (!live?.text) return result;
  // Too long to know what the row starts with: it keeps what it streamed.
  if (live.overflowed) return "";
  // The result extends what streamed: it replaces it.
  if (result.startsWith(live.text)) return result;
  // Otherwise the row's own text, which replaces it with itself.
  return live.text;
}
