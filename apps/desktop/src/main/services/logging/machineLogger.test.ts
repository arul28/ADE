import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createMachineMainLogger,
  flushMachineMainLog,
  getMachineMainLogger,
  logMachineEvent,
  machineMainLogPath,
  resetMachineMainLoggerForTests,
  withMachineMainLoggerSuspended,
} from "./machineLogger";
import { forgetResolvedAdeDirs } from "../../../shared/adeDirNames";

/**
 * The main process had no durable log until a project opened, so everything
 * before that — the `ade://` claim, the single-instance lock, the CLI
 * auto-install outcome — either vanished or was filed under whichever project
 * happened to open. These cover the properties that fix depends on.
 */

const tempDirs: string[] = [];

function tempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-machine-log-"));
  tempDirs.push(dir);
  return dir;
}

const ORIGINAL_ADE_HOME = process.env.ADE_HOME;

beforeEach(() => {
  resetMachineMainLoggerForTests();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetMachineMainLoggerForTests();
  if (ORIGINAL_ADE_HOME === undefined) delete process.env.ADE_HOME;
  else process.env.ADE_HOME = ORIGINAL_ADE_HOME;
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("machineMainLogPath", () => {
  // The whole point of the location: a headless `ade report-issue` resolves it
  // with the same `resolveMachineAdeLayout` the collector already uses, on a
  // machine where no project has ever been opened. An `app.getPath("userData")`
  // path would be a per-platform, per-productName directory the CLI must guess.
  it("sits in the machine's runtime dir, beside brain.jsonl", () => {
    const adeHome = path.join(tempHome(), ".ade");

    expect(machineMainLogPath({ ADE_HOME: adeHome })).toBe(
      path.join(adeHome, "runtime", "desktop-main.jsonl"),
    );
  });

  // Each packaged channel gets its own ADE home; two of them must not append to
  // one file and read as a single machine's story.
  it("follows ADE_HOME, so channels do not share one log", () => {
    const stable = path.join(tempHome(), ".ade");
    const beta = path.join(tempHome(), ".ade-beta");

    expect(machineMainLogPath({ ADE_HOME: stable })).not.toBe(
      machineMainLogPath({ ADE_HOME: beta }),
    );
  });
});

describe("logMachineEvent", () => {
  it("writes machine events to the machine log and not to any project", () => {
    const home = tempHome();
    process.env.ADE_HOME = path.join(home, ".ade");
    const projectLogsDir = path.join(home, "project", ".ade", "transcripts", "logs");
    fs.mkdirSync(projectLogsDir, { recursive: true });
    vi.spyOn(console, "log").mockImplementation(() => {});

    logMachineEvent("info", "ade_cli.auto_install", { ok: true });
    flushMachineMainLog();

    const written = fs.readFileSync(machineMainLogPath(), "utf8");
    expect(JSON.parse(written.trim())).toMatchObject({
      level: "info",
      event: "ade_cli.auto_install",
      meta: { ok: true },
    });
    expect(fs.existsSync(path.join(projectLogsDir, "main.jsonl"))).toBe(false);
  });

  // Not vestigial: a terminal-launched app shows it to whoever is watching, and
  // an old plist that boots the desktop app as the background service routes
  // main's stdout into launchd.out.log, which a report also collects.
  it("still mirrors to the console", () => {
    process.env.ADE_HOME = path.join(tempHome(), ".ade");
    const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    logMachineEvent("warn", "deeplink.single_instance.lock_lost", { claimAsDefault: true });

    expect(consoleSpy).toHaveBeenCalledWith(
      "[main] deeplink.single_instance.lock_lost",
      { claimAsDefault: true },
    );
  });

  // This runs before the app exists. A log sink that can throw would turn a
  // broken `~/.ade` into an app that will not start at all.
  it("never throws, even when the log cannot be written", () => {
    // A file where the runtime DIRECTORY has to be: mkdir fails for every write.
    const home = tempHome();
    const adeHome = path.join(home, ".ade");
    fs.mkdirSync(adeHome, { recursive: true });
    fs.writeFileSync(path.join(adeHome, "runtime"), "not a directory", "utf8");
    process.env.ADE_HOME = adeHome;
    vi.spyOn(console, "log").mockImplementation(() => {});

    expect(() => {
      logMachineEvent("info", "desktop.main_started", { pid: 1 });
      flushMachineMainLog();
    }).not.toThrow();
  });

  // A detached GUI launch can leave the process with no usable stdout at all.
  it("survives a console that throws", () => {
    process.env.ADE_HOME = path.join(tempHome(), ".ade");
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {
      throw new Error("no console");
    });

    expect(() => logMachineEvent("error", "desktop.main_started")).not.toThrow();
    expect(consoleErrorSpy).toHaveBeenCalled();
    flushMachineMainLog();
    expect(fs.readFileSync(machineMainLogPath(), "utf8")).toContain("desktop.main_started");
  });

  it("reuses one logger across calls", () => {
    process.env.ADE_HOME = path.join(tempHome(), ".ade");

    expect(getMachineMainLogger()).toBe(getMachineMainLogger());
  });

  // Critical path: desktop startup moves ~/.ade -> ~/.daex after early logging
  // has already queued or flushed lines; on Windows an open WriteStream handle
  // locks the folder against rename, and un-flushed lines must survive the move.
  it("closes open log streams before moving the home and writes queued, active, and suspended lines once at the new path", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});

    // 1. Queued before flush: no file opened in the legacy folder, lines land once in .daex.
    const rootA = tempHome();
    const legacyA = path.join(rootA, ".ade");
    const currentA = path.join(rootA, ".daex");
    fs.mkdirSync(legacyA, { recursive: true });
    process.env.ADE_HOME = legacyA;

    logMachineEvent("info", "desktop.main_started", { phase: "queued" });
    await withMachineMainLoggerSuspended(async () => {
      expect(fs.existsSync(path.join(legacyA, "runtime", "desktop-main.jsonl"))).toBe(false);
      fs.renameSync(legacyA, currentA);
      process.env.ADE_HOME = currentA;
      forgetResolvedAdeDirs();
      getMachineMainLogger().info("daex_dir.moved", { phase: "queued" });
    });
    flushMachineMainLog();

    const linesA = fs.readFileSync(path.join(currentA, "runtime", "desktop-main.jsonl"), "utf8").trim().split("\n");
    expect(linesA.map((line) => JSON.parse(line).event)).toEqual(["desktop.main_started", "daex_dir.moved"]);

    // 2. Active write with open stream: stream closes before fn runs, folder renames cleanly.
    resetMachineMainLoggerForTests();
    const rootB = tempHome();
    const legacyB = path.join(rootB, ".ade");
    const currentB = path.join(rootB, ".daex");
    fs.mkdirSync(legacyB, { recursive: true });
    process.env.ADE_HOME = legacyB;
    const createWriteStream = vi.spyOn(fs, "createWriteStream");

    const logger = getMachineMainLogger();
    // 500 lines hits FLUSH_BATCH_SIZE synchronously and opens the WriteStream without waiting on a timer.
    for (let index = 0; index < 500; index += 1) {
      logger.info(index === 0 ? "before.move" : "batch.filler", { index });
    }
    await vi.waitFor(() => expect(createWriteStream).toHaveBeenCalledTimes(1));
    const openedStream = createWriteStream.mock.results[0]!.value as fs.WriteStream;
    await vi.waitFor(() => expect(fs.existsSync(path.join(legacyB, "runtime", "desktop-main.jsonl"))).toBe(true));

    await withMachineMainLoggerSuspended(async () => {
      expect(openedStream.closed).toBe(true);
      fs.renameSync(legacyB, currentB);
      process.env.ADE_HOME = currentB;
      forgetResolvedAdeDirs();
      logger.info("during.move");
    });
    logger.info("after.move");
    flushMachineMainLog();

    const eventsB = fs.readFileSync(path.join(currentB, "runtime", "desktop-main.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).event as string);
    expect(eventsB.filter((event) => event === "before.move")).toHaveLength(1);
    expect(eventsB.filter((event) => event === "during.move")).toHaveLength(1);
    expect(eventsB.filter((event) => event === "after.move")).toHaveLength(1);
    expect(eventsB.slice(-2)).toEqual(["during.move", "after.move"]);
  });
});

describe("rotation", () => {
  async function waitUntil(predicate: () => boolean, label: string): Promise<void> {
    for (let attempt = 0; attempt < 5_000; attempt += 1) {
      try {
        if (predicate()) return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    throw new Error(`timed out waiting for ${label}`);
  }

  // Bounded by the shared file logger's scheme, the same one that bounds
  // brain.jsonl: at the cap the live file is renamed to `.1.jsonl`. A log that
  // exists from process start on every launch may not grow without limit.
  it("rotates to desktop-main.1.jsonl at the size cap", async () => {
    const adeHome = path.join(tempHome(), ".ade");
    const logger = createMachineMainLogger({
      env: { ADE_HOME: adeHome },
      fileLogger: {
        maxFileBytes: 512,
        rotationCheckWriteInterval: 1,
        flushIntervalMs: 1,
        flushBatchSize: 1,
      },
    });
    const logPath = machineMainLogPath({ ADE_HOME: adeHome });
    const rotatedPath = path.join(path.dirname(logPath), "desktop-main.1.jsonl");

    // Rotation is async (stream close + write). Queue enough bytes, then wait
    // on the renamed file — CI lost a fixed 40×2ms sleep before the first flush.
    for (let index = 0; index < 200; index += 1) {
      logger.info("desktop.main_started", { index, padding: "x".repeat(64) });
      if (fs.existsSync(rotatedPath)) break;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    await waitUntil(() => fs.existsSync(rotatedPath), "desktop-main.1.jsonl rotation");
    // renameSync unlinks the live path; wait until a post-rotation flush has
    // recreated it under the cap (ENOENT during that window is ignored).
    await waitUntil(() => fs.existsSync(logPath) && fs.statSync(logPath).size <= 512, "capped live desktop-main.jsonl");
  });
});
