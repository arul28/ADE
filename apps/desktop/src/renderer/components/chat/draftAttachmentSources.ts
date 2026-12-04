/**
 * Where each draft attachment's bytes came from, so a draft can follow the
 * person to another machine.
 *
 * A staged attachment's path names a file on the machine that staged it. When
 * the draft's machine changes, that path means nothing on the new one; the
 * file has to be staged there again. Images can be read back from the old
 * machine, but other files have no reader, so without this the draft drops
 * them: a long paste (staged as a text file) vanished on every machine switch.
 *
 * Two sources, both known only to this window:
 * - `bytes`: the composer read the bytes itself (a paste, a clipboard file, a
 *   file with no path). Kept so they can be saved again on the new machine.
 * - `local`: a file on this computer, staged by path. Staged again from the
 *   same path.
 *
 * Bounded: the newest entries are kept up to a total size, which is far more
 * than a draft holds. A forgotten entry only means that attachment cannot move.
 */

import type { OpenProjectBinding } from "../../../shared/types";
import { registerAccountOwnedCache } from "../../state/accountOwnedCaches";

export type DraftAttachmentSource =
  | { kind: "bytes"; data: string; filename: string; pastedLines?: number }
  | { kind: "local"; sourcePath: string; filename: string };

/** Total base64 characters kept for `bytes` entries. */
const MAX_BYTES_CHARS = 64 * 1024 * 1024;
const MAX_ENTRIES = 200;

const sources = new Map<string, DraftAttachmentSource>();
let bytesChars = 0;

function sizeOf(source: DraftAttachmentSource): number {
  return source.kind === "bytes" ? source.data.length : 0;
}

export function rememberDraftAttachmentSource(path: string, source: DraftAttachmentSource): void {
  const previous = sources.get(path);
  if (previous) {
    bytesChars -= sizeOf(previous);
    sources.delete(path);
  }
  sources.set(path, source);
  bytesChars += sizeOf(source);
  for (const [key, entry] of sources) {
    if ((bytesChars <= MAX_BYTES_CHARS && sources.size <= MAX_ENTRIES) || sources.size <= 1) break;
    sources.delete(key);
    bytesChars -= sizeOf(entry);
  }
}

export function draftAttachmentSource(path: string): DraftAttachmentSource | null {
  return sources.get(path) ?? null;
}

/** A pasted-text attachment's line count, for its "Pasted · N lines" chip. */
export function draftAttachmentPastedLines(path: string): number | null {
  const source = sources.get(path);
  return source?.kind === "bytes" ? source.pastedLines ?? null : null;
}

/**
 * The machine each attachment was saved on, by its path there. A chat's
 * composer saves on the chat's machine, but while that machine is not known
 * yet (a new ADE Cloud lane still being set up, a lane list not read yet) it
 * saves on the tab's machine. The send then copies the file to the chat's
 * machine first (`prepareDeviceHeldForSend`). Only in this window's memory; a
 * path with no entry is sent as it is, as before.
 */
const savedOn = new Map<string, OpenProjectBinding>();

export function rememberAttachmentMachine(path: string, machine: OpenProjectBinding | null | undefined): void {
  if (!machine) return;
  savedOn.delete(path);
  savedOn.set(path, machine);
  for (const key of savedOn.keys()) {
    if (savedOn.size <= MAX_ENTRIES) break;
    savedOn.delete(key);
  }
}

export function attachmentMachine(path: string): OpenProjectBinding | null {
  return savedOn.get(path) ?? null;
}

/** An image's MIME type from its file name; PNG when the name says nothing. */
export function draftAttachmentImageMimeType(filename: string): string {
  const extension = filename.split(".").pop()?.toLowerCase() ?? "";
  switch (extension) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "bmp":
      return "image/bmp";
    case "svg":
      return "image/svg+xml";
    default:
      return "image/png";
  }
}

/**
 * The picture an attachment had before its first annotation, by the
 * attachment's stable draft id (its path changes with every saved annotation
 * and every machine switch; the id does not). "Revert to original" stages
 * these bytes again, after any number of annotations or a move. Always bytes:
 * the original is read once, when the first annotation is saved, so it
 * survives the file it came from.
 *
 * Bounded by the same budget as the sources. Dropped on a sign-out or a change
 * of account (`registerAccountOwnedCache`), with the attachment's removal, and
 * when its draft is sent.
 */
const originals = new Map<string, Extract<DraftAttachmentSource, { kind: "bytes" }>>();
let originalChars = 0;

export function rememberDraftAttachmentOriginal(
  draftId: string,
  source: Extract<DraftAttachmentSource, { kind: "bytes" }>,
): void {
  // The first original wins: a later annotation never replaces the picture it started from.
  if (originals.has(draftId)) return;
  originals.set(draftId, source);
  originalChars += source.data.length;
  for (const [key, entry] of originals) {
    if ((originalChars <= MAX_BYTES_CHARS && originals.size <= MAX_ENTRIES) || originals.size <= 1) break;
    originals.delete(key);
    originalChars -= entry.data.length;
  }
}

export function draftAttachmentOriginal(draftId: string): Extract<DraftAttachmentSource, { kind: "bytes" }> | null {
  return originals.get(draftId) ?? null;
}

export function clearDraftAttachmentOriginal(draftId: string): void {
  const entry = originals.get(draftId);
  if (!entry) return;
  originals.delete(draftId);
  originalChars -= entry.data.length;
}

/** Drops the originals of every draft id not in `keep` (attachments removed or sent). */
export function pruneDraftAttachmentOriginals(keep: ReadonlySet<string>): void {
  for (const draftId of [...originals.keys()]) {
    if (!keep.has(draftId)) clearDraftAttachmentOriginal(draftId);
  }
}

registerAccountOwnedCache("draftAttachments", () => {
  sources.clear();
  bytesChars = 0;
  savedOn.clear();
  originals.clear();
  originalChars = 0;
});
