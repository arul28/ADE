import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAntigravityBackgroundWork } from "./antigravityChildWork";

// A static `node:sqlite` import is rewritten by the test bundler into a missing
// `sqlite` URL; load it at runtime, as readOnlySqlite.ts does.
type TestDatabase = {
  exec: (sql: string) => void;
  prepare: (sql: string) => { run: (...args: unknown[]) => unknown };
  close: () => void;
};
const requireForTest = createRequire(path.join(process.cwd(), "antigravity-child-work-test.cjs"));
const { DatabaseSync } = requireForTest("node:sqlite") as {
  DatabaseSync: new (dbPath: string) => TestDatabase;
};

const RUNNING = 2;
const DONE = 3;
const RUN_COMMAND = 132;

/** A length-delimited protobuf field. */
function field(number: number, body: Uint8Array): Uint8Array {
  const varint = (value: number) => {
    const out: number[] = [];
    while (value >= 0x80) {
      out.push((value & 0x7f) | 0x80);
      value >>>= 7;
    }
    out.push(value);
    return out;
  };
  return Uint8Array.from([...varint((number << 3) | 2), ...varint(body.length), ...body]);
}

const utf8 = (value: string) => new TextEncoder().encode(value);

/** A tool step's payload: field 5 → field 4 → {1 id, 2 name, 3 args}, as agy writes it. */
function toolPayload(id: string, name: string, args: object): Uint8Array {
  const call = Uint8Array.from([...field(1, utf8(id)), ...field(2, utf8(name)), ...field(3, utf8(JSON.stringify(args)))]);
  return field(5, field(4, call));
}

let dir = "";
let db: TestDatabase | null = null;
let disposeWork: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  disposeWork?.();
  disposeWork = null;
  db?.close();
  db = null;
  vi.useRealTimers();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = "";
});

/** A turn that leaves a daemon `run_command` running (agy 1.5.19: status 2 after the turn ends). */
function turnWithDaemonCommand() {
  const sessionId = crypto.randomUUID();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-agy-child-work-"));
  fs.mkdirSync(path.join(dir, "conversations"));
  const file = path.join(dir, "conversations", `${sessionId}.db`);
  const log = new DatabaseSync(file);
  db = log;
  log.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB)");
  const insert = (idx: number, type: number, status: number, payload: Uint8Array) =>
    log.prepare("INSERT INTO steps (idx, step_type, status, step_payload) VALUES (?, ?, ?, ?)").run(idx, type, status, payload);
  insert(0, 14, DONE, utf8("earlier turn"));

  const work = createAntigravityBackgroundWork({ sessionId, emit: () => {}, cliDir: dir });
  disposeWork = () => work.dispose();
  work.turnStarting();
  insert(1, RUN_COMMAND, RUNNING, toolPayload("call-1", "run_command", { CommandLine: "sleep 40 && echo bg-done" }));
  work.turnEnded();

  const finishCommand = () => {
    log.prepare("UPDATE steps SET status = ? WHERE idx = 1").run(DONE);
    // A distinct mtime, so the change is seen whatever the file system's clock resolution.
    const at = new Date(Date.now() + 1_000);
    fs.utimesSync(file, at, at);
  };
  return { work, finishCommand };
}

describe("antigravityChildWork", () => {
  it("keeps a chat whose daemon command still runs attached past the idle window, and lets it go when the command ends", () => {
    const { work, finishCommand } = turnWithDaemonCommand();

    // Past the chat sweep's 3-minute idle window.
    vi.advanceTimersByTime(4 * 60_000);
    expect(work.hasOpenWork()).toBe(true);
    expect(work.runningCount()).toBe(1);

    finishCommand();
    vi.advanceTimersByTime(4_000);
    expect(work.hasOpenWork()).toBe(false);
    expect(work.runningCount()).toBe(0);
  });

  it("lets a command that never ends go after the stale bound", () => {
    const { work } = turnWithDaemonCommand();

    vi.advanceTimersByTime(2 * 60 * 60_000);
    expect(work.hasOpenWork()).toBe(true);

    vi.advanceTimersByTime(60 * 60_000 + 10_000);
    expect(work.hasOpenWork()).toBe(false);
  });
});
