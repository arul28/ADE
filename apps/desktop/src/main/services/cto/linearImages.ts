import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Logger } from "../logging/logger";

/**
 * Pictures in a Linear issue or comment, saved where an agent can read them.
 *
 * Linear keeps uploads on its own host and serves them only with the Linear
 * sign-in, so an agent that reads an issue cannot open its screenshots. This
 * downloads them with DAEX's Linear credential, on the machine that runs the
 * read, into the project's `.ade/cache/linear/<issue>/`.
 *
 * Safety:
 * - The credential goes only to Linear's upload host, over https. A redirect
 *   to any other host is followed without it, and it is never sent again.
 * - Only PNG, JPEG, WebP and GIF, checked by content type and by the bytes.
 * - At most `LINEAR_IMAGE_MAX_COUNT` pictures per call and
 *   `LINEAR_IMAGE_MAX_BYTES` each.
 * - DAEX names each file (an index and a hash of the address), inside the
 *   cache folder only; nothing from the URL becomes a path.
 * - A failed picture is a one-line note, never a failed read. Logs carry the
 *   host and the reason, never the address's path, query or the token.
 */

/** Linear's upload host. The credential is sent nowhere else. */
export const LINEAR_UPLOAD_HOSTS: ReadonlySet<string> = new Set(["uploads.linear.app"]);
export const LINEAR_IMAGE_MAX_COUNT = 10;
export const LINEAR_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 3;

type ImageKind = { contentType: string; extension: string; matches: (bytes: Uint8Array) => boolean };

const IMAGE_KINDS: readonly ImageKind[] = [
  {
    contentType: "image/png",
    extension: "png",
    matches: (b) => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a,
  },
  { contentType: "image/jpeg", extension: "jpg", matches: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    contentType: "image/gif",
    extension: "gif",
    matches: (b) => b.length >= 6 && String.fromCharCode(...b.subarray(0, 6)).match(/^GIF8[79]a$/) !== null,
  },
  {
    contentType: "image/webp",
    extension: "webp",
    matches: (b) => b.length >= 12 && String.fromCharCode(...b.subarray(0, 4)) === "RIFF" && String.fromCharCode(...b.subarray(8, 12)) === "WEBP",
  },
];

export type LinearImageRef = {
  url: string;
  alt: string | null;
  /** `description`, or `comment:<id>`. */
  source: string;
};

export type LinearSavedImage = {
  path: string;
  source: string;
  alt: string | null;
  contentType: string;
  bytes: number;
};

export type LinearIssueImagesResult = {
  /** The issue key the folder is named for. */
  issue: string;
  dir: string;
  images: LinearSavedImage[];
  /** One line per picture that was not saved, and pictures past the cap. */
  notes: string[];
};

/** Markdown and HTML image addresses in `text`, in order, without repeats. */
export function extractLinearImageRefs(text: string | null | undefined, source: string): LinearImageRef[] {
  if (!text) return [];
  const found: Array<{ index: number; url: string; alt: string | null }> = [];
  const markdown = /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
  for (let match = markdown.exec(text); match; match = markdown.exec(text)) {
    found.push({ index: match.index, url: match[2]!, alt: match[1]?.trim() || null });
  }
  const html = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
  for (let match = html.exec(text); match; match = html.exec(text)) {
    found.push({ index: match.index, url: match[1]!, alt: null });
  }
  const seen = new Set<string>();
  return found
    .sort((left, right) => left.index - right.index)
    .filter((entry) => {
      if (seen.has(entry.url)) return false;
      seen.add(entry.url);
      return true;
    })
    .map((entry) => ({ url: entry.url, alt: entry.alt, source }));
}

function parseHttpsUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/** True for an https address on Linear's upload host: the only kind this downloads. */
export function isLinearUploadUrl(raw: string): boolean {
  const url = parseHttpsUrl(raw);
  return url !== null && LINEAR_UPLOAD_HOSTS.has(url.hostname.toLowerCase());
}

/** A folder name from an issue key: letters, digits, `-` and `_`, else a hash. */
function issueFolderName(issueKey: string): string {
  const trimmed = issueKey.trim();
  if (/^[A-Za-z0-9_-]{1,64}$/.test(trimmed)) return trimmed;
  return `issue-${createHash("sha256").update(trimmed).digest("hex").slice(0, 16)}`;
}

class ImageDownloadError extends Error {}

async function readCapped(response: Response, cap: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(await response.arrayBuffer()).subarray(0, cap + 1);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      throw new ImageDownloadError(`larger than ${Math.round(cap / (1024 * 1024))} MB`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function download(args: {
  url: URL;
  authorization: string;
  fetchImpl: typeof fetch;
}): Promise<{ bytes: Uint8Array; kind: ImageKind }> {
  let current = args.url;
  // Once a redirect leaves Linear's host the credential is gone for good.
  let sendCredential = LINEAR_UPLOAD_HOSTS.has(current.hostname.toLowerCase());
  for (let hop = 0; ; hop += 1) {
    if (current.protocol !== "https:") throw new ImageDownloadError("not https");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    timer.unref?.();
    try {
      const response = await args.fetchImpl(current, {
        headers: sendCredential ? { authorization: args.authorization, accept: "image/*" } : { accept: "image/*" },
        redirect: "manual",
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => {});
        const location = response.headers.get("location");
        if (!location || hop >= MAX_REDIRECTS) throw new ImageDownloadError("too many redirects");
        const next = new URL(location, current);
        if (!LINEAR_UPLOAD_HOSTS.has(next.hostname.toLowerCase())) sendCredential = false;
        current = next;
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new ImageDownloadError(`HTTP ${response.status}`);
      }
      const declaredType = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      const declaredKind = IMAGE_KINDS.find((kind) => kind.contentType === declaredType || (declaredType === "image/jpg" && kind.extension === "jpg"));
      if (!declaredKind) {
        await response.body?.cancel().catch(() => {});
        throw new ImageDownloadError(`not a picture (${declaredType || "no content type"})`);
      }
      const declaredLength = Number(response.headers.get("content-length") ?? "");
      if (Number.isFinite(declaredLength) && declaredLength > LINEAR_IMAGE_MAX_BYTES) {
        await response.body?.cancel().catch(() => {});
        throw new ImageDownloadError(`larger than ${LINEAR_IMAGE_MAX_BYTES / (1024 * 1024)} MB`);
      }
      const bytes = await readCapped(response, LINEAR_IMAGE_MAX_BYTES);
      // The bytes decide: a body that is not the picture it claims is dropped.
      const kind = IMAGE_KINDS.find((candidate) => candidate.matches(bytes));
      if (!kind) throw new ImageDownloadError("the bytes are not a PNG, JPEG, WebP or GIF");
      return { bytes, kind };
    } catch (error) {
      if (error instanceof ImageDownloadError) throw error;
      throw new ImageDownloadError(controller.signal.aborted ? "timed out" : "download failed");
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Downloads the Linear-hosted pictures among `refs` into
 * `<cacheDir>/linear/<issue>/`. A picture already saved there (same address)
 * is not downloaded again.
 */
export async function saveLinearImages(args: {
  refs: readonly LinearImageRef[];
  issueKey: string;
  cacheDir: string;
  getAuthorization: () => Promise<string>;
  fetchImpl?: typeof fetch;
  logger?: Logger | null;
}): Promise<LinearIssueImagesResult> {
  const cacheRoot = path.resolve(args.cacheDir);
  const dir = path.join(cacheRoot, "linear", issueFolderName(args.issueKey));
  const result: LinearIssueImagesResult = { issue: args.issueKey, dir, images: [], notes: [] };
  if (!dir.startsWith(`${cacheRoot}${path.sep}`)) {
    result.notes.push("The picture folder would fall outside the cache folder, so nothing was saved.");
    return result;
  }
  const elsewhere = args.refs.filter((ref) => !isLinearUploadUrl(ref.url));
  for (const ref of elsewhere) {
    result.notes.push(`Not downloaded (not on Linear's upload host; open it yourself if you trust it): ${ref.url}`);
  }
  const linearRefs = args.refs.filter((ref) => isLinearUploadUrl(ref.url));
  const taken = linearRefs.slice(0, LINEAR_IMAGE_MAX_COUNT);
  if (linearRefs.length > taken.length) {
    result.notes.push(`${linearRefs.length - taken.length} more pictures not downloaded: at most ${LINEAR_IMAGE_MAX_COUNT} per call.`);
  }
  if (taken.length === 0) return result;

  let authorization: string;
  try {
    authorization = await args.getAuthorization();
  } catch {
    result.notes.push("Pictures not downloaded: Linear is not connected on this machine.");
    return result;
  }
  fs.mkdirSync(dir, { recursive: true });
  const fetchImpl = args.fetchImpl ?? fetch;
  for (const [index, ref] of taken.entries()) {
    const hash = createHash("sha256").update(ref.url).digest("hex").slice(0, 16);
    const existing = IMAGE_KINDS
      .map((kind) => ({ kind, file: path.join(dir, `${hash}.${kind.extension}`) }))
      .find((candidate) => fs.existsSync(candidate.file));
    if (existing) {
      result.images.push({
        path: existing.file,
        source: ref.source,
        alt: ref.alt,
        contentType: existing.kind.contentType,
        bytes: fs.statSync(existing.file).size,
      });
      continue;
    }
    try {
      const { bytes, kind } = await download({ url: new URL(ref.url), authorization, fetchImpl });
      const file = path.join(dir, `${hash}.${kind.extension}`);
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, bytes);
      fs.renameSync(temp, file);
      result.images.push({ path: file, source: ref.source, alt: ref.alt, contentType: kind.contentType, bytes: bytes.byteLength });
    } catch (error) {
      const reason = error instanceof ImageDownloadError ? error.message : "could not be saved";
      args.logger?.warn("linear.image_download_failed", { host: new URL(ref.url).hostname, reason, index });
      result.notes.push(`Picture ${index + 1} (${ref.source}) not downloaded: ${reason}.`);
    }
  }
  return result;
}
