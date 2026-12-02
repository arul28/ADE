/**
 * The Cursor worker's buffer for a local run's live shell output.
 *
 * `@cursor/sdk` sends a running shell call's stdout and stderr as
 * `shell-tool-call-delta` updates through `SendOptions.onDelta`, one per chunk
 * the command printed: a build or a log tail sends thousands a second. Each
 * posted chunk is an IPC message to the main process, a chat event and a
 * renderer commit, so the buffer joins a call's chunks and posts them:
 *
 * - at most every CURSOR_SDK_SHELL_OUTPUT_FLUSH_MS (the main process's Codex
 *   command-output clock), with a timer armed only while output waits;
 * - sooner once CURSOR_SDK_SHELL_OUTPUT_FLUSH_CHARS wait (Codex's early flush);
 * - and whenever the worker is about to post the run's next stream event or
 *   its result (`flushBefore`, `flush`), so a chunk never lands after its
 *   call's finished `tool_call`. The SDK hands a delta to `onDelta` before it
 *   queues the stream message that follows it, so that order holds. A call's
 *   own running `tool_call` is the exception: its chunks were printed after
 *   it, so they wait for the next flush and land after it.
 */

/** Same clock as the main process's Codex command-output buffer. */
export const CURSOR_SDK_SHELL_OUTPUT_FLUSH_MS = 100;

/** A fast burst goes out early at this size, as Codex's buffered output does. */
export const CURSOR_SDK_SHELL_OUTPUT_FLUSH_CHARS = 64 * 1024;

export type CursorSdkShellOutputBuffer = {
  /** One `onDelta` update; anything but a shell output chunk is ignored. */
  onDelta(update: unknown): void;
  /** Posts what waits now. Cheap with nothing waiting. */
  flush(): void;
  /** Posts what waits before the worker posts this stream event. */
  flushBefore(streamEvent: unknown): void;
};

/** The call a running `tool_call` stream message starts, or null. */
function runningToolCallId(streamEvent: unknown): string | null {
  if (!streamEvent || typeof streamEvent !== "object") return null;
  const record = streamEvent as { type?: unknown; status?: unknown; call_id?: unknown };
  if (record.type !== "tool_call" || record.status !== "running") return null;
  return typeof record.call_id === "string" ? record.call_id : null;
}

export function createCursorSdkShellOutputBuffer(
  postChunk: (callId: string, text: string) => void,
): CursorSdkShellOutputBuffer {
  const pending = new Map<string, string>();
  let pendingChars = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!pending.size) return;
    const chunks = [...pending];
    pending.clear();
    pendingChars = 0;
    for (const [callId, text] of chunks) postChunk(callId, text);
  };

  const flushBefore = (streamEvent: unknown): void => {
    if (!pending.size) return;
    const startingCallId = runningToolCallId(streamEvent);
    const held = startingCallId ? pending.get(startingCallId) : undefined;
    if (startingCallId === null || held === undefined) {
      flush();
      return;
    }
    // Only the starting call's output waits: the armed timer still covers it.
    if (pending.size === 1) return;
    pending.delete(startingCallId);
    const chunks = [...pending];
    pending.clear();
    pending.set(startingCallId, held);
    pendingChars = held.length;
    for (const [callId, text] of chunks) postChunk(callId, text);
  };

  const onDelta = (update: unknown): void => {
    if (!update || typeof update !== "object") return;
    const record = update as { type?: unknown; callId?: unknown; content?: unknown };
    if (record.type !== "shell-tool-call-delta") return;
    if (typeof record.callId !== "string" || !record.callId) return;
    if (typeof record.content !== "string" || !record.content) return;
    pending.set(record.callId, `${pending.get(record.callId) ?? ""}${record.content}`);
    pendingChars += record.content.length;
    if (pendingChars >= CURSOR_SDK_SHELL_OUTPUT_FLUSH_CHARS) {
      flush();
      return;
    }
    timer ??= setTimeout(flush, CURSOR_SDK_SHELL_OUTPUT_FLUSH_MS);
  };

  return { onDelta, flush, flushBefore };
}
