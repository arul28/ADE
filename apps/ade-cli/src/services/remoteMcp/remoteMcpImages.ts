import fs from "node:fs";
import path from "node:path";
import { pathIsWithinRoot } from "../../../../desktop/src/shared/pathContainment";
import { isUnderAdeDirRelative, resolveProjectAdeDir } from "../../../../desktop/src/shared/adeDirNames";
import { sniffImageMimeType } from "../../../../desktop/src/shared/imageSniff";
import { projectAttachmentsDir, stageAttachmentBytes, unlinkStagedAttachmentQuietly } from "../../../../desktop/src/shared/chatAttachmentStagingFs";

/**
 * Pictures through DAEX MCP, both ways.
 *
 * Out: `files_read` and `proof_review` answer a picture as an MCP `image`
 * block. In: `chat_send` and `chat_start` take `images` (base64), saved where
 * the desktop composer saves a pasted picture (the project's attachment
 * folder, `stageAttachmentBytes`), and `attach` (files already in the lane).
 *
 * Only PNG, JPEG, WebP and GIF cross, and the bytes decide the type, never a
 * name or a caller's word. SVG stays text: it can carry script.
 */

/**
 * The largest picture sent out. It fits the relay's 4 MB answer once base64
 * grows it by a third, with room for the text beside it.
 */
export const MAX_TOOL_IMAGE_BYTES = 2_500_000;

/**
 * The most picture bytes one call may send in (each picture and all of them
 * together). The relay and the brain take a request of at most 1 MiB, and
 * base64 grows the bytes by a third: 700 KB leaves room for the message.
 */
export const MAX_SEND_IMAGE_BYTES = 700_000;

/** Pictures and files one message may carry (`images` plus `attach`). */
export const MAX_SEND_ATTACHMENTS = 10;

/** The input the protocol fills with the pictures it saved; never taken from a caller. */
export const STAGED_PICTURES_INPUT = "_daex_staged_pictures";

const SENDABLE_TYPES: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

const kb = (bytes: number) => `${Math.round(bytes / 1000)} KB`;
const mb = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;

/** The picture type of these bytes when DAEX MCP sends it, else null. */
export function sendablePictureType(bytes: Uint8Array): string | null {
  const type = sniffImageMimeType(bytes);
  return type && Object.hasOwn(SENDABLE_TYPES, type) ? type : null;
}

export type ImageBlock = { type: "image"; data: string; mimeType: string };

/** Bytes as an MCP image block, or why they are not sent. */
export function imageBlockFromBytes(bytes: Buffer): ImageBlock | { error: string } {
  const mimeType = sendablePictureType(bytes);
  if (!mimeType) return { error: "The file is not a PNG, JPEG, WebP or GIF picture." };
  if (bytes.byteLength > MAX_TOOL_IMAGE_BYTES) return { error: tooLargeToSend(bytes.byteLength) };
  return { type: "image", data: bytes.toString("base64"), mimeType };
}

export function tooLargeToSend(size: number): string {
  return `The picture is ${mb(size)}, more than DAEX MCP sends (${mb(MAX_TOOL_IMAGE_BYTES)}).`;
}

/**
 * A picture a command wrote, as an MCP image block, or a sentence saying why
 * it is not sent. Only a file under the project's `.ade/cache` or
 * `.ade/artifacts` is read, after links are resolved: the path comes from the
 * command's output, and this must never become a way to read any file.
 */
export async function readToolImage(filePath: string, projectRoot: string): Promise<ImageBlock | { error: string }> {
  let real: string;
  let root: string;
  try {
    real = await fs.promises.realpath(filePath);
    root = await fs.promises.realpath(projectRoot);
  } catch {
    return { error: "The picture is no longer on this machine." };
  }
  const allowed = [path.join(resolveProjectAdeDir(root), "cache"), path.join(resolveProjectAdeDir(root), "artifacts")];
  if (!allowed.some((dir) => pathIsWithinRoot(dir, real))) return { error: "The picture is outside the project's proof folders." };
  const stat = await fs.promises.stat(real).catch(() => null);
  if (!stat?.isFile()) return { error: "The picture is no longer on this machine." };
  if (stat.size > MAX_TOOL_IMAGE_BYTES) return { error: tooLargeToSend(stat.size) };
  return imageBlockFromBytes(await fs.promises.readFile(real));
}

// ── files_read ─────────────────────────────────────────────────────────────

/**
 * Text longer than this is cut: a whole 1 MB file once came back as an
 * "output cut off" error, and a model rarely needs more at once.
 */
const MAX_TEXT_READ_CHARS = 200_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** The first bytes of base64 text, enough to tell a picture's type. */
function base64Head(data: string): Buffer {
  return Buffer.from(data.slice(0, 64), "base64");
}

/** Whether bytes read as text: no NUL in the first 8 KB. */
function looksLikeText(bytes: Buffer): boolean {
  return !bytes.subarray(0, 8192).includes(0);
}

/**
 * `files_read`'s result from the file service's answer (`FileContent`): a
 * picture as its path, size and type (the bytes ride as an image block), SVG
 * and other text sent as base64 as text again, text cut at 200,000 characters.
 */
export function shapeFileRead(value: unknown, filePath: string | null): unknown {
  if (!isRecord(value)) return value;
  const at = filePath ? { path: filePath } : {};
  const size = typeof value.size === "number" ? value.size : null;
  if (value.encoding === "base64") {
    const declared = typeof value.mimeType === "string" ? value.mimeType : null;
    if (value.contentOmitted === true) {
      return { ...at, size, mimeType: declared, contentOmitted: true, omittedReason: value.omittedReason ?? null };
    }
    const data = typeof value.content === "string" ? value.content : "";
    const picture = sendablePictureType(base64Head(data));
    if (picture) return { ...at, size, mimeType: picture, picture: true };
    const bytes = Buffer.from(data, "base64");
    if (looksLikeText(bytes)) return shapeFileRead({ ...value, encoding: "utf-8", content: bytes.toString("utf8"), isBinary: false }, filePath);
    // Another kind of picture (BMP, HEIC, TIFF…): its type, not its bytes.
    if (declared?.startsWith("image/")) return { ...at, size, mimeType: declared, picture: false };
    return { ...at, ...value };
  }
  const content = typeof value.content === "string" ? value.content : "";
  if (content.length <= MAX_TEXT_READ_CHARS) return { ...at, ...value };
  return { ...at, ...value, content: content.slice(0, MAX_TEXT_READ_CHARS), isPartial: true, cutAtChars: MAX_TEXT_READ_CHARS };
}

/** The picture in the file service's answer, as base64, when DAEX MCP sends it. */
export function fileReadPicture(value: unknown): string | null {
  if (!isRecord(value) || value.encoding !== "base64" || typeof value.content !== "string" || !value.content) return null;
  return sendablePictureType(base64Head(value.content)) ? value.content : null;
}

/** The next step after `files_read`, from its shaped result. */
export function fileReadNext(result: unknown): string | null {
  if (!isRecord(result)) return null;
  const size = typeof result.size === "number" ? result.size : 0;
  if (result.contentOmitted === true && String(result.mimeType ?? "").startsWith("image/")) {
    return `${tooLargeToSend(size)} Ask an agent in this lane to save a smaller copy (fewer pixels, or JPEG) and read that.`;
  }
  if (result.picture === false) return "DAEX MCP sends PNG, JPEG, WebP and GIF pictures. Ask an agent in this lane to save a PNG copy and read that.";
  if (result.picture === true) return "To show it to a chat: chat_send with `attach`.";
  if (result.cutAtChars) return `Only the first ${result.cutAtChars} characters came back; files_search finds a part.`;
  return null;
}

/** Base64 bytes as an MCP image block, or why they are not sent. */
export function imageBlockFromBase64(data: string): ImageBlock | { error: string } {
  return imageBlockFromBytes(Buffer.from(data, "base64"));
}

// ── chat_send / chat_start ─────────────────────────────────────────────────

export type StagedPicture = { path: string; mimeType: string; bytes: number; name?: string };

/** A caller's `name`, as a label only: no folders, no control characters, 80 characters at most. */
function cleanLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const base = value.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80);
  return clean || null;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Base64 text as bytes: a `data:` URL prefix and whitespace are dropped; anything else that is not base64 is refused. */
function decodeBase64(value: string): Buffer | null {
  const body = value.replace(/^data:[^,]*;base64,/i, "").replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (!body || !BASE64.test(body)) return null;
  return Buffer.from(body, "base64");
}

/** A list input; one item given bare (a path, a picture) counts as a list of one. */
function listOf(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** How many pictures and files a call names, before anything is read. */
function attachmentCount(input: Record<string, unknown>): number {
  return listOf(input.images).length + listOf(input.attach).length;
}

/**
 * Checks a call's `images` and saves them in the project's attachment folder,
 * with names DAEX makes. Every picture is checked before the first is saved,
 * so a refusal leaves nothing behind. No `images`: nothing to save.
 */
export async function stagePictures(
  input: Record<string, unknown>,
  projectRoot: string | null,
): Promise<{ staged: StagedPicture[] } | { error: string }> {
  const images = listOf(input.images);
  // A dry run starts nothing, so it saves nothing either.
  if (!images.length || input.dry_run === true) return { staged: [] };
  if (attachmentCount(input) > MAX_SEND_ATTACHMENTS) {
    return { error: `One message carries at most ${MAX_SEND_ATTACHMENTS} pictures and files (images plus attach).` };
  }
  if (!projectRoot) return { error: "No project is open on this machine to save the pictures in. Pass `project`." };
  const checked: Array<{ bytes: Buffer; mimeType: string; name: string | null }> = [];
  let total = 0;
  for (const [index, image] of images.entries()) {
    const which = `Picture ${index + 1}`;
    const data = isRecord(image) && typeof image.data === "string" ? decodeBase64(image.data) : null;
    if (!data?.byteLength) return { error: `${which} needs \`data\`: the picture's bytes as base64.` };
    const mimeType = sendablePictureType(data);
    if (!mimeType) return { error: `${which} is not a PNG, JPEG, WebP or GIF (DAEX reads its bytes, not its name).` };
    total += data.byteLength;
    checked.push({ bytes: data, mimeType, name: cleanLabel(isRecord(image) ? image.name : null) });
  }
  if (total > MAX_SEND_IMAGE_BYTES) {
    return {
      error: `The pictures are ${kb(total)}; one call sends at most ${kb(MAX_SEND_IMAGE_BYTES)}. `
        + "Send fewer at once, or write a larger one into the lane with files_write (in chunks) and pass its path in `attach`.",
    };
  }
  const staged: StagedPicture[] = [];
  try {
    for (const picture of checked) {
      const saved = await stageAttachmentBytes({
        content: picture.bytes,
        filename: `picture${SENDABLE_TYPES[picture.mimeType]}`,
        attachmentsDir: projectAttachmentsDir(projectRoot),
      });
      staged.push({ path: saved.path, mimeType: picture.mimeType, bytes: picture.bytes.byteLength, ...(picture.name ? { name: picture.name } : {}) });
    }
  } catch (error) {
    await discardPictures(staged);
    return { error: `DAEX could not save the pictures: ${error instanceof Error ? error.message : String(error)}` };
  }
  return { staged };
}

/** Deletes pictures saved for a call that did not go through. */
export async function discardPictures(staged: readonly StagedPicture[]): Promise<void> {
  await Promise.all(staged.map((picture) => unlinkStagedAttachmentQuietly(picture.path)));
}

/** The pictures the protocol saved for this call (STAGED_PICTURES_INPUT). */
export function stagedPicturesOf(input: Record<string, unknown>): StagedPicture[] {
  const value = input[STAGED_PICTURES_INPUT];
  return Array.isArray(value) ? value.filter((entry): entry is StagedPicture => isRecord(entry) && typeof entry.path === "string") : [];
}

/**
 * `attach`: files already in the lane, by path from the lane's root. A path
 * that is absolute, climbs out (`..`) or is in the DAEX folder is refused
 * here; the chat checks again, through links, that it stays in its lane.
 */
export function lanePaths(input: Record<string, unknown>): { paths: string[] } | { error: string } {
  const list = listOf(input.attach);
  if (attachmentCount(input) > MAX_SEND_ATTACHMENTS) {
    return { error: `One message carries at most ${MAX_SEND_ATTACHMENTS} pictures and files (images plus attach).` };
  }
  const paths: string[] = [];
  for (const entry of list) {
    const value = typeof entry === "string" ? entry.trim() : "";
    if (!value || value.includes("\0")) return { error: "Each `attach` entry is a path in the lane." };
    const absolute = path.posix.isAbsolute(value) || path.win32.isAbsolute(value) || /^[A-Za-z]:/.test(value);
    if (absolute || value.split(/[\\/]/).includes("..")) {
      return { error: `\`attach\` takes paths from the lane's root, like files_read: ${value}` };
    }
    if (isUnderAdeDirRelative(value)) return { error: `\`attach\` cannot send DAEX's own folder: ${value}` };
    paths.push(value);
  }
  return { paths };
}

/** What a message carried, for the answer: each saved picture and each lane file. */
export function attachedSummary(input: Record<string, unknown>): Array<Record<string, unknown>> {
  const lane = lanePaths(input);
  return [
    ...stagedPicturesOf(input).map((picture) => ({ ...(picture.name ? { name: picture.name } : {}), mimeType: picture.mimeType, bytes: picture.bytes })),
    ...("paths" in lane ? lane.paths.map((file) => ({ path: file })) : []),
  ];
}
