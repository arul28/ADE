import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AcpBackgroundEvent } from "../acpHostTypes";
import { createAntigravityBackgroundWork } from "./antigravityChildWork";
import { readAntigravitySubagentTranscript } from "./antigravitySubagentTranscript";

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
const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((part) => [...part]));

/** A tool call: {1 id, 2 name, 3 args JSON}. */
function callBytes(id: string, name: string, args: object): Uint8Array {
  return join(field(1, utf8(id)), field(2, utf8(name)), field(3, utf8(JSON.stringify(args))));
}

/** A reply step (15): field 20 → {1 text, 3 thinking, 7 tool calls}. */
function replyPayload(text: string, thinking = "", calls: Uint8Array[] = []): Uint8Array {
  return field(20, join(field(1, utf8(text)), ...(thinking ? [field(3, utf8(thinking))] : []), ...calls.map((call) => field(7, call))));
}

/** A message from another conversation (101): 114.2.1 title, 114.2.10.1 content, 114.4.3 sender. */
function messagePayload(senderId: string, content: string): Uint8Array {
  return field(114, join(field(2, join(field(1, utf8("Message")), field(10, field(1, utf8(content))))), field(4, field(3, utf8(senderId)))));
}

/** A tool step with its result at 140.2.1, which agy opens with two time lines. */
function toolResultPayload(id: string, name: string, args: object, result: string): Uint8Array {
  return join(field(5, field(4, callBytes(id, name, args))), field(140, field(2, field(1, utf8(`Created At: 1\nCompleted At: 2\n${result}`)))));
}

const MESSAGE = 101;
const REPLY = 15;
const VIEW_FILE = 8;

/** A tool step's payload: field 5 → field 4 → {1 id, 2 name, 3 args}, as agy writes it. */
function toolPayload(id: string, name: string, args: object): Uint8Array {
  const call = Uint8Array.from([...field(1, utf8(id)), ...field(2, utf8(name)), ...field(3, utf8(JSON.stringify(args)))]);
  return field(5, field(4, call));
}

let dir = "";
let db: TestDatabase | null = null;
const extraDbs: TestDatabase[] = [];
let disposeWork: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  disposeWork?.();
  disposeWork = null;
  for (const extra of extraDbs.splice(0)) extra.close();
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

  it("keeps a child's card open until its closing reply lands after it reported back", () => {
    const sessionId = crypto.randomUUID();
    const childId = crypto.randomUUID();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-agy-child-work-"));
    fs.mkdirSync(path.join(dir, "conversations"));
    const parent = openLog(path.join(dir, "conversations", `${sessionId}.db`));
    const child = openLog(path.join(dir, "conversations", `${childId}.db`));
    child.insert(0, MESSAGE, DONE, messagePayload(sessionId, "Count the files"));
    child.insert(1, REPLY, DONE, replyPayload("", "", [callBytes("c1", "send_message", { Message: "42 files" })]));

    const events: AcpBackgroundEvent[] = [];
    const work = createAntigravityBackgroundWork({ sessionId, emit: (batch) => events.push(...batch), cliDir: dir });
    disposeWork = () => work.dispose();
    work.turnStarting();
    parent.insert(0, RUN_COMMAND, DONE, toolResultPayload("launch-1", "invoke_subagent", { Role: "Counter" }, `{"conversationId": "${childId}"}`));
    parent.insert(1, MESSAGE, DONE, messagePayload(childId, "42 files"));
    work.turnEnded();

    expect(events.map((event) => event.kind)).toEqual(["subagent_started"]);
    expect(work.hasOpenWork()).toBe(true);

    // agy settles the send and writes the child's closing reply just after.
    child.insert(2, REPLY, DONE, replyPayload("I counted 42 files."));
    child.touch();
    vi.advanceTimersByTime(2_000);
    expect(events.at(-1)).toMatchObject({ kind: "subagent_result", taskId: childId, status: "completed", summary: "42 files" });
    expect(work.hasOpenWork()).toBe(false);
  });

  it("projects a child's thinking, replies and tools from its log, running and finished", async () => {
    const childId = crypto.randomUUID();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-agy-child-work-"));
    fs.mkdirSync(path.join(dir, "conversations"));
    const child = openLog(path.join(dir, "conversations", `${childId}.db`));
    child.insert(0, MESSAGE, DONE, messagePayload("parent-id", "Read the README"));
    child.insert(1, REPLY, DONE, replyPayload("Reading it now.", "The task is a read.", [callBytes("c1", "view_file", { AbsolutePath: "/repo/README.md" })]));
    child.insert(2, VIEW_FILE, DONE, toolResultPayload("c1", "view_file", { AbsolutePath: "/repo/README.md" }, "# Title"));
    child.insert(3, RUN_COMMAND, RUNNING, toolResultPayload("c2", "run_command", { CommandLine: "ls" }, ""));

    const read = async () => (await readAntigravitySubagentTranscript(childId, dir)).map((row) => row.message as Record<string, unknown>);
    expect(await read()).toEqual([
      { type: "user_message", text: "Read the README", messageId: `${childId}:0` },
      { type: "reasoning", text: "The task is a read.", itemId: `${childId}:1:thinking` },
      { type: "text", text: "Reading it now.", messageId: `${childId}:1:text` },
      { type: "tool_call", tool: "view_file", args: { AbsolutePath: "/repo/README.md" }, itemId: "c1" },
      { type: "tool_result", tool: "view_file", result: "# Title", itemId: "c1", status: "completed" },
      // Still running: the call only, no result yet.
      { type: "tool_call", tool: "run_command", args: { CommandLine: "ls" }, itemId: "c2" },
    ]);

    // The child finishes: the command's step settles in place and its last reply lands.
    child.db.prepare("UPDATE steps SET status = ?, step_payload = ? WHERE idx = 3")
      .run(DONE, toolResultPayload("c2", "run_command", { CommandLine: "ls" }, "README.md"));
    child.insert(4, REPLY, DONE, replyPayload("The README has one heading."));
    expect((await read()).slice(5)).toEqual([
      { type: "tool_call", tool: "run_command", args: { CommandLine: "ls" }, itemId: "c2" },
      { type: "tool_result", tool: "run_command", result: "README.md", itemId: "c2", status: "completed" },
      { type: "text", text: "The README has one heading.", messageId: `${childId}:4:text` },
    ]);
  });

  it("serves no transcript for a conversation that is not a subagent's", async () => {
    const conversationId = crypto.randomUUID();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-agy-child-work-"));
    fs.mkdirSync(path.join(dir, "conversations"));
    const log = openLog(path.join(dir, "conversations", `${conversationId}.db`));
    log.insert(0, 14, DONE, field(19, field(2, utf8("a top-level chat"))));
    log.insert(1, REPLY, DONE, replyPayload("private reply"));
    expect(await readAntigravitySubagentTranscript(conversationId, dir)).toEqual([]);
    expect(await readAntigravitySubagentTranscript("../escape", dir)).toEqual([]);
  });
});

/** A conversation log in the test's folder, closed after the test. */
function openLog(file: string) {
  const log = new DatabaseSync(file);
  extraDbs.push(log);
  log.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB)");
  return {
    db: log,
    insert: (idx: number, type: number, status: number, payload: Uint8Array) =>
      log.prepare("INSERT INTO steps (idx, step_type, status, step_payload) VALUES (?, ?, ?, ?)").run(idx, type, status, payload),
    touch: () => {
      // A distinct mtime, so the change is seen whatever the file system's clock resolution.
      const at = new Date(Date.now() + 1_000);
      fs.utimesSync(file, at, at);
    },
  };
}
