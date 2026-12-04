import { readBoundedBytes } from "../sinkUtils";
import { CLOUD_PATHS, type CloudPrProofUploadResponse } from "./contract";
import { fail, json } from "./http";
import { logCloud, type CloudEnv } from "./store";

/**
 * Hosted PR proof fallback (ADE-343).
 *
 * GitHub's attachment upload endpoint (`gh pr comment/edit --attach`) refuses
 * GitHub App tokens (`ghu_` / `ghs_`). On a DAEX Cloud computer whose account
 * has no synced `gh` CLI login or PAT, `daex proof publish` uploads the file
 * here and embeds the returned unguessable HTTPS URL in the PR markdown.
 *
 * - Upload: `POST /cloud/pr-proof` (account bearer, raw bytes, Content-Type in
 *   allowlist, <= 10 MB, atomic per-account 24h cap in D1).
 * - Read: `GET /pr-proof/<32-hex>.<ext>` (public, no auth — GitHub's camo
 *   proxy fetches it directly; 128-bit random id makes URLs unguessable).
 */

export const PR_PROOF_MAX_BYTES = 10 * 1024 * 1024;
export const PR_PROOF_DAILY_MAX_FILES = 50;
export const PR_PROOF_DAILY_MAX_BYTES = 200 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
};

const EXT_TO_MIME: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};

const PUBLIC_PATH_RE = /^\/pr-proof\/([0-9a-f]{32})\.(png|jpg|webp|gif|mp4|webm|mov)$/;

function randomHex128(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function normalizedMime(header: string | null): string | null {
  if (!header) return null;
  const mime = header.split(";")[0]?.trim().toLowerCase() ?? "";
  return Object.hasOwn(MIME_TO_EXT, mime) ? mime : null;
}

/** `POST /cloud/pr-proof`: stores one PR proof file in R2 and returns its public URL. */
export async function handleUploadPrProof(
  request: Request,
  url: URL,
  env: CloudEnv,
  userId: string,
  now: number,
): Promise<Response> {
  if (request.method !== "POST") return fail("not_found", "Not found.", 404);
  const bucket = env.CLOUD_CHATS ?? null;
  if (!bucket) return fail("unavailable", "Proof uploads aren't available right now. Try again soon.", 503);

  const contentType = normalizedMime(request.headers.get("content-type"));
  if (!contentType) {
    return fail("unsupported_media_type", "Proof upload supports PNG, JPEG, WebP, GIF, MP4, WebM, and MOV files.", 415);
  }
  const ext = MIME_TO_EXT[contentType]!;

  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > PR_PROOF_MAX_BYTES) {
    return fail("too_large", "That proof file is over the 10 MB upload limit.", 413);
  }

  const read = await readBoundedBytes(request, PR_PROOF_MAX_BYTES);
  if (!read.ok) {
    return fail("too_large", "That proof file is over the 10 MB upload limit.", 413);
  }
  const bytes = read.bytes;
  if (bytes.byteLength === 0) {
    return fail("empty_file", "That proof file is empty.", 400);
  }

  const id = randomHex128();
  const r2Key = `pr-proof/${id}.${ext}`;
  const since = now - DAY_MS;

  // The row comes first, so every stored object has an owner that account
  // deletion can find. A row whose put failed (removed below) or never ran
  // reads as a 404, never as a file outside the table.
  // Single-statement atomic daily bound check + insert (count and total bytes in last 24h).
  const inserted = await env.DB.prepare(`
    insert into cloud_pr_proof (id, user_id, r2_key, content_type, bytes, created_at)
    select ?, ?, ?, ?, ?, ?
    where (select count(*) from cloud_pr_proof where user_id = ? and created_at >= ?) < ?
      and (select coalesce(sum(bytes), 0) from cloud_pr_proof where user_id = ? and created_at >= ?) + ? <= ?
  `).bind(
    id, userId, r2Key, contentType, bytes.byteLength, now,
    userId, since, PR_PROOF_DAILY_MAX_FILES,
    userId, since, bytes.byteLength, PR_PROOF_DAILY_MAX_BYTES,
  ).run();

  if ((inserted.meta?.changes ?? 0) !== 1) {
    return fail("daily_limit", "You reached the daily proof upload limit for this account. Try again later.", 429);
  }

  try {
    await bucket.put(r2Key, bytes, {
      httpMetadata: {
        contentType,
        cacheControl: "public, max-age=31536000, immutable",
      },
    });
  } catch (error) {
    // Take the claim back where it can be taken; a claim left behind is a
    // row with no object, which reads as 404 and goes with account deletion.
    await env.DB.prepare("delete from cloud_pr_proof where id = ?").bind(id).run().catch(() => {});
    throw error;
  }

  logCloud("cloud.pr_proof_uploaded", { userId, id, contentType, bytes: bytes.byteLength });
  const publicUrl = `${url.origin}${CLOUD_PATHS.prProofPublic}/${id}.${ext}`;
  return json({
    id,
    url: publicUrl,
    bytes: bytes.byteLength,
    contentType,
  } satisfies CloudPrProofUploadResponse, 201);
}

/** Whether `url` is a public PR proof media fetch (`GET/HEAD /pr-proof/<id>.<ext>`). */
export function isPublicPrProofRequest(url: URL): boolean {
  return url.pathname.startsWith(`${CLOUD_PATHS.prProofPublic}/`);
}

/** Serves a hosted PR proof object with no auth (for GitHub camo and browsers). */
export async function handlePublicPrProofRequest(
  request: Request,
  url: URL,
  env: Pick<CloudEnv, "CLOUD_CHATS">,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const match = PUBLIC_PATH_RE.exec(url.pathname);
  if (!match) return new Response("Not Found", { status: 404 });
  const [, id, ext] = match;
  const bucket = env.CLOUD_CHATS ?? null;
  if (!bucket) return new Response("Service Unavailable", { status: 503 });

  const r2Key = `pr-proof/${id}.${ext}`;
  const object = request.method === "HEAD" ? await bucket.head(r2Key) : await bucket.get(r2Key);
  if (!object) return new Response("Not Found", { status: 404 });

  const contentType = object.httpMetadata?.contentType || EXT_TO_MIME[ext!] || "application/octet-stream";
  const headers = new Headers({
    "content-type": contentType,
    "content-length": String(object.size),
    "cache-control": "public, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
  });
  return new Response(request.method === "HEAD" ? null : (object as R2ObjectBody).body, { status: 200, headers });
}

/** Deletes every hosted PR proof object for an account (called on account deletion). */
export async function deleteAllAccountPrProof(
  env: Pick<CloudEnv, "DB" | "CLOUD_CHATS">,
  userId: string,
): Promise<number> {
  const rows = await env.DB.prepare("select r2_key from cloud_pr_proof where user_id = ?")
    .bind(userId)
    .all<{ r2_key: string }>();
  const keys = (rows.results ?? []).map((row) => row.r2_key).filter(Boolean);
  const bucket = env.CLOUD_CHATS ?? null;
  if (bucket && keys.length > 0) {
    // R2 supports up to 1000 keys per delete batch.
    for (let i = 0; i < keys.length; i += 500) {
      await bucket.delete(keys.slice(i, i + 500));
    }
  }
  await env.DB.prepare("delete from cloud_pr_proof where user_id = ?").bind(userId).run();
  return keys.length;
}
