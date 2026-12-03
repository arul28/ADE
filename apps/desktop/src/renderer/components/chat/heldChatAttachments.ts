import type { AgentChatEventEnvelope, AgentChatFileRef } from "../../../shared/types";
import { captureError } from "../../../shared/sentry/capture";
import { isWebClientMode } from "../../lib/webClientMode";
import { registerAccountOwnedCache } from "../../state/accountOwnedCaches";

/**
 * Files attached to a chat while its ADE Cloud computer rests, kept on this
 * device until the send that carries them.
 *
 * Copying a file to the chat's computer is a write, and a write wakes a
 * resting computer (`callAction`), while a computer should wake only when its
 * agent works. So a paste, drop or pick into such a chat keeps the bytes here
 * and the composer holds a stand-in path, `ade-held:<id>/<name>`. Previews read
 * the bytes here (`readAttachmentImageDataUrl`). The send that carries the
 * files copies each one to the chat's computer right before the message (the
 * send wakes the computer anyway) and sends the real paths
 * (`stageHeldAttachments`). The desktop and DAEX Web share this: the bytes are
 * the ones the composer read, the same it would have copied at once.
 *
 * In this window's memory, and only while something needs the bytes: a file
 * taken out of the box gives them up at once, and so does a sent one once its
 * bubble stops showing it (the message and its put-back name the copy). The
 * desktop also keeps a copy in IndexedDB (best effort, the same budget), so a
 * saved draft's held files survive a reload: a preview or a send that finds
 * no bytes in memory reads them back (`hydrateHeldAttachment`). The hosted web
 * client keeps no such copy (it saves no account data on the browser), so
 * there, as when the stored copy was evicted, the preview and the send say to
 * attach the file again. The bytes belong to the account: a sign-out or a
 * change of account drops both copies. Bounded: when the files held fill
 * `MAX_HELD_CHARS`, the next one is copied to the computer at once, as before.
 */

const HELD_PATH_PREFIX = "ade-held:";
/** Base64 characters kept for all held files: the same budget the draft sources keep. */
const MAX_HELD_CHARS = 64 * 1024 * 1024;

type HeldAttachment = {
  /** Base64, already converted (a HEIC is JPEG by now). */
  data: string;
  filename: string;
  mimeType: string | null;
  /**
   * The copy made on each machine, by the chat pin's key, while the send
   * that carries it runs or after it. A send that fails after some files went
   * reuses those copies when it goes again, so no file is copied twice.
   */
  staged: Map<string, Promise<string>>;
};

const held = new Map<string, HeldAttachment>();
let heldChars = 0;

// ── The stored copy (IndexedDB) ──
//
// Two stores: `bytes` holds each file's base64, `meta` its size and save time,
// so keeping the budget reads the small records only. Every call is best
// effort: a failure leaves the memory copy as the only one, as before.

const DB_NAME = "daex-held-chat-attachments";
const DB_VERSION = 1;
const BYTES_STORE = "bytes";
const META_STORE = "meta";
/** A stored file nobody sent or removed in this long is dropped at the next open. */
const STORED_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

type StoredHeldBytes = { path: string; data: string; filename: string; mimeType: string | null };
type StoredHeldMeta = { path: string; size: number; savedAt: number };

let dbPromise: Promise<IDBDatabase | null> | null = null;

/** The last time each kind of stored-copy failure was logged, so a broken store warns once a minute, not per file. */
const lastStoredCopyWarnAt = new Map<string, number>();
const STORED_COPY_WARN_INTERVAL_MS = 60_000;

function warnStoredCopy(what: string, error: unknown): void {
  const now = Date.now();
  const last = lastStoredCopyWarnAt.get(what);
  if (last != null && now - last < STORED_COPY_WARN_INTERVAL_MS) return;
  lastStoredCopyWarnAt.set(what, now);
  console.warn(`[chat] held-attachments stored copy: ${what} failed`, error instanceof Error ? error.message : String(error));
  // Throttled with the warning above, so a broken store reports once a minute per kind.
  captureError(error, { level: "warning", handled: true, fingerprint: ["held-attachments", what] });
}

/**
 * Reads of the stored copy still running, by path. A release (or a change of
 * account) marks them, so a read that lands after it never puts the bytes back
 * in memory.
 */
const hydrating = new Map<string, Set<{ released: boolean }>>();

function storedCopyAvailable(): boolean {
  return typeof indexedDB !== "undefined" && typeof window !== "undefined" && !isWebClientMode();
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function openStoredCopy(): Promise<IDBDatabase | null> {
  if (!storedCopyAvailable()) return Promise.resolve(null);
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (error) {
        warnStoredCopy("open", error);
        resolve(null);
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(BYTES_STORE)) db.createObjectStore(BYTES_STORE, { keyPath: "path" });
        if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE, { keyPath: "path" });
      };
      request.onsuccess = () => {
        const db = request.result;
        // Another window upgrading the database closes this one; the next call opens it again.
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
        void pruneStoredCopy(db, null);
      };
      request.onerror = () => {
        warnStoredCopy("open", request.error ?? new Error("IndexedDB open failed"));
        resolve(null);
      };
      request.onblocked = () => {
        warnStoredCopy("open", new Error("IndexedDB open blocked by another window"));
        resolve(null);
      };
    });
  }
  return dbPromise;
}

/** Deletes old entries, then the oldest ones until the stored files fit the budget. */
async function pruneStoredCopy(db: IDBDatabase, keepPath: string | null): Promise<void> {
  try {
    const metas = await requestResult(db.transaction(META_STORE, "readonly").objectStore(META_STORE).getAll()) as StoredHeldMeta[];
    const now = Date.now();
    metas.sort((a, b) => a.savedAt - b.savedAt);
    let total = metas.reduce((sum, meta) => sum + meta.size, 0);
    const doomed: string[] = [];
    for (const meta of metas) {
      if (meta.path === keepPath) continue;
      const tooOld = now - meta.savedAt > STORED_MAX_AGE_MS;
      if (!tooOld && total <= MAX_HELD_CHARS) continue;
      doomed.push(meta.path);
      total -= meta.size;
    }
    if (doomed.length) await deleteStored(db, doomed);
  } catch (error) {
    warnStoredCopy("prune", error);
  }
}

async function deleteStored(db: IDBDatabase, paths: readonly string[]): Promise<void> {
  const transaction = db.transaction([BYTES_STORE, META_STORE], "readwrite");
  const bytes = transaction.objectStore(BYTES_STORE);
  const meta = transaction.objectStore(META_STORE);
  for (const path of paths) {
    bytes.delete(path);
    meta.delete(path);
  }
  await transactionDone(transaction);
}

function storeHeldCopy(path: string, entry: HeldAttachment): void {
  void openStoredCopy().then(async (db) => {
    if (!db || !held.has(path)) return;
    const transaction = db.transaction([BYTES_STORE, META_STORE], "readwrite");
    transaction.objectStore(BYTES_STORE).put({
      path,
      data: entry.data,
      filename: entry.filename,
      mimeType: entry.mimeType,
    } satisfies StoredHeldBytes);
    transaction.objectStore(META_STORE).put({ path, size: entry.data.length, savedAt: Date.now() } satisfies StoredHeldMeta);
    await transactionDone(transaction);
    // Released (or the account changed) while the write ran: the copy goes too.
    if (!held.has(path)) await deleteStored(db, [path]);
    else await pruneStoredCopy(db, path);
  }).catch((error) => {
    // Best effort: the memory copy stays the only one.
    warnStoredCopy("write", error);
  });
}

function dropStoredCopies(paths: readonly string[]): void {
  if (!paths.length || !storedCopyAvailable()) return;
  void openStoredCopy()
    .then((db) => (db ? deleteStored(db, paths) : undefined))
    .catch((error) => warnStoredCopy("delete", error));
}

/**
 * A held file's bytes: from memory, else from the stored copy (a reload),
 * which then fills memory again. Null when neither has them.
 */
export async function hydrateHeldAttachment(path: string): Promise<HeldAttachment | null> {
  const inMemory = held.get(path);
  if (inMemory) return inMemory;
  if (!isHeldAttachmentPath(path)) return null;
  const read = { released: false };
  let reads = hydrating.get(path);
  if (!reads) {
    reads = new Set();
    hydrating.set(path, reads);
  }
  reads.add(read);
  let stored: StoredHeldBytes | undefined;
  try {
    const db = await openStoredCopy();
    if (!db) return null;
    stored = await requestResult(db.transaction(BYTES_STORE, "readonly").objectStore(BYTES_STORE).get(path)) as StoredHeldBytes | undefined;
  } catch (error) {
    warnStoredCopy("read", error);
    return null;
  } finally {
    reads.delete(read);
    if (!reads.size && hydrating.get(path) === reads) hydrating.delete(path);
  }
  // Released (or the account changed) while the read ran: the bytes stay gone.
  if (read.released) return null;
  if (!stored || typeof stored.data !== "string" || !stored.data) return null;
  // Read while another read of the same file ran: keep the first.
  const raced = held.get(path);
  if (raced) return raced;
  const entry: HeldAttachment = {
    data: stored.data,
    filename: stored.filename || path.split("/").pop() || "attachment",
    mimeType: stored.mimeType ?? null,
    staged: new Map(),
  };
  if (heldChars + entry.data.length <= MAX_HELD_CHARS) {
    held.set(path, entry);
    heldChars += entry.data.length;
  }
  return entry;
}

function markReadsReleased(path: string): void {
  for (const read of hydrating.get(path) ?? []) read.released = true;
}

registerAccountOwnedCache("heldChatAttachments", () => {
  held.clear();
  heldChars = 0;
  for (const path of hydrating.keys()) markReadsReleased(path);
  if (!storedCopyAvailable()) return;
  void openStoredCopy().then(async (db) => {
    if (!db) return;
    const transaction = db.transaction([BYTES_STORE, META_STORE], "readwrite");
    transaction.objectStore(BYTES_STORE).clear();
    transaction.objectStore(META_STORE).clear();
    await transactionDone(transaction);
  }).catch((error) => warnStoredCopy("clear on account change", error));
});

function newId(): string {
  const random = globalThis.crypto?.randomUUID?.();
  return random ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** True for the stand-in path of a file kept on this device. */
export function isHeldAttachmentPath(path: string): boolean {
  return path.startsWith(HELD_PATH_PREFIX);
}

/** Whether any of these attachments is kept on this device. Cheap: every send asks. */
export function hasHeldAttachments(attachments: readonly AgentChatFileRef[]): boolean {
  return attachments.some((attachment) => attachment.type !== "image-url" && isHeldAttachmentPath(attachment.path));
}

/**
 * Keeps a file's bytes on this device and returns its stand-in path, or null
 * when the files held leave no room (the caller copies it to the computer,
 * as before). The stand-in ends in the file's name, so its type and chip
 * read as the file's.
 */
export function holdAttachmentBytes(args: { data: string; filename: string; mimeType: string | null }): string | null {
  if (heldChars + args.data.length > MAX_HELD_CHARS) return null;
  const name = args.filename.split(/[\\/]/).pop()?.trim() || "attachment";
  const path = `${HELD_PATH_PREFIX}${newId()}/${name}`;
  const entry: HeldAttachment = { data: args.data, filename: name, mimeType: args.mimeType, staged: new Map() };
  held.set(path, entry);
  heldChars += args.data.length;
  storeHeldCopy(path, entry);
  return path;
}

/**
 * A held image as a data URL for its preview, read back from the stored copy
 * after a reload; rejects, saying what to do, once its bytes are gone.
 */
export async function heldAttachmentImageDataUrl(path: string): Promise<{ dataUrl: string }> {
  const entry = await hydrateHeldAttachment(path);
  if (!entry) throw new Error(heldAttachmentGoneMessage(path));
  return { dataUrl: `data:${entry.mimeType || "image/png"};base64,${entry.data}` };
}

function heldAttachmentGoneMessage(path: string): string {
  const name = path.split("/").pop() || "a file";
  return `"${name}" was kept on this device until you sent, and its file isn't here anymore. Remove it and attach it again.`;
}

/**
 * Nothing needs these files' bytes anymore: each left the box (removed, or
 * not attached after all), or a send copied it to the chat's machine and its
 * bubble no longer shows it. They go now, the stored copy too; a path not
 * held here is skipped.
 */
export function releaseHeldAttachments(paths: readonly string[]): void {
  const released: string[] = [];
  for (const path of paths) {
    if (!isHeldAttachmentPath(path)) continue;
    released.push(path);
    markReadsReleased(path);
    const entry = held.get(path);
    if (!entry) continue;
    held.delete(path);
    heldChars -= entry.data.length;
  }
  dropStoredCopies(released);
}

/**
 * Frees the bytes of files kept on this device that a send copied to the
 * chat's machine (`stagedHeldPaths` of `prepareDeviceHeldForSend`, collected
 * in `sent`), once neither the sent bubble nor the box shows them: the
 * message and its put-back name the copies.
 */
export function releaseSentHeldAttachments(
  sent: Set<string>,
  bubble: { envelope: AgentChatEventEnvelope } | null,
  box: readonly AgentChatFileRef[],
): void {
  if (!sent.size) return;
  const event = bubble?.envelope.event;
  const shown = new Set([...(event?.type === "user_message" ? event.attachments ?? [] : []), ...box].map((attachment) => attachment.path));
  const done = [...sent].filter((path) => !shown.has(path));
  for (const path of done) sent.delete(path);
  releaseHeldAttachments(done);
}

/**
 * The attachments as the send carries them: each file kept on this device is
 * copied to the chat's machine first, in order, and named by its path there;
 * `stagedHeldPaths` are the stand-in paths copied. `machineKey` is the chat
 * pin's key; a file already copied there for an earlier try of this send is
 * not copied again. `save` is the pane's copy (its chat API, reaching a
 * resting computer the way a send does). Throws when one can't be copied: the
 * send must not go without it, and every file stays held for the next try.
 */
export async function stageHeldAttachments(
  attachments: readonly AgentChatFileRef[],
  args: {
    machineKey: string;
    save: (file: { data: string; filename: string }) => Promise<{ path: string }>;
  },
): Promise<{ attachments: AgentChatFileRef[]; stagedHeldPaths: string[] }> {
  const staged: AgentChatFileRef[] = [];
  const stagedHeldPaths: string[] = [];
  for (const attachment of attachments) {
    if (attachment.type === "image-url" || !isHeldAttachmentPath(attachment.path)) {
      staged.push(attachment);
      continue;
    }
    const entry = held.get(attachment.path) ?? await hydrateHeldAttachment(attachment.path);
    if (!entry) throw new Error(heldAttachmentGoneMessage(attachment.path));
    let copy = entry.staged.get(args.machineKey);
    if (!copy) {
      copy = args.save({ data: entry.data, filename: entry.filename }).then(({ path }) => {
        if (typeof path !== "string" || !path.trim()) throw new Error("The chat's machine did not return a path for the file.");
        return path;
      });
      entry.staged.set(args.machineKey, copy);
      // A failed copy is not a copy: the next try makes one.
      copy.catch(() => {
        if (entry.staged.get(args.machineKey) === copy) entry.staged.delete(args.machineKey);
      });
    }
    staged.push({ ...attachment, path: await copy });
    stagedHeldPaths.push(attachment.path);
  }
  return { attachments: staged, stagedHeldPaths };
}
