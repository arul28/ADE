import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCliPlan, parseCliArgs } from "./cli";
import { commandStartsComputer, createMachineRemoteConnection } from "./cliMachineTargeting";
import type { GlobalOptions } from "./cli";

/**
 * A request sent to another machine through this machine's brain. The brain is
 * the process boundary: a socket server that answers `machines.call` as the
 * other machine would.
 */

let dir: string;
let server: net.Server | null = null;
const savedHome = process.env.ADE_HOME;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-machine-targeting-"));
  process.env.ADE_HOME = path.join(dir, "home");
});

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = null;
  if (savedHome === undefined) delete process.env.ADE_HOME;
  else process.env.ADE_HOME = savedHome;
  fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * A brain whose other machine has these lanes; records every chat it creates
 * there, and every call's wake ask. `hold` keeps an action's answer back until
 * it settles (a sleeping computer starting first).
 */
async function startBrain(lanesThere: Array<{ id: string; laneType: string }>, hold?: Promise<void>) {
  const created: Array<Record<string, unknown>> = [];
  const calls: Array<{ name: string; wake: unknown }> = [];
  // Windows serves a named pipe, never a socket file.
  const socketPath = process.platform === "win32"
    ? `\\\\.\\pipe\\${path.basename(dir)}`
    : path.join(dir, "b.sock");
  const answer = async (method: string, params: Record<string, any>): Promise<unknown> => {
    if (method === "ade/initialize") return { serverInfo: { name: "test" }, capabilities: {}, runtimeInfo: { defaultRole: "cto" } };
    if (method !== "machines.call") return {};
    const request = params.request?.params ?? {};
    calls.push({ name: String(request.name), wake: params.wake });
    if (hold && request.name === "run_ade_action") await hold;
    if (request.name === "list_lanes") return { machine: { name: "Box" }, result: { structuredContent: { lanes: lanesThere } } };
    if (request.name === "run_ade_action" && request.arguments?.action === "createSession") {
      created.push(request.arguments.args);
      return { machine: { name: "Box" }, result: { structuredContent: { id: "chat-there" } } };
    }
    return { machine: { name: "Box" }, result: {} };
  };
  server = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk;
      for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        const message = JSON.parse(line) as { id?: number; method: string; params?: Record<string, unknown> };
        if (message.id === undefined) continue;
        void answer(message.method, message.params ?? {}).then((result) => {
          if (!socket.destroyed) socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result })}\n`);
        });
      }
    });
  });
  await new Promise<void>((resolve) => server!.listen(socketPath, resolve));
  const options = parseCliArgs(["--socket", socketPath, "chat", "create"]).options;
  return { created, calls, options };
}

const createChat = (args: Record<string, unknown>) => ({
  name: "run_ade_action",
  arguments: { domain: "chat", action: "createSession", args: { provider: "codex", ...args } },
});

describe("a chat created on another machine", () => {
  it.each([
    ["names no lane: the project's primary lane there", {}, "lane-primary-there"],
    ["names a lane: that lane", { laneId: "lane-named" }, "lane-named"],
  ])("%s", async (_label, laneArgs, expectedLane) => {
    const brain = await startBrain([
      { id: "lane-feature-there", laneType: "worktree" },
      { id: "lane-primary-there", laneType: "primary" },
    ]);
    const connection = await createMachineRemoteConnection(brain.options, "Box");
    try {
      await connection.request("ade/actions/call", createChat(laneArgs));
    } finally {
      connection.close();
    }
    expect(brain.created).toEqual([expect.objectContaining({ laneId: expectedLane })]);
  });

  it("is refused, naming the way forward, when the project there has no primary lane", async () => {
    const brain = await startBrain([{ id: "lane-feature-there", laneType: "worktree" }]);
    const connection = await createMachineRemoteConnection(brain.options, "Box");
    try {
      await expect(connection.request("ade/actions/call", createChat({}))).rejects.toThrow(/--lane <lane there>/);
    } finally {
      connection.close();
    }
    expect(brain.created).toEqual([]);
  });
});

// A sleeping cloud computer starts only for work asked of it. A command that does work there
// starts it for its lookups too (the lane a chat create starts in), or the lookup would fail it.
describe("a --machine command's calls to a sleeping cloud computer", () => {
  it.each<[string, string[], boolean]>([
    ["daex chat create does work there", ["chat", "create", "--provider", "codex", "--model", "gpt-5"], true],
    ["daex lanes create --from reads the defaults first, for work", ["lanes", "create", "feature", "--from", "lane-1"], true],
    // The write is built from the read before it: judged by the call it names, never by a build that has no answer yet.
    ["daex drafts update --in reads the draft first, for work", ["drafts", "update", "draft-1", "--in", "30m"], true],
    ["daex github issue comment reads the repository first, for work", ["github", "issue", "comment", "12", "--body", "done"], true],
    ["daex github issue view only reads, its call built the same way", ["github", "issue", "view", "12"], false],
    ["daex chat list only reads", ["chat", "list"], false],
    ["daex lanes list only reads", ["lanes", "list"], false],
  ])("%s", async (_label, argv, starts) => {
    const plan = buildCliPlan(argv, parseCliArgs(argv).options);
    expect(plan.kind).toBe("execute");
    expect(await commandStartsComputer(plan.kind === "execute" ? plan.steps : [])).toBe(starts);
  });

  it.each<[string, Partial<GlobalOptions>, unknown]>([
    ["a command that does work there asks for its lane lookup too", { machineCommandWakes: true }, true],
    ["a lone call leaves it to the brain, which starts it for work only", {}, undefined],
    ["--no-wake keeps it asleep for both", { machineNoWake: true }, false],
  ])("%s", async (_label, flags, wake) => {
    const brain = await startBrain([{ id: "lane-primary-there", laneType: "primary" }]);
    const connection = await createMachineRemoteConnection({ ...brain.options, ...flags }, "Box");
    try {
      await connection.request("ade/actions/call", createChat({}));
    } finally {
      connection.close();
    }
    expect(brain.calls).toEqual([{ name: "list_lanes", wake }, { name: "run_ade_action", wake }]);
  });

  // The brain may spend a Mac's start (6 minutes) before the command even runs: the CLI
  // waits that long on top of the command's own budget (`--timeout-ms 30000`) for work,
  // and keeps a read's own budget.
  it.each<[string, Record<string, unknown>, boolean]>([
    ["work outlasts a Mac's start", createChat({ laneId: "lane-named" }), true],
    ["a read, which never starts one, keeps its own budget", { name: "run_ade_action", arguments: { domain: "chat", action: "listSessions", args: {} } }, false],
  ])("the wait for an answer: %s", async (_label, request, answers) => {
    let release!: () => void;
    const brain = await startBrain([], new Promise<void>((resolve) => { release = resolve; }));
    const connection = await createMachineRemoteConnection({ ...brain.options, timeoutMs: 30_000 }, "Box");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let outcome: "answered" | Error | null = null;
      void connection.request("ade/actions/call", request).then(() => { outcome = "answered"; }, (error: Error) => { outcome = error; });
      while (brain.calls.length === 0) await new Promise((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(6 * 60_000 + 30_000);
      release();
      while (outcome === null) await new Promise((resolve) => setImmediate(resolve));
      if (answers) expect(outcome).toBe("answered");
      else expect(outcome).toBeInstanceOf(Error);
    } finally {
      vi.useRealTimers();
      connection.close();
    }
  });
});
