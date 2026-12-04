import fs from "node:fs";
import path from "node:path";
import { recordLogTailLine } from "../../../shared/sentry/diagnostics";
import { forwardLogToSentry } from "../../../shared/sentry/logBridge";

type LogLevel = "debug" | "info" | "warn" | "error";

const LOG_LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3
};

const MAX_LOG_FILE_BYTES = 10 * 1024 * 1024;
const ROTATION_CHECK_WRITE_INTERVAL = 1000;
const ROTATION_CHECK_INTERVAL_MS = 60_000;
const FLUSH_INTERVAL_MS = 500;
const FLUSH_BATCH_SIZE = 500;
const IDLE_CLOSE_MS = 30_000;
const ROTATION_RETRY_BACKOFF_MS = 60_000;
// What Windows returns when another process (antivirus, an editor, `tail`)
// holds the active log open without delete sharing.
const LOCKED_FILE_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

export type FileLoggerOptions = {
  maxFileBytes?: number;
  rotationCheckWriteInterval?: number;
  rotationCheckIntervalMs?: number;
  flushIntervalMs?: number;
  flushBatchSize?: number;
  /**
   * How long the file stays open after the last write. A logger whose project
   * closed (or moved to another drive) would otherwise hold its file open
   * until the process exits; the next write reopens it.
   */
  idleCloseMs?: number;
  /**
   * How long to wait before trying to rotate again after the active log was
   * locked. Lines keep going to the active log meanwhile.
   */
  rotationRetryBackoffMs?: number;
  /**
   * Pre-formatted JSONL lines carried over when a logger reopens at a new path
   * (for example after the machine home moves from `~/.ade` to `~/.daex`).
   */
  initialQueuedLines?: readonly string[];
};

export type Logger = {
  debug: (event: string, meta?: Record<string, unknown>) => void;
  info: (event: string, meta?: Record<string, unknown>) => void;
  warn: (event: string, meta?: Record<string, unknown>) => void;
  error: (event: string, meta?: Record<string, unknown>) => void;
  // Writes still-queued lines straight to disk. Normal logging batches through
  // an async stream, so a caller about to end the process (app.exit, force
  // quit) must call this or its last records are lost — exactly the records
  // that explain why the process died. Note it cannot recover a batch already
  // handed to an in-flight async flush, so call it immediately after the write
  // that matters, while that line is still queued.
  flushSync?: () => void;
};

export type FileLogger = Logger & {
  /**
   * Stops pending timers, waits for any in-flight flush, and closes the open
   * file descriptor (awaiting `close` so Windows releases its directory lock).
   * Returns any queued JSONL lines that had not yet been written to disk.
   */
  close: () => Promise<string[]>;
};

function resolveMinLevel(): number {
  const value = process.env.ADE_LOG_LEVEL?.trim().toLowerCase();
  if (value === "debug" || value === "info" || value === "warn" || value === "error") {
    return LOG_LEVELS[value];
  }
  return LOG_LEVELS.info;
}

function getRotatedLogFilePath(logFilePath: string): string {
  const parsed = path.parse(logFilePath);
  return path.join(parsed.dir, `${parsed.name}.1${parsed.ext}`);
}

function getStagingLogFilePath(logFilePath: string): string {
  const parsed = path.parse(logFilePath);
  return path.join(parsed.dir, `${parsed.name}.rotating${parsed.ext}`);
}

function errorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | null)?.code;
}

const CONSOLE_FN_BY_LEVEL: Record<LogLevel, typeof console.log> = {
  error: console.error,
  warn: console.warn,
  debug: console.debug,
  info: console.log,
};

/**
 * `JSON.stringify` writes an `Error` as `{}`, which dropped the message and
 * stack from every line that carried one. The replacer sees each value in the
 * meta tree, nested `cause` included, so each Error is written as its name,
 * message, stack and code. The seen-set stops a `cause` chain that loops.
 * Sentry gets the Error itself from `forwardLogToSentry`, not this copy.
 */
function errorAwareReplacer(): (key: string, value: unknown) => unknown {
  const seen = new WeakSet<object>();
  return (_key, value) => {
    if (!(value instanceof Error)) return value;
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    const { code, cause } = value as { code?: unknown; cause?: unknown };
    return {
      name: value.name,
      message: value.message,
      stack: value.stack,
      ...(code !== undefined ? { code } : {}),
      ...(cause !== undefined ? { cause } : {}),
    };
  };
}

function createConsoleMirror(level: LogLevel, event: string, meta?: Record<string, unknown>) {
  if (!process.env.VITE_DEV_SERVER_URL) return;
  if (process.env.ADE_STDIO_TRANSPORT === "1") return;
  if (!process.stdout.isTTY) return;
  CONSOLE_FN_BY_LEVEL[level](`[${level}] ${event}`, meta ?? "");
}

export function createFileLogger(
  logFilePath: string,
  options: FileLoggerOptions = {},
): FileLogger {
  const minLevel = resolveMinLevel();
  const logDir = path.dirname(logFilePath);
  const rotatedLogFilePath = getRotatedLogFilePath(logFilePath);
  const stagingLogFilePath = getStagingLogFilePath(logFilePath);
  const maxFileBytes = options.maxFileBytes ?? MAX_LOG_FILE_BYTES;
  const rotationCheckWriteInterval = options.rotationCheckWriteInterval
    ?? ROTATION_CHECK_WRITE_INTERVAL;
  const rotationCheckIntervalMs = options.rotationCheckIntervalMs
    ?? ROTATION_CHECK_INTERVAL_MS;
  const flushIntervalMs = options.flushIntervalMs ?? FLUSH_INTERVAL_MS;
  const flushBatchSize = options.flushBatchSize ?? FLUSH_BATCH_SIZE;
  const idleCloseMs = options.idleCloseMs ?? IDLE_CLOSE_MS;
  const rotationRetryBackoffMs = options.rotationRetryBackoffMs ?? ROTATION_RETRY_BACKOFF_MS;

  let writesSinceRotateCheck = 0;
  let lastRotateCheckAt = Date.now();
  let estimatedFileSize: number | null = null;
  let queuedLines: string[] = [];
  let flushTimer: NodeJS.Timeout | null = null;
  let flushInProgress = false;
  let activeFlushPromise: Promise<void> | null = null;
  // The batch a running flush() spliced out of queuedLines but has not yet
  // written. flushSync must be able to reach it.
  let inFlightPayload: string | null = null;
  let flushRequested = false;
  let closed = false;
  let logDirReady = false;
  let logStream: fs.WriteStream | null = null;
  let pendingStreamClose: Promise<void> | null = null;
  let idleCloseTimer: NodeJS.Timeout | null = null;
  let rotationBlockedUntil = 0;

  const shouldCheckRotation = (): boolean => {
    if (writesSinceRotateCheck >= rotationCheckWriteInterval) return true;
    return Date.now() - lastRotateCheckAt >= rotationCheckIntervalMs;
  };

  const ensureLogDir = (): boolean => {
    if (logDirReady) return true;
    try {
      fs.mkdirSync(logDir, { recursive: true });
      logDirReady = true;
      return true;
    } catch {
      return false;
    }
  };

  const refreshEstimatedFileSizeIfNeeded = (): void => {
    if (estimatedFileSize != null && !shouldCheckRotation()) return;
    writesSinceRotateCheck = 0;
    lastRotateCheckAt = Date.now();

    try {
      const stat = fs.statSync(logFilePath);
      estimatedFileSize = stat.size;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        estimatedFileSize = 0;
        return;
      }
      throw err;
    }
  };

  const trackStreamClose = (stream: fs.WriteStream, callEnd: boolean): Promise<void> => {
    if (stream.closed) return pendingStreamClose ?? Promise.resolve();
    const prior = pendingStreamClose;
    const closing = new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        stream.off("close", finish);
        resolve();
      };
      // Wait for `close` (not `end`'s `finish` callback, and not `destroyed`
      // alone) so libuv has closed the OS file descriptor before callers rename
      // the file or parent folder on Windows.
      stream.once("close", finish);
      if (callEnd && !stream.destroyed) {
        stream.end();
      }
    });
    const chained = prior ? prior.then(() => closing) : closing;
    pendingStreamClose = chained;
    void chained.finally(() => {
      if (pendingStreamClose === chained) pendingStreamClose = null;
    });
    return chained;
  };

  const closeLogStream = (): Promise<void> => {
    const stream = logStream;
    if (!stream) return pendingStreamClose ?? Promise.resolve();
    logStream = null;
    return trackStreamClose(stream, true);
  };

  // Moves the active log aside as the staging file. Returns false when there
  // is nothing to stage. A locked active log (Windows) cannot be renamed, so
  // fall back to copy-then-truncate in place; if that fails too, throw and
  // leave both logs as they were.
  const stageActiveLog = (): boolean => {
    try {
      fs.renameSync(logFilePath, stagingLogFilePath);
      return true;
    } catch (err) {
      const code = errorCode(err);
      if (code === "ENOENT") return false;
      if (!code || !LOCKED_FILE_CODES.has(code)) throw err;
    }
    try {
      fs.copyFileSync(logFilePath, stagingLogFilePath);
      fs.truncateSync(logFilePath, 0);
      return true;
    } catch (err) {
      try {
        fs.rmSync(stagingLogFilePath, { force: true });
      } catch {
        // A copy left behind is promoted or overwritten on the next rotation.
      }
      throw err;
    }
  };

  // The previous `.1` is replaced only by a rename over it, never deleted
  // first, so a failure here (or a crash) always leaves either the old `.1`
  // or the staged history on disk.
  const promoteStagedLog = (): void => {
    try {
      fs.renameSync(stagingLogFilePath, rotatedLogFilePath);
    } catch (err) {
      if (errorCode(err) !== "ENOENT") throw err;
    }
  };

  // Never throws: a failed rotation backs off and leaves the active log in
  // place, so the caller still writes its batch there.
  const rotateIfNeeded = async (upcomingWriteBytes: number): Promise<void> => {
    try {
      refreshEstimatedFileSizeIfNeeded();
    } catch {
      return; // The size is unknown; try again on a later flush.
    }
    const currentFileSize = estimatedFileSize ?? 0;
    if (currentFileSize < maxFileBytes && currentFileSize + upcomingWriteBytes <= maxFileBytes) return;
    if (Date.now() < rotationBlockedUntil) return;

    await closeLogStream();

    try {
      // History a failed or interrupted rotation left staged goes to `.1`
      // first; if that fails, the active log is not staged over it.
      promoteStagedLog();
      stageActiveLog();
      promoteStagedLog();
    } catch {
      // Back off so a log that stays locked is not retried on every flush;
      // lines keep going to the (oversized) active log until then. Clear the
      // cached size so a failure after stageActiveLog() truncated the active
      // log re-stats the file on the next flush instead of rotating early.
      estimatedFileSize = null;
      rotationBlockedUntil = Date.now() + rotationRetryBackoffMs;
      return;
    }

    rotationBlockedUntil = 0;
    estimatedFileSize = 0;
  };

  const getLogStream = (): fs.WriteStream | null => {
    if (!ensureLogDir()) return null;
    if (logStream) return logStream;
    const stream = fs.createWriteStream(logFilePath, { flags: "a" });
    stream.on("error", () => {
      if (logStream === stream) {
        logStream = null;
      }
      void trackStreamClose(stream, false);
      stream.destroy();
    });
    logStream = stream;
    return stream;
  };

  const writePayload = (payload: string): Promise<boolean> => new Promise((resolve) => {
    const stream = getLogStream();
    if (!stream) {
      resolve(false);
      return;
    }
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      stream.off("error", onError);
      resolve(ok);
    };
    const onError = () => finish(false);
    stream.once("error", onError);
    stream.write(payload, "utf8", (error) => finish(!error));
  });

  const flush = (): Promise<void> => {
    if (closed) return Promise.resolve();
    if (flushInProgress) {
      flushRequested = true;
      return activeFlushPromise ?? Promise.resolve();
    }
    if (queuedLines.length === 0) return Promise.resolve();
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }

    const lines = queuedLines.splice(0, flushBatchSize);
    const payload = lines.join("");
    const bytes = Buffer.byteLength(payload, "utf8");
    flushInProgress = true;
    inFlightPayload = payload;

    const run = (async () => {
      let written = false;
      try {
        if (!ensureLogDir()) return;
        await rotateIfNeeded(bytes);
        written = await writePayload(payload);
        if (written && estimatedFileSize !== null) estimatedFileSize += bytes;
      } catch {
        // Last ditch: avoid crashing the app on log write failures.
      } finally {
        if (!written && closed) {
          // Hand failed in-flight lines back to close() so a reopened logger can
          // write them instead of losing the batch.
          queuedLines.unshift(...lines);
        }
        inFlightPayload = null;
        flushInProgress = false;
        activeFlushPromise = null;
        if (!closed) {
          if (flushRequested || queuedLines.length > 0) {
            flushRequested = false;
            void flush();
          } else {
            armIdleClose();
          }
        }
      }
    })();
    activeFlushPromise = run;
    return run;
  };

  const armIdleClose = () => {
    if (closed) return;
    if (idleCloseTimer) clearTimeout(idleCloseTimer);
    idleCloseTimer = setTimeout(() => {
      idleCloseTimer = null;
      if (closed || flushInProgress || queuedLines.length > 0) return;
      void closeLogStream();
    }, idleCloseMs);
    idleCloseTimer.unref?.();
  };

  const scheduleFlush = () => {
    if (closed) return;
    if (queuedLines.length >= flushBatchSize) {
      void flush();
      return;
    }
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flush();
    }, flushIntervalMs);
    flushTimer.unref?.();
  };

  // Drains the in-flight batch as well as the queue. A line that lands exactly
  // on the batch limit triggers flush() synchronously, which splices it out
  // before its first await — so draining only queuedLines would return having
  // written nothing, and the app.exit() that follows would kill the pending
  // write and lose precisely the record this API exists to preserve. Rotation
  // is skipped deliberately: on the way out, a slightly oversized log beats a
  // lost one, and a duplicated line beats a missing one if the async write also
  // lands.
  const flushSync = () => {
    if (closed) return;
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    const pending = inFlightPayload ?? "";
    if (pending.length === 0 && queuedLines.length === 0) return;
    const payload = pending + queuedLines.splice(0, queuedLines.length).join("");
    try {
      if (!ensureLogDir()) return;
      fs.appendFileSync(logFilePath, payload);
      if (estimatedFileSize !== null) estimatedFileSize += Buffer.byteLength(payload, "utf8");
    } catch {
      // Same contract as flush(): never crash the app over a log write.
    }
  };

  const close = async (): Promise<string[]> => {
    closed = true;
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (idleCloseTimer) {
      clearTimeout(idleCloseTimer);
      idleCloseTimer = null;
    }
    if (activeFlushPromise) {
      await activeFlushPromise;
    }
    await closeLogStream();
    return queuedLines.splice(0, queuedLines.length);
  };

  const writeLine = (level: LogLevel, event: string, meta?: Record<string, unknown>) => {
    if (closed) return;
    // Ahead of the level filter: ADE_LOG_LEVEL=error must not hide warnings
    // from error tracking. Info and debug never leave the machine.
    forwardLogToSentry(level, event, meta);
    if (LOG_LEVELS[level] < minLevel) return;

    const line = JSON.stringify({
      ts: new Date().toISOString(),
      level,
      event,
      ...(meta ? { meta } : {})
    }, errorAwareReplacer());

    // The same text goes on the next error report, so the report shows what
    // this process did just before the failure (`shared/sentry/diagnostics.ts`).
    recordLogTailLine(line);
    const payload = `${line}\n`;
    if (idleCloseTimer) {
      clearTimeout(idleCloseTimer);
      idleCloseTimer = null;
    }
    queuedLines.push(payload);
    writesSinceRotateCheck += 1;
    scheduleFlush();
    createConsoleMirror(level, event, meta);
  };

  if (options.initialQueuedLines?.length) {
    queuedLines.push(...options.initialQueuedLines);
    writesSinceRotateCheck += options.initialQueuedLines.length;
    scheduleFlush();
  }

  return {
    debug: (event, meta) => writeLine("debug", event, meta),
    info: (event, meta) => writeLine("info", event, meta),
    warn: (event, meta) => writeLine("warn", event, meta),
    error: (event, meta) => writeLine("error", event, meta),
    flushSync,
    close,
  };
}
