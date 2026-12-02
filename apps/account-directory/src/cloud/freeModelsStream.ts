/**
 * DAEX Free Models' answers as they pass through (`freeModels.ts`, and the
 * paid fallback's in `freeModelsFallback.ts`): streams passed on untouched
 * while their usage (and, for the fallback, the text the model wrote) is
 * read, a plain answer's relay, and an upstream's refusal read once.
 */

/** A streamed line longer than this is never the usage line: it isn't kept to be read. */
const MAX_WATCHED_LINE_CHARS = 64_000;

/** A refusal's body is read to this many bytes at most (4,000 characters of any text). */
const MAX_REFUSAL_BYTES = 16_000;

type Usage = Record<string, unknown>;
type FoundUsage = { usage: Usage; model: unknown };

/** A whole, positive token count, or 0. */
export const tokenCount = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

/**
 * Splits a stream's bytes into lines for `read`, keeping no line longer than
 * `MAX_WATCHED_LINE_CHARS`: such a line is never read, and its bytes go to
 * `skipped`.
 */
function streamLines(read: (line: string) => void, skipped: (bytes: number) => void) {
  const NEWLINE = 10;
  const decoder = new TextDecoder();
  let pending = "";
  /** The bytes of `pending` as they came, with a character a chunk cut in two. */
  let pendingBytes = 0;
  let skipping = false;
  return {
    push(chunk: Uint8Array) {
      let rest = chunk;
      if (skipping) {
        // The rest of the long line, in bytes as they come: each counted once, up to the line's end.
        const end = chunk.indexOf(NEWLINE);
        if (end < 0) {
          skipped(chunk.byteLength);
          return;
        }
        skipped(end + 1);
        rest = chunk.subarray(end + 1);
        skipping = false;
      }
      const lines = (pending + decoder.decode(rest, { stream: true })).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) read(line);
      const lastEnd = rest.lastIndexOf(NEWLINE);
      pendingBytes = lastEnd < 0 ? pendingBytes + rest.byteLength : rest.byteLength - lastEnd - 1;
      if (pending.length > MAX_WATCHED_LINE_CHARS) {
        skipped(pendingBytes);
        // A character this chunk cut in two is part of the long line: it is counted, and never decoded.
        decoder.decode();
        pending = "";
        pendingBytes = 0;
        skipping = true;
      }
    },
    end() {
      if (!skipping) read(pending + decoder.decode());
      pending = "";
      pendingBytes = 0;
      skipping = true;
    },
  };
}

const parseDataLine = (line: string): Record<string, unknown> | null => {
  try {
    const parsed = JSON.parse(line.slice(5).trim()) as unknown;
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
  } catch {
    // Not a JSON line: nothing to read.
    return null;
  }
};

const usageOf = (chunk: Record<string, unknown> | null): FoundUsage | null =>
  chunk?.usage && typeof chunk.usage === "object" ? { usage: chunk.usage as Usage, model: chunk.model } : null;

/** Reads a stream's lines for the last one that carries a `usage` object (Gravity's, with `include_usage`). */
function usageReader() {
  let found: FoundUsage | null = null;
  const lines = streamLines((line) => {
    if (!line.startsWith("data:") || !/"usage"\s*:\s*\{/.test(line)) return;
    found = usageOf(parseDataLine(line)) ?? found;
  }, () => undefined);
  return {
    push: lines.push,
    end(): FoundUsage | null {
      lines.end();
      return found;
    },
  };
}

/**
 * Reads the paid fallback's stream for its last usage and the UTF-8 bytes of
 * the text the model wrote (content, reasoning, tool calls), never fewer than
 * its tokens. A line too long to read counts as text in full.
 */
function fallbackAnswerReader() {
  const encoder = new TextEncoder();
  let found: FoundUsage | null = null;
  let textBytes = 0;
  const lines = streamLines((line) => {
    if (!line.startsWith("data:")) return;
    const hasUsage = /"usage"\s*:\s*\{/.test(line);
    if (!hasUsage && !line.includes('"delta"')) return;
    const chunk = parseDataLine(line);
    if (hasUsage) found = usageOf(chunk) ?? found;
    if (Array.isArray(chunk?.choices)) for (const choice of chunk.choices) textBytes += deltaText(choice, encoder);
  }, (bytes) => {
    textBytes += bytes;
  });
  return {
    push: lines.push,
    end(): { usage: Usage | null; textBytes: number } {
      lines.end();
      return { usage: found?.usage ?? null, textBytes };
    },
  };
}

/** The UTF-8 bytes of the text one streamed choice adds: content, reasoning and tool calls. */
function deltaText(choice: unknown, encoder: TextEncoder): number {
  const delta = choice && typeof choice === "object" ? (choice as Record<string, unknown>).delta : null;
  if (!delta || typeof delta !== "object") return 0;
  const d = delta as Record<string, unknown>;
  const parts: unknown[] = [d.content, d.reasoning ?? d.reasoning_content, d.refusal];
  if (d.reasoning == null && d.reasoning_content == null && Array.isArray(d.reasoning_details)) {
    for (const detail of d.reasoning_details) if (detail && typeof detail === "object") parts.push((detail as Record<string, unknown>).text, (detail as Record<string, unknown>).summary);
  }
  if (Array.isArray(d.tool_calls)) {
    for (const call of d.tool_calls) {
      const fn = call && typeof call === "object" ? (call as Record<string, unknown>).function : null;
      if (fn && typeof fn === "object") parts.push((fn as Record<string, unknown>).name, (fn as Record<string, unknown>).arguments);
    }
  }
  let total = 0;
  for (const part of parts) if (typeof part === "string") total += encoder.encode(part).byteLength;
  return total;
}

/**
 * Passes Gravity's stream through untouched, reading only its lines that
 * carry a `usage` object (the last chunk, with `include_usage`). `done` gets
 * the last one when the stream ends.
 */
export function usageWatcher(done: (usage: Usage, model: unknown) => Promise<unknown>): TransformStream<Uint8Array, Uint8Array> {
  const lines = usageReader();
  return new TransformStream({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      lines.push(chunk);
    },
    async flush() {
      const last = lines.end();
      if (last) await done(last.usage, last.model);
    },
  });
}

/**
 * The paid fallback's stream (OpenRouter's), passed through untouched: `ended` runs once
 * however the stream ends (done, broken, or stopped by the person), with the
 * last usage seen (or null) and the text bytes the model wrote, so the call's
 * reservation is always settled.
 */
export function fallbackStream(source: ReadableStream<Uint8Array>, ended: (usage: Usage | null, textBytes: number) => Promise<unknown>): ReadableStream<Uint8Array> {
  const lines = fallbackAnswerReader();
  const reader = source.getReader();
  let over = false;
  const finish = async () => {
    if (over) return;
    over = true;
    const read = lines.end();
    await ended(read.usage, read.textBytes);
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let next: ReadableStreamReadResult<Uint8Array>;
      try {
        next = await reader.read();
      } catch (error) {
        await finish();
        controller.error(error);
        return;
      }
      if (next.done) {
        await finish();
        controller.close();
        return;
      }
      lines.push(next.value);
      controller.enqueue(next.value);
    },
    async cancel(reason) {
      await finish();
      await reader.cancel(reason).catch(() => undefined);
    },
  });
}

/** The headers an upstream's answer is passed on with, and whether it streams. */
export function relayHeaders(answer: Response): { headers: Record<string, string>; streams: boolean } {
  const headers = { "content-type": answer.headers.get("content-type") ?? "application/json", "cache-control": "no-store" };
  return { headers, streams: answer.body != null && /text\/event-stream/i.test(headers["content-type"]) };
}

/** A plain (non-stream) answer passed on as it came, with the usage and model it reports (null when none, or not JSON). */
export function relayPlain(text: string, status: number, headers: Record<string, string>): { response: Response; usage: Usage | null; model: unknown } {
  let found: FoundUsage | null = null;
  try {
    found = usageOf(JSON.parse(text) as Record<string, unknown>);
  } catch {
    // Not JSON: passed on as it came.
  }
  return { response: new Response(text, { status, headers }), usage: found?.usage ?? null, model: found?.model };
}

/** An upstream's refusal, read once: its status, and its OpenAI-shaped error's code and message when it sent one. */
export type UpstreamRefusal = { status: number; code: string; message: string };

/** The start of a refusal's body, enough for its error: the rest is never read. An unreadable body is empty. */
async function refusalText(upstream: Response): Promise<string> {
  const reader = upstream.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (let bytes = 0; bytes < MAX_REFUSAL_BYTES;) {
      const { done, value } = await reader.read();
      if (done) break;
      // One chunk can be larger than what is left: only that much is decoded.
      text += decoder.decode(value.subarray(0, MAX_REFUSAL_BYTES - bytes), { stream: true });
      bytes += value.byteLength;
    }
  } catch {
    // The status decides.
    return "";
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return text.slice(0, 4_000);
}

export async function readRefusal(upstream: Response): Promise<UpstreamRefusal> {
  const text = await refusalText(upstream);
  let error: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(text) as { error?: unknown };
    if (parsed.error && typeof parsed.error === "object") error = parsed.error as Record<string, unknown>;
  } catch {
    // Not JSON: the status decides.
  }
  return {
    status: upstream.status,
    code: typeof error.code === "string" ? error.code.slice(0, 64) : "",
    message: typeof error.message === "string" ? error.message : "",
  };
}
