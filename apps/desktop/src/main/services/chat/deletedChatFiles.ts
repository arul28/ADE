import fs from "node:fs";
import path from "node:path";
import type { AdeLayoutPaths } from "../../../shared/adeLayout";
import { DELETED_LANE_KEEP_DAYS } from "../../../shared/laneCleanup";
import { legacyChatTranscriptPaths } from "../storage/legacyChatTranscripts";

/**
 * DAEX's own copy of a deleted chat: its record and its transcript, the only
 * full history of the chat (tool cards, compaction dividers, notices, turn
 * stats). The agent's copy holds the messages only.
 *
 * A delete the person can undo (Recently deleted, or a lane delete whose lane
 * can be restored) moves both here, to `.ade/cache/deleted-chats/<id>/`, and
 * a reopen puts the transcript back into the reopened chat. They go when the
 * chat leaves Recently deleted (reopened or removed) or after
 * DELETED_CHAT_FILES_KEEP_DAYS, the same window a deleted lane is kept
 * (`pruneKeptChatFiles`, from the lane lifecycle scan).
 */

/** As long as a deleted lane's save: a chat restored with its lane finds its history. */
export const DELETED_CHAT_FILES_KEEP_DAYS = DELETED_LANE_KEEP_DAYS;

type KeptChatLayout = Pick<AdeLayoutPaths, "cacheDir" | "chatSessionsDir" | "chatTranscriptsDir" | "transcriptsDir">;

const RECORD_NAME = "session.json";
const TRANSCRIPT_NAME = "transcript.jsonl";

function keptRoot(layout: KeptChatLayout): string {
  return path.join(layout.cacheDir, "deleted-chats");
}

/** A chat id that is safe as one folder name; null for anything else. */
function keptDirFor(layout: KeptChatLayout, sessionId: string): string | null {
  const id = sessionId.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) || id.includes("..")) return null;
  return path.join(keptRoot(layout), id);
}

function exists(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** One chat's transcript in each form, in the order a keep prefers them: dedicated, compressed, legacy. */
function chatTranscriptFilePaths(layout: KeptChatLayout, id: string): string[] {
  return [
    path.join(layout.chatTranscriptsDir, `${id}.jsonl`),
    path.join(layout.chatTranscriptsDir, `${id}.jsonl.gz`),
    ...legacyChatTranscriptPaths(layout.transcriptsDir, id),
  ];
}

/**
 * Every file of DAEX's own copy of one chat in the project's `.ade` folder:
 * its record (and the record's last-known-good copy) and its transcript in
 * each form (dedicated, compressed, legacy).
 */
export function chatOwnFilePaths(layout: KeptChatLayout, sessionId: string): string[] {
  const id = sessionId.trim();
  return [
    path.join(layout.chatSessionsDir, `${id}.json`),
    path.join(layout.chatSessionsDir, `${id}.json.lkg`),
    ...chatTranscriptFilePaths(layout, id),
  ];
}

/** Moves one file; a copy and remove when the rename crosses devices. */
function moveFile(from: string, to: string): void {
  try {
    fs.renameSync(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    fs.copyFileSync(from, to);
    fs.rmSync(from, { force: true });
  }
}

/**
 * Moves a deleted chat's record and transcript into its kept folder. The
 * dedicated transcript wins; a chat that only ever had the legacy copy keeps
 * that one. Returns true when a transcript was kept. Throws on a failed move,
 * and the caller then leaves the chat's files where they are (a part already
 * moved stays in the kept folder), never removes them.
 */
export function keepDeletedChatFiles(layout: KeptChatLayout, sessionId: string): boolean {
  const dir = keptDirFor(layout, sessionId);
  if (!dir) return false;
  const id = sessionId.trim();
  const transcript = chatTranscriptFilePaths(layout, id).find(exists) ?? null;
  const record = path.join(layout.chatSessionsDir, `${id}.json`);
  if (!transcript && !exists(record)) return false;
  // A kept copy from an earlier delete of the same id is older than this one.
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  if (exists(record)) moveFile(record, path.join(dir, RECORD_NAME));
  if (exists(`${record}.lkg`)) moveFile(`${record}.lkg`, path.join(dir, `${RECORD_NAME}.lkg`));
  if (transcript) moveFile(transcript, path.join(dir, transcript.endsWith(".gz") ? `${TRANSCRIPT_NAME}.gz` : TRANSCRIPT_NAME));
  return transcript != null;
}

/** The kept transcript of a deleted chat (`.jsonl` or `.jsonl.gz`), or null. */
export function findKeptChatTranscript(layout: KeptChatLayout, sessionId: string): string | null {
  const dir = keptDirFor(layout, sessionId);
  if (!dir) return null;
  return [path.join(dir, TRANSCRIPT_NAME), path.join(dir, `${TRANSCRIPT_NAME}.gz`)].find(exists) ?? null;
}

/** Drops a deleted chat's kept files. Never throws. */
export function discardKeptChatFiles(layout: KeptChatLayout, sessionId: string): void {
  const dir = keptDirFor(layout, sessionId);
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Left for the next prune.
  }
}

/**
 * Drops every kept chat `keep` no longer wants (left Recently deleted, or
 * past the keep window). Returns how many went. Never throws: a folder that
 * would not go is reported to `onRemoveFailed` (the caller logs it) and
 * tried again on the next prune.
 */
export function pruneKeptChatFiles(
  layout: KeptChatLayout,
  keep: (sessionId: string) => boolean,
  onRemoveFailed?: (sessionId: string, error: unknown) => void,
): number {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(keptRoot(layout), { withFileTypes: true });
  } catch {
    return 0;
  }
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    let wanted = true;
    try {
      wanted = keep(entry.name);
    } catch {
      // An unreadable answer keeps the files: removing them cannot be undone.
      wanted = true;
    }
    if (wanted) continue;
    try {
      fs.rmSync(path.join(keptRoot(layout), entry.name), { recursive: true, force: true });
      removed += 1;
    } catch (error) {
      // Tried again on the next prune.
      try {
        onRemoveFailed?.(entry.name, error);
      } catch {
        // The report must not stop the prune.
      }
    }
  }
  return removed;
}
