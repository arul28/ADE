import { fork, spawn, type ChildProcess, type ForkOptions } from "node:child_process";
import net from "node:net";
import { isEmbeddedAdeRuntime } from "../shared/processExecution";

/**
 * The hidden `ade` commands that run an SDK worker inside the CLI itself
 * (`apps/ade-cli/src/cli.ts`). The standalone runtime is one Node SEA
 * executable: no `<name>SdkWorker.cjs` ships beside it, and `fork()` from it
 * re-enters the CLI instead of running a script, so a Copilot, Cursor, Droid or
 * Pi chat on that runtime starts its worker through these, like the PTY host and
 * the usage ledger worker already do.
 */
export const SDK_WORKER_COMMANDS = {
  copilot: "__ade-copilot-sdk-worker",
  cursor: "__ade-cursor-sdk-worker",
  droid: "__ade-droid-sdk-worker",
  pi: "__ade-pi-sdk-worker",
} as const;

export type SdkWorkerName = keyof typeof SDK_WORKER_COMMANDS;

/**
 * Node's Happy Eyeballs gives each address family 250 ms before moving on. On
 * an IPv6/NAT64 network (`64:ff9b::`) a working connect often takes longer, so
 * every attempt is abandoned and the SDK's request fails with `ETIMEDOUT` or an
 * `AggregateError` from `internalConnectMultiple`. SDK workers wait at least
 * this long per attempt; a larger configured timeout still wins.
 */
export const SDK_WORKER_CONNECT_ATTEMPT_TIMEOUT_MS = 1_000;

const ATTEMPT_TIMEOUT_FLAG = "--network-family-autoselection-attempt-timeout";

/** The largest attempt timeout set by the flag in these args, or 0. */
function configuredAttemptTimeout(args: readonly string[]): number {
  let largest = 0;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    let value: string | undefined;
    if (arg.startsWith(`${ATTEMPT_TIMEOUT_FLAG}=`)) value = arg.slice(ATTEMPT_TIMEOUT_FLAG.length + 1);
    else if (arg === ATTEMPT_TIMEOUT_FLAG) value = args[index + 1];
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > largest) largest = parsed;
  }
  return largest;
}

/**
 * The `execArgv` for a forked SDK worker: the attempt timeout flag, never below
 * SDK_WORKER_CONNECT_ATTEMPT_TIMEOUT_MS, keeping a larger value set in this
 * process's flags or in the worker's NODE_OPTIONS (a command-line flag
 * overrides NODE_OPTIONS, so the larger one is passed on).
 */
export function sdkWorkerExecArgv(
  parentExecArgv: readonly string[] = process.execArgv,
  nodeOptions: string | undefined = process.env.NODE_OPTIONS,
): string[] {
  const timeout = Math.max(
    SDK_WORKER_CONNECT_ATTEMPT_TIMEOUT_MS,
    configuredAttemptTimeout(parentExecArgv),
    configuredAttemptTimeout((nodeOptions ?? "").split(/\s+/).filter(Boolean)),
  );
  return [`${ATTEMPT_TIMEOUT_FLAG}=${timeout}`];
}

/**
 * Raise this process's attempt timeout to SDK_WORKER_CONNECT_ATTEMPT_TIMEOUT_MS
 * unless it is already larger. The standalone runtime's hidden worker commands
 * run this before loading a worker, since `spawn(process.execPath, ...)` of a
 * SEA executable takes no Node flags.
 */
export function extendSdkWorkerConnectAttemptTimeout(): void {
  net.setDefaultAutoSelectFamilyAttemptTimeout(
    Math.max(net.getDefaultAutoSelectFamilyAttemptTimeout(), SDK_WORKER_CONNECT_ATTEMPT_TIMEOUT_MS),
  );
}

/**
 * Start an SDK worker with an IPC channel: fork its bundled script, or on the
 * standalone runtime run it through the executable's hidden command.
 */
export function startSdkWorker(args: {
  worker: SdkWorkerName;
  workerPath: () => string;
  argv: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}): ChildProcess {
  const options = { cwd: args.cwd, env: args.env, stdio: ["ignore", "pipe", "pipe", "ipc"] as const, windowsHide: true };
  if (isEmbeddedAdeRuntime()) {
    return spawn(process.execPath, [SDK_WORKER_COMMANDS[args.worker], ...args.argv], { ...options, stdio: [...options.stdio] });
  }
  // fork() forwards its options to spawn(), which supports windowsHide, but
  // the installed @types/node ForkOptions declaration omits that property.
  return fork(args.workerPath(), args.argv, {
    ...options,
    stdio: [...options.stdio],
    execArgv: sdkWorkerExecArgv(process.execArgv, args.env.NODE_OPTIONS),
  } as ForkOptions & { windowsHide: boolean });
}
