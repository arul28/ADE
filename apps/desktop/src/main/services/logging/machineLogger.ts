import path from "node:path";

import { resolveMachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { createFileLogger, type FileLogger, type FileLoggerOptions, type Logger } from "./logger";

/**
 * The desktop main process's MACHINE-scoped log.
 *
 * The only structured sink main had was `createFileLogger(<project>/.ade/
 * transcripts/logs/main.jsonl)`, built inside the project-open paths. Two
 * consequences, both observed on a real machine: everything before a project
 * opened had nowhere durable to go (which is why the early-startup lines were
 * `console.log("[main] …")` — the comment there said the structured logger may
 * not be ready yet, and it was right), and machine-level facts like the `ade`
 * CLI auto-install outcome were filed under whichever project happened to open,
 * so the same computer told a different story depending on what was open. A
 * user whose app failed before opening a project produced a diagnostic report
 * with no main-process log at all.
 *
 * It lives in the machine's `~/.ade/runtime`, next to `brain.jsonl` and
 * `account-trust.jsonl`, and NOT under `app.getPath("userData")`. The deciding
 * question is who can read it: `resolveMachineAdeLayout` is the same resolver
 * `ade report-issue` uses, so a headless report — collected on the machine
 * where the desktop will not start, which is the whole point — finds this file
 * by construction and honours the same `ADE_HOME`, so each channel keeps its
 * own. Electron's `userData` is a per-platform, per-productName directory the
 * CLI would have to guess at, which is why `local-runtime.jsonl` and
 * `ade-update.jsonl` are still desktop-only sources in a report.
 *
 * Size is the shared file logger's problem, deliberately: same 10 MiB rotation
 * to `desktop-main.1.jsonl` that bounds `brain.jsonl`.
 */
export const MACHINE_MAIN_LOG_FILE_NAME = "desktop-main.jsonl";

export function machineMainLogPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveMachineAdeLayout(env).runtimeDir, MACHINE_MAIN_LOG_FILE_NAME);
}

/**
 * Never `null`, so no caller has to branch on "did the log exist" on the path
 * that runs before the app does. A machine whose `~/.ade` cannot even be
 * resolved still starts ADE.
 */
export const NOOP_LOGGER: FileLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  flushSync: () => {},
  close: async () => [],
};

export function createMachineMainLogger(
  options: { env?: NodeJS.ProcessEnv; fileLogger?: FileLoggerOptions } = {},
): FileLogger {
  try {
    return createFileLogger(machineMainLogPath(options.env), options.fileLogger);
  } catch {
    // `resolveMachineAdeLayout` reads the environment and, on Windows, the
    // user identity; a box where that throws must still boot. Writes are
    // already best-effort inside the file logger itself.
    return NOOP_LOGGER;
  }
}

type BufferedMachineLogEvent = {
  level: MachineLogLevel;
  event: string;
  meta?: Record<string, unknown>;
};

let innerMachineMainLogger: FileLogger | null = null;
let suspendDepth = 0;
let activeClosePromise: Promise<void> | null = null;
let pendingRawLines: string[] = [];
let bufferedEvents: BufferedMachineLogEvent[] = [];

function ensureInnerMachineMainLogger(): FileLogger {
  if (!innerMachineMainLogger) {
    const initialQueuedLines = pendingRawLines.length > 0 ? pendingRawLines.splice(0, pendingRawLines.length) : undefined;
    innerMachineMainLogger = createMachineMainLogger(
      initialQueuedLines ? { fileLogger: { initialQueuedLines } } : {},
    );
  }
  return innerMachineMainLogger;
}

function writeMachineLog(level: MachineLogLevel, event: string, meta?: Record<string, unknown>): void {
  if (suspendDepth > 0) {
    bufferedEvents.push({ level, event, meta });
    return;
  }
  ensureInnerMachineMainLogger()[level](event, meta);
}

// One stable wrapper so callers that capture `getMachineMainLogger()` before
// the home folder moves (`trustSystemCertificates`, outbound proxy setup) keep
// routing to the active sink and automatically pause during the move.
const sharedMachineMainLogger: Logger = {
  debug: (event, meta) => writeMachineLog("debug", event, meta),
  info: (event, meta) => writeMachineLog("info", event, meta),
  warn: (event, meta) => writeMachineLog("warn", event, meta),
  error: (event, meta) => writeMachineLog("error", event, meta),
  flushSync: () => {
    if (suspendDepth > 0) return;
    ensureInnerMachineMainLogger().flushSync?.();
  },
};

export function getMachineMainLogger(): Logger {
  return sharedMachineMainLogger;
}

/**
 * Suspends disk writes to `desktop-main.jsonl`, closes any open handle (awaiting
 * `close` so Windows releases its lock on the machine home folder), runs `fn`,
 * and reopens the log at the freshly resolved `machineMainLogPath()` carrying
 * over any un-flushed or buffered lines.
 *
 * DAEX-WINDOW: lets desktop startup move `~/.ade` to `~/.daex` safely on
 * Windows even if early startup logging already flushed to disk.
 */
export async function withMachineMainLoggerSuspended<T>(fn: () => Promise<T>): Promise<T> {
  suspendDepth += 1;
  try {
    const previous = innerMachineMainLogger;
    innerMachineMainLogger = null;
    if (previous) {
      const priorClose = activeClosePromise;
      const closing = (async () => {
        if (priorClose) await priorClose;
        const unFlushed = await previous.close();
        if (unFlushed.length > 0) pendingRawLines.push(...unFlushed);
      })();
      activeClosePromise = closing;
      try {
        await closing;
      } finally {
        if (activeClosePromise === closing) activeClosePromise = null;
      }
    } else if (activeClosePromise) {
      await activeClosePromise;
    }
    return await fn();
  } finally {
    suspendDepth = Math.max(0, suspendDepth - 1);
    if (suspendDepth === 0 && (pendingRawLines.length > 0 || bufferedEvents.length > 0)) {
      const target = ensureInnerMachineMainLogger();
      for (const entry of bufferedEvents.splice(0, bufferedEvents.length)) {
        target[entry.level](entry.event, entry.meta);
      }
    }
  }
}

/** Test seam: the shared logger caches the path it resolved at first use. */
export function resetMachineMainLoggerForTests(): void {
  const previous = innerMachineMainLogger;
  innerMachineMainLogger = null;
  suspendDepth = 0;
  activeClosePromise = null;
  pendingRawLines = [];
  bufferedEvents = [];
  void previous?.close();
}

type MachineLogLevel = "debug" | "info" | "warn" | "error";

const CONSOLE_METHOD_BY_LEVEL: Record<MachineLogLevel, "debug" | "log" | "warn" | "error"> = {
  debug: "debug",
  info: "log",
  warn: "warn",
  error: "error",
};

/**
 * One machine-scoped event: durable in `desktop-main.jsonl` AND on stdout.
 *
 * The console half is not vestigial. A terminal-launched app shows it to the
 * person watching, and the pathological case this log exists to diagnose — an
 * old plist that boots the whole desktop app as the background service — routes
 * main's stdout into `~/.ade/runtime/launchd.out.log`, which a report also
 * collects. Two independent copies of a startup line cost nothing and the
 * incident that motivated this file turned on exactly such a line.
 */
export function logMachineEvent(
  level: MachineLogLevel,
  event: string,
  fields?: Record<string, unknown>,
): void {
  try {
    getMachineMainLogger()[level](event, fields);
  } catch {
    // A log sink is never worth a failed launch.
  }
  try {
    // Resolved per call, not captured at module load: this runs before the app
    // does, and whatever `console` is at that moment is what gets the line.
    console[CONSOLE_METHOD_BY_LEVEL[level]](`[main] ${event}`, fields ?? "");
  } catch {
    // stdout can be gone entirely (detached GUI launch, closed terminal).
  }
}

/**
 * Drains still-queued lines to disk. Writes batch onto an async stream, so a
 * caller about to end the process must call this or the records explaining the
 * exit die with it — see `Logger.flushSync`. Deliberately NOT called after
 * every line: `flushSync` skips rotation by design, so a logger that only ever
 * flushed that way would never rotate.
 */
export function flushMachineMainLog(): void {
  try {
    getMachineMainLogger().flushSync?.();
  } catch {
    // Same contract as the writes.
  }
}
