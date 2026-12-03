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
 *
 * Output of a call whose running `tool_call` the worker has not posted yet
 * waits through the timer and the size flush: the main process keeps a
 * chunk only for a call it knows is running, so a chunk posted first would
 * be lost. It goes out once that event is posted, or before any other event.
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
  /** Calls whose running `tool_call` was posted: their output may go out on its own. */
  const announced = new Set<string>();
  /** What waits for announced calls; the size flush counts only this. */
  let readyChars = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = (): void => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
  };

  const post = (chunks: Array<[string, string]>): void => {
    for (const [callId, text] of chunks) postChunk(callId, text);
  };

  const flush = (): void => {
    clearTimer();
    if (!pending.size) return;
    const chunks = [...pending];
    pending.clear();
    readyChars = 0;
    post(chunks);
  };

  /** The timer's and the size flush: announced calls only. */
  const flushReady = (): void => {
    clearTimer();
    readyChars = 0;
    const chunks = [...pending].filter(([callId]) => announced.has(callId));
    for (const [callId] of chunks) pending.delete(callId);
    post(chunks);
  };

  const flushBefore = (streamEvent: unknown): void => {
    const startingCallId = runningToolCallId(streamEvent);
    if (startingCallId === null) {
      flush();
      return;
    }
    // Everything else goes out before this event; the starting call's own
    // output was printed after it, so it waits for the next flush.
    const held = pending.get(startingCallId);
    pending.delete(startingCallId);
    flush();
    announced.add(startingCallId);
    if (held === undefined) return;
    pending.set(startingCallId, held);
    readyChars = held.length;
    timer = setTimeout(flushReady, CURSOR_SDK_SHELL_OUTPUT_FLUSH_MS);
  };

  const onDelta = (update: unknown): void => {
    if (!update || typeof update !== "object") return;
    const record = update as { type?: unknown; callId?: unknown; content?: unknown };
    if (record.type !== "shell-tool-call-delta") return;
    if (typeof record.callId !== "string" || !record.callId) return;
    if (typeof record.content !== "string" || !record.content) return;
    pending.set(record.callId, `${pending.get(record.callId) ?? ""}${record.content}`);
    // Not announced yet: held until its running event (`flushBefore`).
    if (!announced.has(record.callId)) return;
    readyChars += record.content.length;
    if (readyChars >= CURSOR_SDK_SHELL_OUTPUT_FLUSH_CHARS) {
      flushReady();
      return;
    }
    timer ??= setTimeout(flushReady, CURSOR_SDK_SHELL_OUTPUT_FLUSH_MS);
  };

  return { onDelta, flush, flushBefore };
}
