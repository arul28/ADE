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
