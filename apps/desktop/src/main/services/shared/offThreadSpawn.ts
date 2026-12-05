import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import { SHARE_ENV, Worker } from "node:worker_threads";
import { windowsTaskkillCommand } from "./processExecution";

/**
 * Spawn short-lived child processes from a worker thread.
 *
 * On Windows, `child_process.spawn` is not asynchronous where it matters:
 * libuv's `uv_spawn` calls `CreateProcess` on the calling thread, and process
 * creation there (image load, Defender's on-access scan, console setup) costs
 * 5 ms on a quiet machine and 100-1,000 ms on a busy one. A brain that runs
 * `git` for every lane, chat and PR pays that on its event loop. A CPU profile
 * of the installed brain on a Windows PC put 20 s of every 10 minutes inside
 * `spawn` under `runGitOnce`, in blocks of up to 1.3 s.
 *
 * Moving the `spawn` call to a worker takes `CreateProcess` off the event loop.
 * Measured on that PC, 60 `git status` calls at concurrency 6: the main loop's
 * longest block fell from 428-509 ms to 18-20 ms, and wall time did not grow.
 *
 * {@link spawnOffThread} returns a ChildProcess-shaped proxy so callers keep
 * their stream, timeout and cancel logic unchanged. It covers what capture-style
 * callers use: `pid`, `exitCode`, `signalCode`, `stdout`/`stderr` `data`,
 * `stdin.write`/`end` (stdin closes at start unless `keepStdinOpen`), `kill()`,
 * and the `spawn` / `error` / `close` events.
 * {@link terminateOffThreadChildTree} replaces `terminateProcessTree` for it.
 *
 * The worker is one per process, created on first use and unref'd so it never
 * keeps a process alive. If it dies, every child it was running reports a spawn
 * error, which is what callers already handle; nothing is retried, because a
 * command that may have half-run (a commit) must not run twice.
 */

type SpawnRequest = {
  type: "spawn";
  id: number;
  command: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  envPatch?: Record<string, string | undefined>;
  /** Text to write as the child starts, and whether stdin closes after it. */
  stdin: { text: string; end: boolean };
};

type WorkerMessage =
  | { type: "spawned"; id: number; pid: number | null }
  | { type: "stdout" | "stderr"; id: number; chunk: Uint8Array }
  | { type: "error"; id: number; code: string | null; message: string }
  | { type: "close"; id: number; code: number | null; signal: NodeJS.Signals | null };

export type OffThreadSpawnOptions = {
  cwd?: string;
  /** The child's full environment. Omit to inherit this process's. */
  env?: NodeJS.ProcessEnv;
  /**
   * A few variables laid over the environment the child would get (`env`, or
   * this process's live one). Use it for a small overlay: a full `env` is
   * cloned into every request. Do not put `PATH` in it: on Windows the stored
   * key is usually `Path`, and a second spelling makes two keys in the child.
   */
  envPatch?: Record<string, string | undefined>;
  /**
   * Keep stdin open until `stdin.end()`, for a child that talks over stdin
   * while it runs. By default stdin closes as the child starts, after any
   * text written before then.
   */
  keepStdinOpen?: boolean;
};

class OffThreadStream extends EventEmitter {}

class OffThreadStdin extends EventEmitter {
  constructor(private readonly send: (text: string, end: boolean) => void) {
    super();
  }

  write(text: string): boolean {
    this.send(text, false);
    return true;
  }

  end(text?: string): void {
    this.send(text ?? "", true);
  }
}

export class OffThreadChild extends EventEmitter {
  pid: number | undefined = undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly stdout = new OffThreadStream();
  readonly stderr = new OffThreadStream();
  readonly stdin: OffThreadStdin;
  /** Set once the worker has reported the process gone (or never started). */
  private finished = false;

  constructor(
    private readonly runner: OffThreadSpawner,
    readonly id: number,
    sendStdin: (text: string, end: boolean) => void,
  ) {
    super();
    this.stdin = new OffThreadStdin(sendStdin);
  }

  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    if (this.finished) return false;
    return this.runner.post({ type: "kill", id: this.id, signal, tree: false });
  }

  /** @internal */
  handle(message: WorkerMessage): void {
    switch (message.type) {
      case "spawned":
        this.pid = message.pid ?? undefined;
        this.emit("spawn");
        return;
      case "stdout":
        this.stdout.emit("data", Buffer.from(message.chunk.buffer, message.chunk.byteOffset, message.chunk.byteLength));
        return;
      case "stderr":
        this.stderr.emit("data", Buffer.from(message.chunk.buffer, message.chunk.byteOffset, message.chunk.byteLength));
        return;
      case "error": {
        this.finished = true;
        const error = new Error(message.message) as NodeJS.ErrnoException;
        if (message.code) error.code = message.code;
        this.emit("error", error);
        return;
      }
      case "close":
        this.finished = true;
        this.exitCode = message.code;
        this.signalCode = message.signal;
        this.emit("exit", message.code, message.signal);
        this.emit("close", message.code, message.signal);
        return;
    }
  }

  /** @internal Tree kill, run in the worker against the live child. */
  killTree(signal: NodeJS.Signals): boolean {
    if (this.finished) return false;
    return this.runner.post({ type: "kill", id: this.id, signal, tree: true });
  }
}

/**
 * Worker body. Plain CommonJS so it runs from `eval` inside the bundled brain
 * and the Electron main process alike, with no file to ship next to the bundle.
 *
 * The tree kill mirrors `terminateProcessTree`'s Windows branch: refuse a child
 * that already reported exit (the PID-reuse guard), then run `taskkill /T /F`
 * to completion and `child.kill()` after it. Here the guard reads the real
 * ChildProcess, so it is exact rather than one message behind.
 */
/** After a timeout kill, how long the pipes get to close before the answer goes out anyway. */
const KILLED_CHILD_CLOSE_GRACE_MS = 1_500;

const WORKER_SOURCE = String.raw`
  const { spawn, spawnSync } = require("node:child_process");
  const { parentPort, workerData } = require("node:worker_threads");
  const children = new Map();
  const toBytes = (data) => typeof data === "string" ? Buffer.from(data, "utf8") : data;
  const post = (message) => {
    try { parentPort.postMessage(message); } catch {}
  };
  // Text after stdin has closed is dropped, as a closed pipe would drop it.
  const writeStdin = (child, text, end) => {
    if (child.stdin.writableEnded) return;
    if (text) child.stdin.write(text);
    if (end) child.stdin.end();
  };
  parentPort.on("message", (message) => {
    if (message.type === "spawn") {
      let child;
      try {
        child = spawn(message.command, message.args, {
          cwd: message.cwd,
          env: message.envPatch ? { ...(message.env ?? process.env), ...message.envPatch } : message.env,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });
      } catch (error) {
        post({ type: "error", id: message.id, code: error && error.code ? String(error.code) : null, message: String(error && error.message || error) });
        return;
      }
      children.set(message.id, child);
      post({ type: "spawned", id: message.id, pid: typeof child.pid === "number" ? child.pid : null });
      child.stdin.on("error", () => {});
      writeStdin(child, message.stdin.text, message.stdin.end);
      // Output is sent in batches, a few ms apart (or every 64 KB): Windows
      // console tools write in tiny pieces (tasklist: ~7,000 writes for
      // 18 KB), and one message per piece cost the caller's loop ~55 ms a run.
      const pending = { stdout: [], stderr: [] };
      let pendingBytes = 0;
      let flushTimer = null;
      const flush = () => {
        if (flushTimer) clearTimeout(flushTimer);
        flushTimer = null;
        pendingBytes = 0;
        for (const stream of ["stdout", "stderr"]) {
          const chunks = pending[stream];
          if (chunks.length === 0) continue;
          pending[stream] = [];
          post({ type: stream, id: message.id, chunk: new Uint8Array(chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)) });
        }
      };
      const queue = (stream) => (data) => {
        const bytes = toBytes(data);
        pending[stream].push(bytes);
        pendingBytes += bytes.length;
        if (pendingBytes >= 65536) flush();
        else if (!flushTimer) flushTimer = setTimeout(flush, 8);
      };
      child.stdout.on("data", queue("stdout"));
      child.stderr.on("data", queue("stderr"));
      let failed = false;
      child.on("error", (error) => {
        failed = true;
        children.delete(message.id);
        flush();
        post({ type: "error", id: message.id, code: error && error.code ? String(error.code) : null, message: String(error && error.message || error) });
      });
      child.on("close", (code, signal) => {
        children.delete(message.id);
        if (failed) return;
        flush();
        post({ type: "close", id: message.id, code, signal });
      });
      return;
    }
    const child = children.get(message.id);
    if (!child) return;
    if (message.type === "stdin") {
      writeStdin(child, message.text, message.end);
      return;
    }
    if (message.type === "kill") {
      if (child.exitCode !== null || child.signalCode !== null) return;
      // Synchronous on purpose, and before child.kill(): once the leader is
      // gone, taskkill /T can no longer find its descendants. Blocking is fine
      // here; this is the worker's thread, not the caller's event loop.
      if (message.tree && process.platform === "win32" && typeof child.pid === "number") {
        try {
          spawnSync(workerData.taskkill, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        } catch {}
      }
      try { child.kill(message.signal); } catch {}
    }
  });
`;

type ControlMessage =
  | SpawnRequest
  | { type: "stdin"; id: number; text: string; end: boolean }
  | { type: "kill"; id: number; signal: NodeJS.Signals; tree: boolean };

class OffThreadSpawner {
  private worker: Worker | null = null;
  private idleShutdown: NodeJS.Timeout | null = null;
  private nextId = 1;
  private readonly children = new Map<number, OffThreadChild>();

  spawn(command: string, args: readonly string[], options: OffThreadSpawnOptions): OffThreadChild {
    this.cancelIdleShutdown();
    const id = this.nextId++;
    // Stdin written before the worker has the process is buffered here and
    // sent with the spawn request, so `spawn(); child.stdin.end(x)` keeps
    // working exactly as it does for a real ChildProcess.
    let pendingStdin = "";
    let pendingEnd = !options.keepStdinOpen;
    let requested = false;
    const child = new OffThreadChild(this, id, (text, end) => {
      if (requested) {
        this.post({ type: "stdin", id, text, end });
        return;
      }
      pendingStdin += text;
      if (end) pendingEnd = true;
    });
    this.children.set(id, child);
    // Deferred one microtask, like a real spawn's events, so the caller can
    // attach listeners and write stdin first.
    queueMicrotask(() => {
      requested = true;
      const sent = this.post({
        type: "spawn",
        id,
        command,
        args: [...args],
        cwd: options.cwd,
        env: options.env,
        envPatch: options.envPatch,
        stdin: { text: pendingStdin, end: pendingEnd },
      });
      if (!sent) this.fail(id, "The off-thread spawner is unavailable.");
    });
    return child;
  }

  post(message: ControlMessage): boolean {
    const worker = this.ensureWorker();
    if (!worker) return false;
    try {
      worker.postMessage(message);
      return true;
    } catch {
      return false;
    }
  }

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    let worker: Worker;
    try {
      worker = new Worker(WORKER_SOURCE, {
        eval: true,
        // The worker reads this process's live environment, so a caller that
        // passes no env gets exactly what a direct spawn would (including PATH
        // augmented after start-up) without cloning it into every request.
        env: SHARE_ENV,
        workerData: { taskkill: windowsTaskkillCommand() },
      });
    } catch {
      return null;
    }
    worker.unref();
    worker.on("message", (message: WorkerMessage) => {
      const child = this.children.get(message.id);
      if (!child) return;
      if (message.type === "error" || message.type === "close") this.children.delete(message.id);
      child.handle(message);
      if (message.type === "error" || message.type === "close") this.scheduleIdleShutdown(worker);
    });
    const onGone = (reason: string) => {
      if (this.worker !== worker) return;
      this.worker = null;
      for (const id of [...this.children.keys()]) this.fail(id, reason);
    };
    worker.on("error", (error) => onGone(`The off-thread spawner failed: ${error.message}`));
    worker.on("exit", (code) => onGone(`The off-thread spawner exited (code ${code}).`));
    this.worker = worker;
    return worker;
  }

  private cancelIdleShutdown(): void {
    if (this.idleShutdown) clearTimeout(this.idleShutdown);
    this.idleShutdown = null;
  }

  private scheduleIdleShutdown(worker: Worker): void {
    if (this.children.size > 0 || this.worker !== worker) return;
    this.cancelIdleShutdown();
    this.idleShutdown = setTimeout(() => {
      this.idleShutdown = null;
      if (this.children.size > 0 || this.worker !== worker) return;
      // An unref'd worker does not keep Node alive, but its MessagePort still
      // belongs to the runtime that created it. Retire it after a short idle
      // window so runtime disposal releases that resource without rebuilding
      // the worker between commands in a burst.
      this.worker = null;
      void worker.terminate();
    }, 1_000);
    this.idleShutdown.unref();
  }

  private fail(id: number, message: string): void {
    const child = this.children.get(id);
    if (!child) return;
    this.children.delete(id);
    child.handle({ type: "error", id, code: null, message });
  }
}

let spawner: OffThreadSpawner | null = null;

/** Whether this process moves capture-style spawns off its event loop. */
export function offThreadSpawnEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return process.platform === "win32" && env.ADE_DISABLE_OFF_THREAD_SPAWN !== "1";
}

export function spawnOffThread(
  command: string,
  args: readonly string[],
  options: OffThreadSpawnOptions = {},
): OffThreadChild {
  spawner ??= new OffThreadSpawner();
  return spawner.spawn(command, args, options);
}

export type OffThreadExecResult<Output = string> = {
  /** The exit code, or null when the process never ran, was killed, or timed out. */
  exitCode: number | null;
  stdout: Output;
  stderr: string;
  /** Set when the process could not start, timed out, was cancelled, or overran maxBuffer. */
  error: Error | null;
  /** True when the timeout ended it. */
  timedOut?: boolean;
};

type ExecFileOffThreadOptions = OffThreadSpawnOptions & {
  timeoutMs: number;
  maxBuffer?: number;
  /** Ends the process tree early, as `execFile`'s `signal` does. */
  signal?: AbortSignal;
};

/**
 * `execFile` for short capture-style commands, spawned off the event loop.
 * Like `execFile`, a timeout, a cancel or an overrun of `maxBuffer` kills the
 * process tree and reports an error. `encoding: "buffer"` keeps stdout binary.
 */
export function execFileOffThread(
  command: string,
  args: readonly string[],
  options: ExecFileOffThreadOptions & { encoding: "buffer" },
): Promise<OffThreadExecResult<Buffer>>;
export function execFileOffThread(
  command: string,
  args: readonly string[],
  options: ExecFileOffThreadOptions & { encoding?: "utf8" },
): Promise<OffThreadExecResult>;
export function execFileOffThread(
  command: string,
  args: readonly string[],
  options: ExecFileOffThreadOptions & { encoding?: "utf8" | "buffer" },
): Promise<OffThreadExecResult<string | Buffer>> {
  const maxBuffer = options.maxBuffer ?? 1024 * 1024;
  const { signal } = options;
  return new Promise((resolve) => {
    const child = spawnOffThread(command, args, { cwd: options.cwd, env: options.env, envPatch: options.envPatch });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let failure: Error | null = null;
    let timedOut = false;
    let settled = false;
    const finish = (exitCode: number | null, error: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      const out = Buffer.concat(stdout);
      resolve({
        exitCode,
        stdout: options.encoding === "buffer" ? out : out.toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        error,
        timedOut,
      });
    };
    const kill = (error: Error) => {
      failure ??= error;
      child.killTree("SIGTERM");
      // `close` waits for every holder of the output pipes, so a child that
      // ignores the kill or left a grandchild behind would hold this open.
      const giveUp = setTimeout(() => finish(null, failure), KILLED_CHILD_CLOSE_GRACE_MS);
      giveUp.unref?.();
    };
    const onAbort = () => kill(new Error(`${command} was cancelled`));
    const timer = setTimeout(() => {
      timedOut = failure === null;
      kill(new Error(`${command} timed out after ${options.timeoutMs} ms`));
    }, options.timeoutMs);
    // Per stream, as execFile counts maxBuffer: a quiet stdout must not fail
    // because stderr was chatty, or the other way round.
    const collect = (sink: Buffer[]) => {
      let bytes = 0;
      return (data: Buffer) => {
        if (failure) return;
        bytes += data.length;
        if (bytes > maxBuffer) {
          kill(new Error(`${command} output exceeded maxBuffer (${maxBuffer} bytes)`));
          return;
        }
        sink.push(data);
      };
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));
    child.on("error", (error: Error) => finish(null, error));
    child.on("close", (code: number | null) => finish(failure ? null : code, failure));
    child.stdin.end("");
  });
}

/**
 * Runs {@link execFileOffThread} when off-thread spawning is enabled (Windows),
 * or `child_process.execFile` with `windowsHide: true` normalized to the same
 * {@link OffThreadExecResult} shape otherwise.
 */
export function execFileAuto(
  command: string,
  args: readonly string[],
  options: ExecFileOffThreadOptions & { encoding?: "utf8" },
): Promise<OffThreadExecResult<string>> {
  if (offThreadSpawnEnabled()) {
    return execFileOffThread(command, args, { ...options, encoding: "utf8" });
  }
  return new Promise<OffThreadExecResult<string>>((resolve) => {
    execFile(
      command,
      [...args],
      {
        cwd: options.cwd,
        env: options.env ?? (options.envPatch ? { ...process.env, ...options.envPatch } : undefined),
        encoding: "utf8",
        timeout: options.timeoutMs,
        maxBuffer: options.maxBuffer,
        signal: options.signal,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const out = typeof stdout === "string" ? stdout : String(stdout ?? "");
        const err = typeof stderr === "string" ? stderr : String(stderr ?? "");
        if (!error) {
          resolve({ exitCode: 0, stdout: out, stderr: err, error: null });
          return;
        }
        const rawCode = (error as NodeJS.ErrnoException & { code?: unknown }).code;
        const exitCode = typeof rawCode === "number" ? rawCode : null;
        const killed = (error as { killed?: boolean }).killed === true;
        resolve({
          exitCode,
          stdout: out,
          stderr: err,
          error: exitCode === null ? error : null,
          ...(killed && exitCode === null ? { timedOut: true } : {}),
        });
      },
    );
  });
}

/** `terminateProcessTree` for an {@link OffThreadChild}; never blocks the caller. */
export function terminateOffThreadChildTree(child: OffThreadChild, signal: NodeJS.Signals = "SIGKILL"): boolean {
  return child.killTree(signal);
}
