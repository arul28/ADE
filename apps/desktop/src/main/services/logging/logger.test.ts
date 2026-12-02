import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFileLogger } from "./logger";

const ORIGINAL_VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL;
const ORIGINAL_ADE_STDIO_TRANSPORT = process.env.ADE_STDIO_TRANSPORT;
const ORIGINAL_IS_TTY_DESCRIPTOR = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");

function restoreStdoutIsTty() {
  if (ORIGINAL_IS_TTY_DESCRIPTOR) {
    Object.defineProperty(process.stdout, "isTTY", ORIGINAL_IS_TTY_DESCRIPTOR);
    return;
  }
  delete (process.stdout as { isTTY?: boolean }).isTTY;
}

function setStdoutIsTty(value: boolean) {
  Object.defineProperty(process.stdout, "isTTY", {
    configurable: true,
    enumerable: ORIGINAL_IS_TTY_DESCRIPTOR?.enumerable ?? true,
    writable: true,
    value,
  });
}

describe("createFileLogger", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    if (ORIGINAL_VITE_DEV_SERVER_URL === undefined) {
      delete process.env.VITE_DEV_SERVER_URL;
    } else {
      process.env.VITE_DEV_SERVER_URL = ORIGINAL_VITE_DEV_SERVER_URL;
    }
    if (ORIGINAL_ADE_STDIO_TRANSPORT === undefined) {
      delete process.env.ADE_STDIO_TRANSPORT;
    } else {
      process.env.ADE_STDIO_TRANSPORT = ORIGINAL_ADE_STDIO_TRANSPORT;
    }
    restoreStdoutIsTty();
  });

  it("does not mirror info logs to stdout when stdio transport is active", () => {
    process.env.VITE_DEV_SERVER_URL = "http://localhost:5173";
    process.env.ADE_STDIO_TRANSPORT = "1";
    setStdoutIsTty(true);
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const logPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ade-logger-")), "test.log");

    createFileLogger(logPath).info("coordinator.spawn_worker", { workerId: "worker-1" });

    expect(consoleSpy).not.toHaveBeenCalled();
  });

  it("does not mirror info logs to stdout when stdout is not a tty", () => {
    process.env.VITE_DEV_SERVER_URL = "http://localhost:5173";
    delete process.env.ADE_STDIO_TRANSPORT;
    setStdoutIsTty(false);
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const logPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ade-logger-")), "test.log");

    createFileLogger(logPath).info("coordinator.spawn_worker", { workerId: "worker-1" });

    expect(consoleSpy).not.toHaveBeenCalled();
  });

  // Callers on their way to app.exit() rely on this: the normal batched write
  // never lands, so without a synchronous drain the records that explain the
  // exit are lost.
  it("writes queued lines to disk synchronously on flushSync", () => {
    const logPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ade-logger-")), "test.log");
    const logger = createFileLogger(logPath);

    logger.error("autoUpdate.quit_escalated", { blockedMs: 300_000 });
    logger.flushSync?.();

    const written = fs.readFileSync(logPath, "utf8").trim().split("\n");
    expect(written).toHaveLength(1);
    expect(JSON.parse(written[0])).toMatchObject({
      level: "error",
      event: "autoUpdate.quit_escalated",
      meta: { blockedMs: 300_000 },
    });
  });

  // Regression: JSON.stringify wrote an Error as `{}`, so an error logged
  // under `error` reached disk with no message and no stack.
  it("writes an Error in meta with its message and stack", () => {
    const logPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ade-logger-")), "test.log");
    const logger = createFileLogger(logPath);
    const error = new Error("project database is locked");

    logger.error("project.open.failed", { error });
    logger.flushSync?.();

    const [line] = fs.readFileSync(logPath, "utf8").trim().split("\n");
    expect(JSON.parse(line).meta.error).toMatchObject({
      name: "Error",
      message: "project database is locked",
      stack: error.stack,
    });
  });

  // Regression: a line landing exactly on the batch limit makes scheduleFlush
  // call flush() synchronously, which splices the batch out before its first
  // await. Draining only the queue would then write nothing and the app.exit()
  // that follows would lose the record flushSync exists to preserve.
  it("drains a batch already handed to an in-flight flush", () => {
    const logPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ade-logger-")), "test.log");
    const logger = createFileLogger(logPath, { flushBatchSize: 2 });

    logger.info("first.event");
    // Hits flushBatchSize, so flush() runs synchronously up to its first await
    // and the batch is no longer in queuedLines.
    logger.error("autoUpdate.quit_escalated", { blockedMs: 300_000 });
    logger.flushSync?.();

    const written = fs.readFileSync(logPath, "utf8");
    expect(written).toContain("autoUpdate.quit_escalated");
    expect(written).toContain("first.event");
  });

  // A project moved to another drive leaves its old folder behind; a logger
  // still holding the file there keeps the old copy's space and handles
  // until ADE exits, and keeps writing into it.
  it("lets go of its file once idle and writes the next line where the path now points", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-logger-"));
    const logPath = path.join(dir, "logs", "test.log");
    const createWriteStream = vi.spyOn(fs, "createWriteStream");
    const logger = createFileLogger(logPath, { flushIntervalMs: 1, idleCloseMs: 1 });

    logger.info("before.move");
    await vi.waitFor(() => expect(createWriteStream).toHaveBeenCalledTimes(1));
    const first = createWriteStream.mock.results[0]!.value as fs.WriteStream;
    await vi.waitFor(() => expect(first.closed).toBe(true));

    fs.renameSync(path.join(dir, "logs"), path.join(dir, "logs-old"));
    fs.mkdirSync(path.join(dir, "logs"));
    logger.info("after.move");
    await vi.waitFor(() => expect(fs.existsSync(logPath) && fs.readFileSync(logPath, "utf8")).toContain("after.move"));
    expect(fs.readFileSync(path.join(dir, "logs-old", "test.log"), "utf8")).not.toContain("after.move");
  });

  it("is a no-op on flushSync with nothing queued", () => {
    const logPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ade-logger-")), "test.log");
    const logger = createFileLogger(logPath);

    logger.flushSync?.();
    logger.flushSync?.();

    expect(fs.existsSync(logPath)).toBe(false);
  });

  // Windows: antivirus, an editor or `tail` holding the active log makes its
  // rename fail with EPERM/EBUSY. Rotation used to delete `.1` first and then
  // drop the batch, and every later flush failed the same way.
  describe("rotation while the active log is locked", () => {
    const locked = (code: string) => Object.assign(new Error(code), { code });

    function setup(rotationRetryBackoffMs: number) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-logger-"));
      const logPath = path.join(dir, "test.log");
      const rotatedPath = path.join(dir, "test.1.log");
      fs.writeFileSync(rotatedPath, "older history\n");
      fs.writeFileSync(logPath, `${"x".repeat(300)}\n`);
      const logger = createFileLogger(logPath, {
        maxFileBytes: 200,
        flushIntervalMs: 1,
        rotationCheckWriteInterval: 1,
        rotationRetryBackoffMs,
      });
      return { dir, logPath, rotatedPath, logger };
    }

    it("keeps `.1` and writes the batch when the log cannot be moved, then rotates once the lock clears", async () => {
      const { dir, logPath, rotatedPath, logger } = setup(0);
      const realRename = fs.renameSync;
      let lockHeld = true;
      vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
        if (lockHeld && from === logPath) throw locked("EPERM");
        realRename(from, to);
      });
      const realTruncate = fs.truncateSync;
      vi.spyOn(fs, "truncateSync").mockImplementation((file, len) => {
        if (lockHeld && file === logPath) throw locked("EBUSY");
        realTruncate(file, len);
      });

      logger.info("while.locked");
      await vi.waitFor(() => expect(fs.readFileSync(logPath, "utf8")).toContain("while.locked"));
      expect(fs.readFileSync(logPath, "utf8")).toContain("x".repeat(300));
      expect(fs.readFileSync(rotatedPath, "utf8")).toBe("older history\n");
      expect(fs.readdirSync(dir).sort()).toEqual(["test.1.log", "test.log"]);

      lockHeld = false;
      logger.info("after.unlock");
      await vi.waitFor(() => expect(fs.readFileSync(logPath, "utf8")).toContain("after.unlock"));
      expect(fs.readFileSync(logPath, "utf8")).not.toContain("while.locked");
      expect(fs.readFileSync(rotatedPath, "utf8")).toContain("while.locked");
      expect(fs.readdirSync(dir).sort()).toEqual(["test.1.log", "test.log"]);
    });

    it("does not retry a locked rotation on every flush", async () => {
      const { logPath, logger } = setup(60_000);
      const rename = vi.spyOn(fs, "renameSync").mockImplementation(() => {
        throw locked("EBUSY");
      });
      vi.spyOn(fs, "copyFileSync").mockImplementation(() => {
        throw locked("EBUSY");
      });

      logger.info("first.locked");
      await vi.waitFor(() => expect(fs.readFileSync(logPath, "utf8")).toContain("first.locked"));
      const attempts = rename.mock.calls.length;
      logger.info("second.locked");
      await vi.waitFor(() => expect(fs.readFileSync(logPath, "utf8")).toContain("second.locked"));
      expect(rename.mock.calls.length).toBe(attempts);
    });

    it("rotates by copy and truncate when only the rename is refused", async () => {
      const { dir, logPath, rotatedPath, logger } = setup(0);
      const realRename = fs.renameSync;
      vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
        if (from === logPath) throw locked("EPERM");
        realRename(from, to);
      });

      logger.info("after.rotation");
      await vi.waitFor(() => expect(fs.readFileSync(logPath, "utf8")).toContain("after.rotation"));
      expect(fs.readFileSync(logPath, "utf8")).not.toContain("x".repeat(300));
      expect(fs.readFileSync(rotatedPath, "utf8")).toContain("x".repeat(300));
      expect(fs.readdirSync(dir).sort()).toEqual(["test.1.log", "test.log"]);
    });
  });
});
