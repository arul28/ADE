import { describe, expect, it, vi } from "vitest";
import {
  describeRuntimeRpcCall,
  RuntimeRpcClient,
  summarizeRemoteRuntimeStderr,
  type RuntimeRpcTransport,
  type RuntimeRpcTransportCloseInfo,
} from "./runtimeRpcClient";
import { expectedErrorKind } from "../../../shared/expectedError";
import { LATE_TIMER_GRACE_MS } from "../../../shared/deadlineTimer";
import {
  REQUEST_STATUS_METHOD,
  RUNNING_REQUEST_MAX_EXTENSION_MS,
  RUNNING_REQUEST_RECHECK_MS,
} from "../../../shared/runningRequests";
import { startJsonRpcServer, type JsonRpcHandler } from "../../../../../ade-cli/src/jsonrpc";

class MockTransport implements RuntimeRpcTransport {
  readonly writes: string[] = [];
  private readonly dataCallbacks = new Set<(chunk: Buffer) => void>();
  private readonly closeCallbacks = new Set<(info?: RuntimeRpcTransportCloseInfo) => void>();
  private readonly errorCallbacks = new Set<(error: Error) => void>();
  writeError: Error | null = null;
  closed = false;

  onData(callback: (chunk: Buffer) => void): void {
    this.dataCallbacks.add(callback);
  }

  onClose(callback: (info?: RuntimeRpcTransportCloseInfo) => void): void {
    this.closeCallbacks.add(callback);
  }

  onError(callback: (error: Error) => void): void {
    this.errorCallbacks.add(callback);
  }

  write(data: string): void {
    if (this.writeError) throw this.writeError;
    this.writes.push(data);
  }

  close(): void {
    this.closed = true;
    this.emitClose();
  }

  emitData(message: unknown): void {
    const chunk = typeof message === "string" ? message : `${JSON.stringify(message)}\n`;
    for (const callback of this.dataCallbacks) {
      callback(Buffer.from(chunk, "utf8"));
    }
  }

  /** One raw read from the socket, which can end anywhere in the byte stream. */
  emitBytes(chunk: Buffer): void {
    for (const callback of this.dataCallbacks) callback(chunk);
  }

  emitClose(info?: RuntimeRpcTransportCloseInfo): void {
    for (const callback of this.closeCallbacks) {
      callback(info);
    }
  }

  emitError(error: Error): void {
    for (const callback of this.errorCallbacks) {
      callback(error);
    }
  }
}

function requestId(write: string): number {
  const parsed = JSON.parse(write.trim()) as { id?: unknown };
  if (typeof parsed.id !== "number") throw new Error("Expected numeric JSON-RPC id.");
  return parsed.id;
}

describe("RuntimeRpcClient", () => {
  it("initializes with the desktop caller identity and no bridge secret", async () => {
    const transport = new MockTransport();
    const client = new RuntimeRpcClient(transport);

    const pending = client.initialize("ade-desktop-local", "1.2.3");
    const request = JSON.parse(transport.writes[0]!.trim()) as {
      id: number;
      params: Record<string, unknown>;
    };
    expect(request.params).toMatchObject({
      clientInfo: { name: "ade-desktop-local", version: "1.2.3" },
      identity: { role: "cto", callerId: expect.any(String) },
    });
    expect(request.params).not.toHaveProperty("desktopBridgeAuthToken");
    transport.emitData({ jsonrpc: "2.0", id: request.id, result: { ok: true } });
    await expect(pending).resolves.toEqual({ ok: true });
  });

  it("resolves calls from JSON-RPC responses", async () => {
    const transport = new MockTransport();
    const client = new RuntimeRpcClient(transport);

    const pending = client.call("projects.list", {});
    transport.emitData({ jsonrpc: "2.0", id: requestId(transport.writes[0]!), result: ["project"] });

    await expect(pending).resolves.toEqual(["project"]);
  });

  it("decodes a reply whose multi-byte characters are cut by the read boundaries", async () => {
    const transport = new MockTransport();
    const client = new RuntimeRpcClient(transport);
    const text = "✓ 3 tests passed — 日本語 🙂";

    const pending = client.call("chat/history", {});
    const reply = Buffer.from(
      `${JSON.stringify({ jsonrpc: "2.0", id: requestId(transport.writes[0]!), result: { text } })}\n`,
      "utf8",
    );
    // Every character of the text above is two to four bytes, so one byte per
    // read cuts each of them.
    for (let offset = 0; offset < reply.length; offset += 1) {
      transport.emitBytes(reply.subarray(offset, offset + 1));
    }

    const result = (await pending) as { text: string };
    expect(result.text).toBe(text);
    expect(result.text).not.toContain("\uFFFD");
    expect(Buffer.from(result.text, "utf8").length).toBe(Buffer.from(text, "utf8").length);
  });

  it("rejects pending and future calls when the transport closes", async () => {
    const transport = new MockTransport();
    const client = new RuntimeRpcClient(transport);

    const first = client.call("projects.list", {});
    const second = client.call("runtime/info", {});
    const firstAssertion = expect(first).rejects.toThrow("Remote DAEX service connection closed.");
    const secondAssertion = expect(second).rejects.toThrow("Remote DAEX service connection closed.");
    transport.emitClose();

    await firstAssertion;
    await secondAssertion;
    await expect(client.call("projects.list", {})).rejects.toThrow("Remote DAEX service connection closed.");
  });

  it("includes bounded SSH process details when the runtime helper exits", async () => {
    const transport = new MockTransport();
    const client = new RuntimeRpcClient(transport);
    const pending = client.call("projects.list", {});

    transport.emitClose({
      exitCode: 1,
      signal: "TERM",
      stderr: "ADE beta brain socket was not available",
    });

    await expect(pending).rejects.toThrow(
      /exit code 1, signal TERM, stderr: ADE beta brain socket was not available/i,
    );
  });

  it("rejects pending calls and notifies disconnect listeners when the transport errors", async () => {
    const transport = new MockTransport();
    const client = new RuntimeRpcClient(transport);
    const onDisconnect = vi.fn();
    client.onDisconnect(onDisconnect);

    const pending = client.call("projects.list", {});
    transport.emitError(new Error("ECONNRESET"));
    transport.emitClose();

    await expect(pending).rejects.toThrow("Remote DAEX service connection failed: ECONNRESET");
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(onDisconnect.mock.calls[0]?.[0]).toMatchObject({
      message: "Remote DAEX service connection failed: ECONNRESET",
    });
  });

  it("includes the failed method, JSON-RPC code, and details in remote errors", async () => {
    const transport = new MockTransport();
    const client = new RuntimeRpcClient(transport);

    const pending = client.call("projects.create", { name: "ADE" });
    transport.emitData({
      jsonrpc: "2.0",
      id: requestId(transport.writes[0]!),
      error: {
        code: -32601,
        message: "Method not found",
        data: { method: "projects.create" },
      },
    });

    await expect(pending).rejects.toThrow(
      'Remote DAEX service method projects.create failed (code -32601): Method not found Details: {"method":"projects.create"}',
    );
  });

  it("keeps the brain's expected mark on the error it rebuilds from a reply", async () => {
    // The brain marks an answer (a missing branch, a closed tab) as expected;
    // the desktop rebuilds the error from the reply's text, so the mark must
    // ride the reply or the desktop reports the answer as an ADE fault.
    const transport = new MockTransport();
    const client = new RuntimeRpcClient(transport);

    const answer = client.call("ade/actions/call", {});
    const fault = client.call("ade/actions/call", {});
    transport.emitData({
      jsonrpc: "2.0",
      id: requestId(transport.writes[0]!),
      error: { code: -32603, message: "Branch 'x' not found locally or on any remote", expected: "user" },
    });
    transport.emitData({
      jsonrpc: "2.0",
      id: requestId(transport.writes[1]!),
      error: { code: -32603, message: "watcher exploded", expected: "not-a-kind" },
    });

    const answerError = await answer.catch((error: unknown) => error);
    const faultError = await fault.catch((error: unknown) => error);
    expect((answerError as Error).message).toContain("Branch 'x' not found locally or on any remote");
    expect(expectedErrorKind(answerError)).toBe("user");
    expect(expectedErrorKind(faultError)).toBeNull();
  });

  it("clears pending calls when writes fail", async () => {
    const transport = new MockTransport();
    transport.writeError = new Error("broken pipe");
    const client = new RuntimeRpcClient(transport);

    await expect(client.call("projects.list", {})).rejects.toThrow("broken pipe");
  });

  it("expires only one request while pending calls, event subscriptions, and later calls stay live", async () => {
    vi.useFakeTimers();
    try {
      const transport = new MockTransport();
      const client = new RuntimeRpcClient(transport, 60_000);
      const onDisconnect = vi.fn();
      const onRuntimeEvent = vi.fn();
      client.onDisconnect(onDisconnect);
      client.onNotification("runtime/event", onRuntimeEvent);

      const subscribe = client.call("runtimeEvents.subscribe", { projectId: "project-1" });
      transport.emitData({
        jsonrpc: "2.0",
        id: requestId(transport.writes[0]!),
        result: { subscriptionId: "runtime-events-1" },
      });
      await expect(subscribe).resolves.toEqual({ subscriptionId: "runtime-events-1" });

      const timedOutMutation = client.call(
        "ade/actions/call",
        { name: "run_ade_action" },
        { timeoutMs: 25 },
      );
      const unrelated = client.call("projects.list", {});
      let unrelatedSettled = false;
      void unrelated.then(
        () => { unrelatedSettled = true; },
        () => { unrelatedSettled = true; },
      );
      const timedOutId = requestId(transport.writes[1]!);
      const unrelatedId = requestId(transport.writes[2]!);
      const timeoutAssertion = expect(timedOutMutation).rejects.toThrow(
        "Remote DAEX service timed out waiting for method ade/actions/call (25ms).",
      );
      await vi.advanceTimersByTimeAsync(25);

      await timeoutAssertion;
      expect(client.isClosed()).toBe(false);
      expect(onDisconnect).not.toHaveBeenCalled();
      expect(transport.closed).toBe(false);

      transport.emitData({
        jsonrpc: "2.0",
        method: "runtime/event",
        params: { subscriptionId: "runtime-events-1", event: { id: 1 } },
      });
      expect(onRuntimeEvent).toHaveBeenCalledWith({
        subscriptionId: "runtime-events-1",
        event: { id: 1 },
      });

      // A late completion for the expired mutation is ignored and cannot
      // resolve another caller.
      transport.emitData({ jsonrpc: "2.0", id: timedOutId, result: { ok: true } });
      await Promise.resolve();
      expect(unrelatedSettled).toBe(false);

      transport.emitData({ jsonrpc: "2.0", id: unrelatedId, result: ["project"] });
      await expect(unrelated).resolves.toEqual(["project"]);

      const subsequent = client.call("runtime/info", {});
      transport.emitData({
        jsonrpc: "2.0",
        id: requestId(transport.writes[3]!),
        result: { version: "1.0.0" },
      });
      await expect(subsequent).resolves.toEqual({ version: "1.0.0" });
    } finally {
      vi.useRealTimers();
    }
  });

  // A call waiting on a silent connection is when the link gets checked
  // (remoteConnectionPool.watchQuietLink): the client says so once a call has
  // waited 8 s with nothing at all received. Any frame starts the wait again;
  // nothing waiting, nothing said.
  it.each([
    { name: "a call that waits with nothing received", event: null, firedAt: [8_000, 16_000] },
    { name: "a frame arriving while it waits", event: { at: 5_000, kind: "frame" }, firedAt: [13_000] },
    { name: "a call answered before the wait ran out", event: { at: 3_000, kind: "answer" }, firedAt: [] },
  ] as const)("says a connection is quiet while a call waits: $name", async ({ event, firedAt }) => {
    vi.useFakeTimers();
    try {
      const transport = new MockTransport();
      const client = new RuntimeRpcClient(transport, 60_000);
      const start = Date.now();
      const fired: number[] = [];
      client.onQuietWhileWaiting(8_000, () => fired.push(Date.now() - start));
      const call = client.call("projects.list", {});
      call.catch(() => {});
      if (event) {
        await vi.advanceTimersByTimeAsync(event.at);
        transport.emitData(event.kind === "answer"
          ? { jsonrpc: "2.0", id: requestId(transport.writes[0]!), result: [] }
          : { jsonrpc: "2.0", method: "runtime/event", params: {} });
      }
      await vi.advanceTimersByTimeAsync(20_000 - (Date.now() - start));
      expect(fired).toEqual(firedAt);
      client.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets a reply waiting behind a timer that fired after a sleep land, and still fails a call nobody answers", async () => {
    vi.useFakeTimers();
    try {
      const transport = new MockTransport();
      const client = new RuntimeRpcClient(transport, 60_000);
      const answered = client.call("projects.list", {}, { timeoutMs: 30_000 });
      const unanswered = client.call("runtime/info", {}, { timeoutMs: 30_000 });
      const unansweredOutcome = unanswered.then(() => "resolved", (error: Error) => error.message);

      // The Mac sleeps four minutes: the wall clock moves on, and on wake the
      // overdue timers fire before the socket's waiting reply is read.
      vi.setSystemTime(Date.now() + 240_000);
      await vi.advanceTimersByTimeAsync(30_000);
      transport.emitData({ jsonrpc: "2.0", id: requestId(transport.writes[0]!), result: ["project"] });
      await expect(answered).resolves.toEqual(["project"]);

      await vi.advanceTimersByTimeAsync(LATE_TIMER_GRACE_MS - 1);
      await expect(Promise.race([unansweredOutcome, Promise.resolve("pending")])).resolves.toBe("pending");
      await vi.advanceTimersByTimeAsync(1);
      await expect(unansweredOutcome).resolves.toMatch(/timed out waiting for method runtime\/info \(30000ms\)/);
      expect(client.isClosed()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats malformed JSON framing as connection-fatal and rejects every pending call", async () => {
    const transport = new MockTransport();
    const client = new RuntimeRpcClient(transport);
    const onDisconnect = vi.fn();
    client.onDisconnect(onDisconnect);

    const first = client.call("projects.list", {});
    const second = client.call("runtime/info", {});
    const firstAssertion = expect(first).rejects.toThrow("Failed to parse remote DAEX service response");
    const secondAssertion = expect(second).rejects.toThrow("Failed to parse remote DAEX service response");

    transport.emitData('{"jsonrpc":"2.0",invalid}\n');

    await firstAssertion;
    await secondAssertion;
    expect(client.isClosed()).toBe(true);
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    await expect(client.call("ping", {})).rejects.toThrow("Failed to parse remote DAEX service response");
  });

  it("rejects invalid per-call timeout overrides before writing requests", async () => {
    const transport = new MockTransport();
    const client = new RuntimeRpcClient(transport);

    await expect(client.call("projects.list", {}, { timeoutMs: 0 })).rejects.toThrow(
      "Runtime RPC timeout must be a finite positive number",
    );
    await expect(client.call("projects.list", {}, { timeoutMs: Number.NaN })).rejects.toThrow(
      "Runtime RPC timeout must be a finite positive number",
    );
    await expect(client.call("projects.list", {}, { timeoutMs: Number.POSITIVE_INFINITY })).rejects.toThrow(
      "Runtime RPC timeout must be a finite positive number",
    );
    expect(transport.writes).toEqual([]);
  });

  it("rejects only the request answered by an oversized response and keeps the connection alive", async () => {
    const transport = new MockTransport();
    const client = new RuntimeRpcClient(transport);

    const oversized = client.call("chat.getChatEventHistory", {});
    const unrelated = client.call("projects.list", {});
    const oversizedId = requestId(transport.writes[0]!);
    const unrelatedId = requestId(transport.writes[1]!);

    // Stream a single >16 MiB response line in chunks, as a socket would.
    const head = `{"jsonrpc":"2.0","id":${oversizedId},"result":{"events":["`;
    transport.emitData(head);
    const filler = "x".repeat(1024 * 1024);
    for (let i = 0; i < 17; i++) transport.emitData(filler);
    transport.emitData(`"]}}\n`);

    await expect(oversized).rejects.toThrow(
      /response for method chat\.getChatEventHistory exceeded 16 MiB .* and was discarded/,
    );
    expect(client.isClosed()).toBe(false);

    // The unrelated in-flight call and brand-new calls still complete.
    transport.emitData({ jsonrpc: "2.0", id: unrelatedId, result: ["project"] });
    await expect(unrelated).resolves.toEqual(["project"]);
    const after = client.call("projects.list", {});
    transport.emitData({ jsonrpc: "2.0", id: requestId(transport.writes[2]!), result: ["still-alive"] });
    await expect(after).resolves.toEqual(["still-alive"]);
  });

  it("parses lines that arrive in the same chunk after an oversized line ends", async () => {
    const transport = new MockTransport();
    const client = new RuntimeRpcClient(transport);

    const oversized = client.call("chat.getChatEventHistory", {});
    const follower = client.call("projects.list", {});
    const oversizedId = requestId(transport.writes[0]!);
    const followerId = requestId(transport.writes[1]!);

    transport.emitData(`{"jsonrpc":"2.0","id":${oversizedId},"result":"`);
    transport.emitData("y".repeat(17 * 1024 * 1024));
    // The oversized line terminator and the follower response share a chunk.
    transport.emitData(`"}\n{"jsonrpc":"2.0","id":${followerId},"result":"ok"}\n`);

    await expect(oversized).rejects.toThrow(/exceeded 16 MiB/);
    await expect(follower).resolves.toBe("ok");
    expect(client.isClosed()).toBe(false);
  });

  it("discards an oversized notification without rejecting pending calls", async () => {
    const transport = new MockTransport();
    const client = new RuntimeRpcClient(transport);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const pending = client.call("projects.list", {});
      const pendingId = requestId(transport.writes[0]!);

      // A notification whose params embed an "id" field matching the pending
      // call must not be mistaken for that call's response.
      transport.emitData(`{"jsonrpc":"2.0","method":"runtime/event","params":{"id":${pendingId},"blob":"`);
      transport.emitData("z".repeat(17 * 1024 * 1024));
      transport.emitData(`"}}\n`);

      expect(client.isClosed()).toBe(false);
      transport.emitData({ jsonrpc: "2.0", id: pendingId, result: ["project"] });
      await expect(pending).resolves.toEqual(["project"]);
    } finally {
      warn.mockRestore();
    }
  });

  it("dispatches JSON-RPC notifications without resolving pending calls", async () => {
    const transport = new MockTransport();
    const client = new RuntimeRpcClient(transport);
    const onRuntimeEvent = vi.fn();
    const unsubscribe = client.onNotification("runtime/event", onRuntimeEvent);

    const pending = client.call("projects.list", {});
    transport.emitData({ jsonrpc: "2.0", method: "runtime/event", params: { projectId: "project-1" } });
    expect(onRuntimeEvent).toHaveBeenCalledWith({ projectId: "project-1" });

    transport.emitData({ jsonrpc: "2.0", id: requestId(transport.writes[0]!), result: ["project"] });
    await expect(pending).resolves.toEqual(["project"]);

    unsubscribe();
    transport.emitData({ jsonrpc: "2.0", method: "runtime/event", params: { projectId: "project-2" } });
    expect(onRuntimeEvent).toHaveBeenCalledTimes(1);
  });
});

/**
 * A client and the brain's real JSON-RPC server, joined in memory. Each write
 * lands on the other side in a later microtask, in order, as one socket does.
 */
function connectToRealServer(handler: JsonRpcHandler): RuntimeRpcClient {
  const toServer = new Set<(chunk: Buffer) => void>();
  const toClient = new Set<(chunk: Buffer) => void>();
  const deliver = (targets: Set<(chunk: Buffer) => void>, data: string) =>
    queueMicrotask(() => {
      for (const callback of targets) callback(Buffer.from(data, "utf8"));
    });
  startJsonRpcServer(handler, {
    onData: (callback) => toServer.add(callback),
    write: (data) => deliver(toClient, data),
    close: () => {},
  }, { nonFatal: true });
  return new RuntimeRpcClient({
    onData: (callback) => toClient.add(callback),
    write: (data) => deliver(toServer, data),
    close: () => {},
  });
}

describe("RuntimeRpcClient waiting while the other end still runs a call", () => {
  const ACTION = { name: "run_ade_action", arguments: { domain: "storage", action: "runMaintenanceNow" } };

  it("keeps waiting past the budget while the brain's server lists the call, and gets its answer", async () => {
    vi.useFakeTimers();
    try {
      let finish: (value: unknown) => void = () => {};
      const client = connectToRealServer(async (request) => {
        if (request.method !== "ade/actions/call") return {};
        return await new Promise((resolve) => { finish = resolve; });
      });
      const call = client.call("ade/actions/call", ACTION, { timeoutMs: 30_000, waitWhileRunning: true });
      const outcome = call.then((value) => ({ value }), (error: Error) => ({ error: error.message }));

      // Three checks past the budget, minutes of work: still waiting.
      await vi.advanceTimersByTimeAsync(30_000 + 3 * RUNNING_REQUEST_RECHECK_MS);
      await expect(Promise.race([outcome, Promise.resolve("pending")])).resolves.toBe("pending");

      finish({ ok: true, result: { reclaimedBytes: 42 } });
      await vi.advanceTimersByTimeAsync(0);
      await expect(outcome).resolves.toEqual({ value: { ok: true, result: { reclaimedBytes: 42 } } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails at the budget, as before, when the call does not ask to wait", async () => {
    vi.useFakeTimers();
    try {
      const client = connectToRealServer(async (request) =>
        request.method === "ade/actions/call" ? await new Promise(() => {}) : {});
      const call = client.call("ade/actions/call", ACTION, { timeoutMs: 30_000 });
      const assertion = expect(call).rejects.toThrow(
        "Remote DAEX service timed out waiting for method ade/actions/call storage.runMaintenanceNow (30000ms).",
      );
      await vi.advanceTimersByTimeAsync(30_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  const methodNotFound = (id: number) => ({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });

  it.each([
    {
      name: "an older brain that does not know the check",
      reply: methodNotFound,
      message: "(30000ms).",
    },
    {
      // A remote write used to have the client's 10 minutes; an older machine keeps them.
      name: "an older brain, for a call with a longer budget there",
      timeoutWithoutCheckMs: 600_000,
      reply: methodNotFound,
      message: "(600000ms).",
    },
    {
      name: "a brain that no longer runs the call (its answer is not coming)",
      reply: (id: number) => ({ jsonrpc: "2.0", id, result: { running: [] } }),
      message: "it stopped working on it without an answer",
    },
  ])("fails when asked and answered by $name", async ({ reply, message, timeoutWithoutCheckMs }) => {
    vi.useFakeTimers();
    try {
      const transport = new MockTransport();
      const client = new RuntimeRpcClient(transport);
      const call = client.call("ade/actions/call", ACTION, {
        timeoutMs: 30_000,
        waitWhileRunning: true,
        ...(timeoutWithoutCheckMs ? { timeoutWithoutCheckMs } : {}),
      });
      const outcome = call.then(() => "resolved", (error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(30_000);
      const status = JSON.parse(transport.writes[1]!.trim()) as { id: number; method: string; params: { ids: number[] } };
      expect(status.method).toBe(REQUEST_STATUS_METHOD);
      expect(status.params.ids).toEqual([requestId(transport.writes[0]!)]);
      transport.emitData(reply(status.id));
      if (timeoutWithoutCheckMs) {
        await vi.advanceTimersByTimeAsync(timeoutWithoutCheckMs - 30_000 - 1_000);
        await expect(Promise.race([outcome, Promise.resolve("pending")])).resolves.toBe("pending");
        await vi.advanceTimersByTimeAsync(1_000);
      }
      await expect(outcome).resolves.toContain(message);
      expect(client.isClosed()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails, as before, when the check itself gets no answer (a machine asleep, a dead link)", async () => {
    vi.useFakeTimers();
    try {
      const transport = new MockTransport();
      const client = new RuntimeRpcClient(transport);
      const call = client.call("ade/actions/call", ACTION, { timeoutMs: 30_000, waitWhileRunning: true });
      const outcome = call.then(() => "resolved", (error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(30_000 + 15_000);
      await expect(outcome).resolves.toMatch(/timed out waiting for method ade\/actions\/call storage\.runMaintenanceNow \(30000ms\)\.$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops waiting at the cap even while the brain still says it runs the call", async () => {
    vi.useFakeTimers();
    try {
      const client = connectToRealServer(async (request) =>
        request.method === "ade/actions/call" ? await new Promise(() => {}) : {});
      const call = client.call("ade/actions/call", ACTION, { timeoutMs: 30_000, waitWhileRunning: true });
      const outcome = call.then(() => "resolved", (error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(30_000 + RUNNING_REQUEST_MAX_EXTENSION_MS - 1_000);
      await expect(Promise.race([outcome, Promise.resolve("pending")])).resolves.toBe("pending");
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(outcome).resolves.toContain("it was still running there");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("summarizeRemoteRuntimeStderr", () => {
  // Older CLIs write their error line as `ade:`, newer ones as `daex:`.
  it.each(["ade", "daex"])("keeps the remote `%s:` error and drops the stack trace and Node warnings", (cli) => {
    // The stderr a MacBook showed in the Machines dialog on 2026-09-22.
    const stderr = [
      "(node:67211) ExperimentalWarning: SQLite is an experimental feature and might change at any time",
      "(Use `ade --trace-warnings ...` to show where the warning was created)",
      `${cli}: Error: ADE runtime default role agent cannot serve CLI role cto.`,
      "    at connectMachineRuntimeDaemon (/Users/arul/ADE/apps/desktop/resources/runtime/.sea/darwin-arm64/cli-sea.cjs:318244:15)",
      "    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)",
      "    at async runNativeRpcStdio (/Users/arul/ADE/apps/desktop/resources/runtime/.sea/darwin-arm64/cli-sea.cjs:319051:15)",
    ].join("\n");

    expect(summarizeRemoteRuntimeStderr(stderr)).toBe(
      "ADE runtime default role agent cannot serve CLI role cto.",
    );
  });

  it("leaves a plain message alone", () => {
    expect(summarizeRemoteRuntimeStderr("ADE beta brain socket was not available\n")).toBe(
      "ADE beta brain socket was not available",
    );
    // The brain's capitalized notes are not the CLI's error line.
    expect(summarizeRemoteRuntimeStderr("DAEX: sync disabled because the installed DAEX brain hosts phone sync.\n")).toBe(
      "DAEX: sync disabled because the installed DAEX brain hosts phone sync.",
    );
  });
});

describe("describeRuntimeRpcCall", () => {
  it("names the action a timeout was waiting for", () => {
    // Every runtime action in the product travels as `ade/actions/call`, so
    // the round-2 Apple log was dozens of identical timeout lines that named
    // nothing. The envelope already knew.
    expect(describeRuntimeRpcCall("ade/actions/call", {
      projectId: "p",
      name: "run_ade_action",
      arguments: { domain: "ios_simulator", action: "tap", args: { x: 1, y: 2 } },
    })).toBe("ade/actions/call ios_simulator.tap");
  });

  it("falls back to the bare method when there is no action in it", () => {
    expect(describeRuntimeRpcCall("projects.list", {})).toBe("projects.list");
    expect(describeRuntimeRpcCall("ade/actions/call", { name: "run_ade_action" }))
      .toBe("ade/actions/call");
  });
});
