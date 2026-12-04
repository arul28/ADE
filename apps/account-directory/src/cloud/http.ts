import { readBoundedJson } from "../sinkUtils";
import { CLOUD_PRICING_HEADER, CLOUD_PRICING_VERSION } from "./contract";

/** The app says it knows Pricing v3 (`X-ADE-Pricing: 3`). An older app keeps today's words, until the minimum version blocks it. */
export const knowsPricingV3 = (request: Request): boolean => request.headers.get(CLOUD_PRICING_HEADER)?.trim() === CLOUD_PRICING_VERSION;

/** The JSON answers every ADE Cloud route gives. */

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const etagEncoder = new TextEncoder();

export async function jsonWithEtag(
  request: Request | undefined,
  body: unknown,
  status = 200,
  etagSource: unknown = body,
): Promise<Response> {
  const serialized = JSON.stringify(body);
  const hashInput = etagSource === body ? serialized : JSON.stringify(etagSource);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", etagEncoder.encode(hashInput)));
  let hex = "";
  for (let i = 0; i < 12; i += 1) hex += digest[i]!.toString(16).padStart(2, "0");
  const etag = `"${hex}"`;
  const ifNoneMatch = request?.headers.get("if-none-match")?.trim();
  if (status === 200 && ifNoneMatch && (ifNoneMatch === etag || ifNoneMatch === `W/${etag}`)) {
    return new Response(null, { status: 304, headers: { etag, "cache-control": "no-store" } });
  }
  return new Response(serialized, {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", etag },
  });
}

/** `extra` adds fields next to `code` and `message` (a disk refusal's `reason`); clients that don't read them still show `message`. */
export const fail = (code: string, message: string, status: number, extra?: Record<string, unknown>): Response =>
  json({ error: { ...extra, code, message } }, status);

export const UNREADABLE_REQUEST_MESSAGE = "That request could not be read.";

export const badRequest = (message: string): Response => fail("bad_request", message, 400);

/** An account over its minute for a bucket (`takeRequest`). */
export const tooManyRequests = (message = "Too many requests from this account in the last minute. Try again in a minute."): Response =>
  fail("rate_limited", message, 429);

/** A short value (an id, a name) on one line, or null when it is missing or too long. */
export function shortString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/[\u0000-\u001f]/g, " ").trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
}

/** Words for a person (a stage's detail or error, a launch's error): a long one is cut, never dropped. */
export function clippedText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/[\u0000-\u001f]/g, " ").trim();
  if (!trimmed) return null;
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

/** A saved row's id in a path or a body: a machine key, chat, session or lane id. */
export const ROW_ID = /^[A-Za-z0-9._:-]{1,160}$/;
/**
 * A saved-copy list's page position, newest first: `updatedAt:id/machineKey`.
 * The machine key breaks a tie, since one id can be saved under two machines
 * in the same millisecond; a cursor from before it (`updatedAt:id`) still
 * reads, without the tie-break. Ids and keys are `ROW_ID`s, which have no `/`.
 */
export function pageCursorSql(raw: string | null | undefined, idColumn: "chat_id" | "session_id"): { sql: string; binds: Array<string | number> } | null {
  const cursor = raw?.match(/^(\d+):([^/]+)(?:\/(.+))?$/) ?? null;
  if (!cursor) return null;
  const at = Number(cursor[1]);
  const id = cursor[2]!;
  const machine = cursor[3];
  return machine == null
    ? { sql: `(updated_at < ? or (updated_at = ? and ${idColumn} < ?))`, binds: [at, at, id] }
    : { sql: `(updated_at < ? or (updated_at = ? and (${idColumn} < ? or (${idColumn} = ? and machine_key < ?))))`, binds: [at, at, id, id, machine] };
}

export const pageCursorOf = (updatedAt: number, id: string, machineKey: string): string => `${updatedAt}:${id}/${machineKey}`;

/** A lowercase 8-4-4-4-12 UUID: a launch, a lane on a launch, a delete job. Callers lowercase first. */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Largest request body a `/cloud` route reads. */
const MAX_BODY_BYTES = 256_000;

/** A JSON object body; `{}` for an empty body, null when it is too big or isn't an object. */
export async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  return readBoundedJson(request, MAX_BODY_BYTES);
}
