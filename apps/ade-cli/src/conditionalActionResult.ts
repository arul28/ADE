import { createHash } from "node:crypto";
import { CONDITIONAL_ACTION_RESULT_MIN_CHARS } from "../../desktop/src/shared/conditionalActionResult";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const frozenResultEtagCache = new WeakMap<object, { etag: string | null; chars: number }>();

/**
 * The host side of a conditional `run_ade_action` read (see
 * `shared/conditionalActionResult.ts`): an `etag` on a large successful result,
 * or the result left out when it matches the etag the caller already holds.
 *
 * Frozen immutable payloads (such as cached `AppControlScreencastFrame` objects)
 * memoize their ETag by identity so 100 ms–1 s remote frame polls avoid
 * re-stringifying and SHA-1 hashing 200–300 KB base64 buffers on every tick.
 */
export function conditionalActionResult(result: unknown, ifNoneMatch: unknown): unknown {
  if (!isRecord(result) || result.ok === false || !("result" in result)) return result;
  const inner = result.result ?? null;
  const frozenObj = inner && typeof inner === "object" && Object.isFrozen(inner) ? inner : null;
  let entry = frozenObj ? frozenResultEtagCache.get(frozenObj) : undefined;
  if (!entry) {
    const body = JSON.stringify(inner);
    const chars = body.length;
    const etag = chars < CONDITIONAL_ACTION_RESULT_MIN_CHARS
      ? null
      : createHash("sha1").update(body).digest("base64url");
    entry = { etag, chars };
    if (frozenObj) frozenResultEtagCache.set(frozenObj, entry);
  }
  if (entry.etag === null) return result;
  if (ifNoneMatch === entry.etag) {
    const { result: _unchanged, ...rest } = result;
    return { ...rest, notModified: true, etag: entry.etag };
  }
  // The size lets the caller budget the copies it keeps without measuring them.
  return { ...result, etag: entry.etag, etagChars: entry.chars };
}
