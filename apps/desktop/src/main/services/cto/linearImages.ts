import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sniffWebPictureType, WEB_PICTURE_EXTENSIONS } from "../../../shared/imageSniff";
import type { Logger } from "../logging/logger";
import { getErrorMessage } from "../shared/utils";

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
 * - Before a download, issue folders not written for 7 days are removed, so
 *   the cache does not grow without end.
 */

/** Linear's upload host. The credential is sent nowhere else. */
export const LINEAR_UPLOAD_HOSTS: ReadonlySet<string> = new Set(["uploads.linear.app"]);
export const LINEAR_IMAGE_MAX_COUNT = 10;
export const LINEAR_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 3;
/** An issue's picture folder not written for this long is removed before the next download. */
const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const PICTURE_TYPES = Object.keys(WEB_PICTURE_EXTENSIONS);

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

const tooLarge = (cap: number) => new ImageDownloadError(`larger than ${Math.round(cap / (1024 * 1024))} MB`);

/** The body, refused as soon as it passes `cap` while it streams. */
async function readCapped(response: Response, cap: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) {
    const whole = new Uint8Array(await response.arrayBuffer());
    if (whole.byteLength > cap) throw tooLarge(cap);
    return whole;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      throw tooLarge(cap);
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
}): Promise<{ bytes: Uint8Array; contentType: string }> {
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
      if (!PICTURE_TYPES.includes(declaredType === "image/jpg" ? "image/jpeg" : declaredType)) {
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
      const contentType = sniffWebPictureType(bytes);
      if (!contentType) throw new ImageDownloadError("the bytes are not a PNG, JPEG, WebP or GIF");
      return { bytes, contentType };
    } catch (error) {
      if (error instanceof ImageDownloadError) throw error;
      throw new ImageDownloadError(controller.signal.aborted ? "timed out" : "download failed");
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Removes issue folders under `linearDir` not written for 7 days: one
 * readdir and one stat each. A folder's time moves when a picture is saved
 * in it, so every picture removed is at least that old. Errors are logged,
 * never thrown.
 */
async function pruneOldIssueFolders(linearDir: string, logger: Logger | null | undefined, now: number): Promise<void> {
  let names: string[];
  try {
    names = await fs.promises.readdir(linearDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      logger?.warn("linear.image_cache_prune_failed", { error: getErrorMessage(error) });
    }
    return;
  }
  await Promise.all(names.map(async (name) => {
    const folder = path.join(linearDir, name);
    try {
      const stat = await fs.promises.stat(folder);
      if (now - stat.mtimeMs < CACHE_MAX_AGE_MS) return;
      await fs.promises.rm(folder, { recursive: true, force: true });
    } catch (error) {
      logger?.warn("linear.image_cache_prune_failed", { error: getErrorMessage(error) });
    }
  }));
}

const fileSize = async (file: string): Promise<number | null> => {
  try {
    const stat = await fs.promises.stat(file);
    return stat.isFile() ? stat.size : null;
  } catch {
    return null;
  }
};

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
  const linearDir = path.join(cacheRoot, "linear");
  const dir = path.join(linearDir, issueFolderName(args.issueKey));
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
  } catch (error) {
    args.logger?.warn("linear.image_credential_failed", { error: getErrorMessage(error) });
    result.notes.push("Pictures not downloaded: Linear is not connected on this machine.");
    return result;
  }
  await pruneOldIssueFolders(linearDir, args.logger, Date.now());
  try {
    await fs.promises.mkdir(dir, { recursive: true });
  } catch (error) {
    args.logger?.warn("linear.image_cache_mkdir_failed", { error: getErrorMessage(error) });
    result.notes.push("Pictures not downloaded: the picture folder could not be made.");
    return result;
  }
  const fetchImpl = args.fetchImpl ?? fetch;
  for (const [index, ref] of taken.entries()) {
    const hash = createHash("sha256").update(ref.url).digest("hex").slice(0, 16);
    let existing: LinearSavedImage | null = null;
    for (const [contentType, extension] of Object.entries(WEB_PICTURE_EXTENSIONS)) {
      const file = path.join(dir, `${hash}.${extension}`);
      const size = await fileSize(file);
      if (size !== null) {
        existing = { path: file, source: ref.source, alt: ref.alt, contentType, bytes: size };
        break;
      }
    }
    if (existing) {
      result.images.push(existing);
      continue;
    }
    try {
      const { bytes, contentType } = await download({ url: new URL(ref.url), authorization, fetchImpl });
      const file = path.join(dir, `${hash}.${WEB_PICTURE_EXTENSIONS[contentType]}`);
      // Its own name: two reads of one picture, in this process or another, never share a file.
      const temp = `${file}.${randomUUID()}.tmp`;
      try {
        await fs.promises.writeFile(temp, bytes);
        await fs.promises.rename(temp, file);
      } catch (error) {
        // The save failed and is reported below; a part-written file must not stay.
        await fs.promises.rm(temp, { force: true }).catch(() => {});
        throw error;
      }
      result.images.push({ path: file, source: ref.source, alt: ref.alt, contentType, bytes: bytes.byteLength });
    } catch (error) {
      const reason = error instanceof ImageDownloadError ? error.message : "could not be saved";
      args.logger?.warn("linear.image_download_failed", { host: new URL(ref.url).hostname, reason, index });
      result.notes.push(`Picture ${index + 1} (${ref.source}) not downloaded: ${reason}.`);
    }
  }
  return result;
}
