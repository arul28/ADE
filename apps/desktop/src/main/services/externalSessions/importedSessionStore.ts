import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readJsonWithRecovery, writeJsonWithPrevious } from "../state/durableFile";
import { resolveDefaultAdeHome } from "../../../shared/adeDirNames";

/**
 * One import the user performed, kept independently of the ADE session it
 * produced. Live rows cannot answer "was this imported already": a terminal
 * session can be deleted, a Claude pointer list is capped, and a fork's new
 * provider id is never written back to the original session's metadata.
 */
export type ImportedExternalSessionRecord = {
  /** External provider name; kept as a plain string so an older file still parses. */
  provider: string;
  /** The provider id the user chose in the import browser. */
  externalId: string;
  /**
   * The provider id ADE actually runs when the import created a copy — a Codex
   * fork thread, or a transplanted Claude session. Null for continuations, and
   * for forks whose new id only exists inside the launched CLI process.
   */
  targetId: string | null;
  kind: "chat" | "cli";
  adeSessionId: string;
  mode: "continue" | "fork";
  importedAt: string;
};

type ImportedSessionsFile = {
  version: 1;
  records: ImportedExternalSessionRecord[];
};

type LoggerLike = {
  warn: (message: string, fields?: Record<string, unknown>) => void;
};

export type ImportedSessionStore = {
  list: () => ImportedExternalSessionRecord[];
  record: (entry: Omit<ImportedExternalSessionRecord, "importedAt"> & { importedAt?: string }) => void;
};

const MAX_RECORDS = 5_000;
/**
 * How long to wait for another writer before giving up and writing anyway.
 * `sleepSync` blocks the Electron main process outright, so this is capped well
 * below anything a user would perceive as a hang: losing the race just means a
 * concurrent writer's record can be overwritten, which the caller tolerates.
 */
const LOCK_WAIT_MS = 200;
const LOCK_RETRY_MS = 20;
/** A lock older than this belonged to a process that died holding it. */
const LOCK_STALE_MS = 5_000;

function sleepSync(ms: number): void {
  // `record` is synchronous all the way up to the import call, so the wait has
  // to block rather than yield.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Exclusive claim on the store file for the span of one read-modify-write.
 * The desktop app and the headless CLI share one ADE home, and the atomic
 * rename alone does not stop the later writer from overwriting a record the
 * earlier one added between its own read and write.
 *
 * Returns null when the lock could not be taken; the caller writes anyway,
 * because losing a race is a better outcome than failing an import that already
 * succeeded.
 */
function acquireLock(lockPath: string, logger: LoggerLike | undefined): number | null {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      return fs.openSync(lockPath, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== "EEXIST") return null;
      const heldSince = (() => {
        try {
          return fs.statSync(lockPath).mtimeMs;
        } catch {
          return null;
        }
      })();
      if (heldSince == null || Date.now() - heldSince > LOCK_STALE_MS) {
        try {
          fs.unlinkSync(lockPath);
        } catch {
          // Another process got there first; the retry below sorts it out.
        }
      }
      if (Date.now() >= deadline) {
        logger?.warn("external_sessions.imported_store_lock_timeout", { path: lockPath });
        return null;
      }
      sleepSync(LOCK_RETRY_MS);
    }
  }
}

function releaseLock(fd: number | null, lockPath: string): void {
  if (fd === null) return;
  try {
    fs.closeSync(fd);
  } catch {
    // best effort close
  }
  try {
    fs.unlinkSync(lockPath);
  } catch {
    // A stale-lock takeover may already have removed it.
  }
}

export function importedSessionsPath(args: { homeDir?: string; env?: NodeJS.ProcessEnv } = {}): string {
  // An explicit homeDir means the caller is pinning the location (tests, an
  // isolated runtime); ambient ADE_HOME must not override it.
  const env = args.env ?? (args.homeDir ? undefined : process.env);
  const explicit = env?.ADE_HOME?.trim();
  const adeHome = explicit
    ? path.resolve(explicit)
    : resolveDefaultAdeHome(null, args.homeDir?.trim() || os.homedir());
  return path.join(adeHome, "external-sessions", "imported.json");
}

function isImportedRecord(value: unknown): value is ImportedExternalSessionRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Partial<ImportedExternalSessionRecord>;
  return typeof record.provider === "string" && record.provider.length > 0
    && typeof record.externalId === "string" && record.externalId.length > 0
    && (record.targetId === null || typeof record.targetId === "string")
    && (record.kind === "chat" || record.kind === "cli")
    && typeof record.adeSessionId === "string" && record.adeSessionId.length > 0
    && (record.mode === "continue" || record.mode === "fork")
    && typeof record.importedAt === "string";
}

function isImportedSessionsFile(value: unknown): value is ImportedSessionsFile {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const file = value as Partial<ImportedSessionsFile>;
  return file.version === 1 && Array.isArray(file.records) && file.records.every(isImportedRecord);
}

function identity(record: ImportedExternalSessionRecord): string {
  return [record.provider, record.externalId, record.targetId ?? "", record.adeSessionId, record.mode].join("\u0000");
}

/**
 * Machine-scoped, because the provider session stores this maps onto are
 * machine-local: a Claude transcript or Codex thread on this laptop means
 * nothing on the paired one. Deliberately a local file rather than a cr-sqlite
 * table for the same reason.
 */
export function createImportedSessionStore(args: {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  logger?: LoggerLike;
} = {}): ImportedSessionStore {
  const filePath = importedSessionsPath(args);
  const lockPath = `${filePath}.lock`;
  let cached: ImportedExternalSessionRecord[] | null = null;
  let cachedStamp = "";

  const stampFor = (): string => {
    try {
      const stat = fs.statSync(filePath);
      return `${stat.mtimeMs}:${stat.size}`;
    } catch {
      return "";
    }
  };

  // Two ADE hosts (desktop app and headless brain) can share one ADE home, so a
  // cached copy is only reused while the file on disk is unchanged.
  const readAll = (): ImportedExternalSessionRecord[] => {
    const stamp = stampFor();
    if (cached && stamp === cachedStamp) return cached;
    const result = readJsonWithRecovery(filePath, isImportedSessionsFile);
    if (result.value === null && result.source === "unrecoverable") {
      args.logger?.warn("external_sessions.imported_store_unreadable", { path: filePath });
    }
    cached = result.value?.records ?? [];
    cachedStamp = stamp;
    return cached;
  };

  return {
    list: () => readAll().slice(),
    record: (entry) => {
      const next: ImportedExternalSessionRecord = {
        provider: entry.provider.trim(),
        externalId: entry.externalId.trim(),
        targetId: entry.targetId?.trim() || null,
        kind: entry.kind,
        adeSessionId: entry.adeSessionId.trim(),
        mode: entry.mode,
        importedAt: entry.importedAt ?? new Date().toISOString(),
      };
      if (!isImportedRecord(next)) return;
      let lockFd: number | null = null;
      try {
        // No `mode` on purpose. `0o700` was stated owner-only intent that
        // Windows silently ignores — `fs.mkdirSync` drops the mode there and the
        // directory inherits its parent's ACL — so the permission was never the
        // guarantee it read as. The contents are provider session ids, not
        // secrets, and the directory already lives under the per-user app data
        // root, so the honest fix is to stop claiming a protection this code
        // does not enforce rather than to add a Windows ACL for a low-value file.
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        lockFd = acquireLock(lockPath, args.logger);
        // Re-read inside the lock rather than trusting the cache: the other host
        // may have appended since, and this file is the durable record of both.
        cached = null;
        const existing = readAll();
        const key = identity(next);
        const merged = existing.filter((record) => identity(record) !== key);
        merged.push(next);
        const records = merged.length > MAX_RECORDS ? merged.slice(merged.length - MAX_RECORDS) : merged;
        writeJsonWithPrevious<ImportedSessionsFile>(filePath, { version: 1, records });
        // Stamped after the write and still under the lock, so the cache cannot
        // be tagged with another process's version of the file.
        const stamp = stampFor();
        cached = stamp ? records : null;
        cachedStamp = stamp;
      } catch (error) {
        // An import that succeeded must not fail because its receipt did not.
        args.logger?.warn("external_sessions.imported_store_write_failed", {
          path: filePath,
          error: error instanceof Error ? error.message : String(error),
        });
        cached = null;
      } finally {
        releaseLock(lockFd, lockPath);
      }
    },
  };
}
