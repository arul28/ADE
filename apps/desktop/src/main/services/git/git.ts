import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { StringDecoder } from "node:string_decoder";
import type { ConflictFileType } from "../../../shared/types";
import { GIT_UNTRUSTED_FOLDER_CODE } from "../../../shared/codedError";
import { markExpected } from "../../../shared/expectedError";
import { quoteShellArg } from "../../../shared/shell";
import { GIT_TOOLCHAIN_MISSING, XCODE_LICENSE_NOT_AGREED } from "../../../shared/xcodeToolchain";
import { GIT_CONFIG_OVERRIDE_ARGS, GIT_NO_PROMPT_ENV, GIT_READ_ENV } from "./gitReadEnv";

export {
  GIT_REMOTE_FETCH_TIMEOUT_MS,
  GIT_TREE_WRITE_IDLE_TIMEOUT_MS,
  GIT_TREE_WRITE_PROGRESS_ENV,
  GIT_TREE_WRITE_TIMEOUT_MS,
} from "./gitTimeouts";
export { branchNameFromHeadRef } from "./gitRefs";
import { terminateProcessTree } from "../shared/processExecution";
import { offThreadSpawnEnabled, OffThreadChild, spawnOffThread, terminateOffThreadChildTree } from "../shared/offThreadSpawn";
import { pathKey } from "../shared/pathCompare";
import {
  resolveExecutableCandidatesFromKnownLocations,
  type ResolvedExecutable,
} from "../ai/cliExecutableResolver";
import {
  cachedGitRepoValue,
  gitRepoCacheEpoch,
  invalidateGitRepoCache,
  isRefAffectingGitCommand,
  rememberGitRepoValue,
  type GitRepoCacheClass,
} from "./gitRepoCache";
import {
  gitOwnershipMessage,
  gitOwnershipReason,
  gitSafeDirectorySpec,
  gitSafeDirectorySpecsEqual,
  parseGitOwnershipError,
  type GitOwnershipProblem,
} from "../../../../../ade-cli/src/services/projects/gitOwnership";
import { redactGitOutput } from "../../utils/redaction";
import { BRAND } from "../../../shared/brand";

export { gitOwnershipReason, gitSafeDirectorySpec, parseGitOwnershipError, type GitOwnershipProblem };

// Electron apps launched from Finder/Dock can have a stripped PATH that misses
// where the user actually installed git (e.g. /opt/homebrew/bin on Apple
// Silicon when shell PATH probe times out). Resolve git's absolute path once
// and reuse it so spawn never throws ENOENT.
let cachedGitExecutable: string | null = null;
let gitExecutableResolution: Promise<string> | null = null;
const execFileAsync = promisify(execFile);
export function selectGitExecutable(
  candidates: readonly ResolvedExecutable[],
  platform: NodeJS.Platform = process.platform,
): string | null {
  const selected = platform === "darwin"
    ? candidates.find((candidate) => candidate.path !== "/usr/bin/git") ?? candidates[0]
    : candidates[0];
  return selected?.path ?? null;
}

/** Where Git for Windows keeps its real git.exe, newest layout first (2.56 moved x64 to ucrt64). */
const GIT_FOR_WINDOWS_BUILDS = ["ucrt64", "clangarm64", "mingw64", "mingw32"] as const;

/**
 * Git for Windows puts only its launcher on PATH: `<Git>\cmd\git.exe`, or
 * `<Git>\bin\git.exe` in the portable build. The launcher sets PATH, HOME and
 * MSYSTEM, then starts the real `<Git>\<build>\bin\git.exe` as a second
 * process, so each git run costs two process starts (about 25 ms each on a
 * Windows PC). The real binary does the same setup itself when MSYSTEM is
 * unset, which is how Git for Windows tells heavy callers to run it. With
 * MSYSTEM set (a brain started from Git Bash) it skips that setup and a
 * `#!/bin/sh` hook cannot start, so the launcher stays. Any other git (Scoop,
 * Chocolatey, a plain git.exe) comes back unchanged.
 */
function preferGitForWindowsBinary(selected: string, env: NodeJS.ProcessEnv = process.env): string {
  if (env.MSYSTEM) return selected;
  const dir = path.win32.dirname(selected);
  const leaf = path.win32.basename(dir).toLowerCase();
  if (path.win32.basename(selected).toLowerCase() !== "git.exe" || (leaf !== "cmd" && leaf !== "bin")) return selected;
  const root = path.win32.dirname(dir);
  for (const build of GIT_FOR_WINDOWS_BUILDS) {
    const real = path.win32.join(root, build, "bin", "git.exe");
    if (real.toLowerCase() !== selected.toLowerCase() && fs.existsSync(real)) return real;
  }
  return selected;
}

export function shouldProbeLoginShellForGit(
  selectedExecutable: string | null,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return selectedExecutable == null
    || (platform === "darwin" && selectedExecutable === "/usr/bin/git");
}

export async function resolveGitExecutable(): Promise<string> {
  if (cachedGitExecutable) return cachedGitExecutable;
  if (gitExecutableResolution) return await gitExecutableResolution;
  gitExecutableResolution = resolveGitExecutableUncached();
  try {
    return await gitExecutableResolution;
  } finally {
    gitExecutableResolution = null;
  }
}

async function resolveGitExecutableUncached(): Promise<string> {
  if (process.env.ADE_GIT_EXECUTABLE && fs.existsSync(process.env.ADE_GIT_EXECUTABLE)) {
    cachedGitExecutable = process.env.ADE_GIT_EXECUTABLE;
    return cachedGitExecutable;
  }
  const candidates = resolveExecutableCandidatesFromKnownLocations(
    process.platform === "win32" ? "git.exe" : "git",
  );
  const resolvedCandidate = selectGitExecutable(candidates);
  // A packaged macOS app can inherit a PATH containing only /usr/bin even
  // though the user's login shell exposes an independent Git via a custom
  // package-manager or version-manager directory. Check that shell before
  // accepting Apple's license-gated Git.
  if (process.platform !== "win32" && shouldProbeLoginShellForGit(resolvedCandidate)) {
    try {
      const shell = process.env.SHELL?.trim() || "/bin/sh";
      const { stdout } = await execFileAsync(shell, ["-lc", "command -v git"], {
        encoding: "utf8",
        timeout: 3_000,
      });
      const out = stdout.trim();
      const isIndependentMacGit = process.platform !== "darwin" || out !== "/usr/bin/git";
      if (out && fs.existsSync(out) && (isIndependentMacGit || !resolvedCandidate)) {
        cachedGitExecutable = isIndependentMacGit ? out : await resolveAppleGitBehindShim() ?? out;
        return cachedGitExecutable;
      }
    } catch {
      // fall through
    }
  }
  if (resolvedCandidate) {
    if (process.platform === "darwin" && resolvedCandidate === "/usr/bin/git") {
      cachedGitExecutable = await resolveAppleGitBehindShim() ?? resolvedCandidate;
    } else if (process.platform === "win32") {
      cachedGitExecutable = preferGitForWindowsBinary(resolvedCandidate);
    } else {
      cachedGitExecutable = resolvedCandidate;
    }
    return cachedGitExecutable;
  }
  // Fall back to bare "git" — spawn will surface the original ENOENT with a
  // clearer pre-check error message wrapped around it.
  cachedGitExecutable = process.platform === "win32" ? "git.exe" : "git";
  return cachedGitExecutable;
}

/**
 * `/usr/bin/git` on macOS is Apple's xcrun shim: every run looks up the
 * developer directory before it starts the real git, which doubled a
 * `git rev-parse HEAD` here (12.5 ms through the shim, 6.2 ms direct). Ask
 * xcrun once where that git is and spawn it directly. When xcrun cannot answer
 * (no Command Line Tools, the Xcode license not accepted), keep the shim so
 * its own message still explains what to install or accept.
 */
async function resolveAppleGitBehindShim(): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("/usr/bin/xcrun", ["--find", "git"], {
      encoding: "utf8",
      timeout: 3_000,
    });
    const found = stdout.trim();
    if (!path.isAbsolute(found) || found === "/usr/bin/git" || !fs.existsSync(found)) return null;
    return found;
  } catch {
    return null;
  }
}

/**
 * Forget a resolved git that has gone away (Xcode moved or deleted,
 * `xcode-select` switched), so the next run resolves again instead of failing
 * until restart.
 */
function forgetMissingGitExecutable(executable: string): void {
  if (cachedGitExecutable === executable && path.isAbsolute(executable) && !fs.existsSync(executable)) {
    cachedGitExecutable = null;
  }
}

/**
 * How every "git is not installed" message starts. ADE writes it (spawn hit
 * ENOENT), so {@link gitCommandError} can tell a machine without git apart.
 */
const GIT_EXECUTABLE_NOT_FOUND = "git executable not found";

function gitExecutableNotFoundMessage(executable: string): string {
  if (process.platform === "darwin") {
    return `${GIT_EXECUTABLE_NOT_FOUND} (tried ${executable}). Install Xcode Command Line Tools or set DAEX_GIT_EXECUTABLE to git's absolute path.`;
  }
  if (process.platform === "win32") {
    return `${GIT_EXECUTABLE_NOT_FOUND} (tried ${executable}). Install Git for Windows or set DAEX_GIT_EXECUTABLE to git's absolute path.`;
  }
  if (process.platform === "linux") {
    return `${GIT_EXECUTABLE_NOT_FOUND} (tried ${executable}). Install git with your package manager or set DAEX_GIT_EXECUTABLE to git's absolute path.`;
  }
  return `${GIT_EXECUTABLE_NOT_FOUND} (tried ${executable}). Install git or set DAEX_GIT_EXECUTABLE to git's absolute path.`;
}

function gitSpawnErrorMessage(error: NodeJS.ErrnoException, opts: GitRunOptions, executable: string): string {
  if (error.code !== "ENOENT") return error.message;
  if (!fs.existsSync(opts.cwd)) {
    return `git working directory not found: ${opts.cwd}`;
  }
  return gitExecutableNotFoundMessage(executable);
}

export type GitRunOptions = {
  cwd: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  maxOutputBytes?: number;
  /**
   * Called for every stderr line as it arrives. Git redraws progress in place
   * with `\r`, so both `\r` and `\n` end a line here. Callers that want
   * checkout progress through a pipe also set `GIT_PROGRESS_DELAY=0`.
   */
  onStderrLine?: (line: string) => void;
  /** Aborting kills the git process tree; the result reports exit code 130. */
  signal?: AbortSignal;
  /** Written to git's stdin, which is then closed (e.g. `check-ignore --stdin`). */
  stdin?: string;
  /**
   * Stops git when it writes nothing to stdout or stderr for this long, even
   * inside `timeoutMs`. Only useful when git prints progress as it works
   * (`--progress` plus `GIT_PROGRESS_DELAY=0`); a quiet command would be
   * stopped while it still works.
   */
  idleTimeoutMs?: number;
  /** What `runGitOrThrow` says when a time limit stops git, instead of git's output. */
  timeoutMessage?: string;
  /** What `runGitOrThrow` says when `signal` stops git, instead of git's output. */
  cancelMessage?: string;
  /**
   * Called just before git is started (after any wait for the executable).
   * Until then git has read nothing, so a caller can let a later ask share
   * this run's answer.
   */
  onStart?: () => void;
};

export type GitRunResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  /** Set with `timedOut` when `idleTimeoutMs` stopped git. */
  stalled?: boolean;
  /** `signal` stopped git. */
  cancelled?: boolean;
  stdoutTruncated?: boolean;
  stderrTruncated?: boolean;
};

export type GitCheckoutProgress = { percent: number; completed: number; total: number };

const GIT_CHECKOUT_PROGRESS_LINE = /Updating files:\s+(\d+)%\s+\((\d+)\/(\d+)\)/;

/** Parses `Updating files:  78% (2104/2700)` from git's stderr progress output. */
export function parseGitCheckoutProgressLine(line: string): GitCheckoutProgress | null {
  const match = GIT_CHECKOUT_PROGRESS_LINE.exec(line);
  if (!match) return null;
  const percent = Number(match[1]);
  const completed = Number(match[2]);
  const total = Number(match[3]);
  if (!Number.isFinite(percent) || !Number.isFinite(completed) || !Number.isFinite(total)) return null;
  return { percent: Math.max(0, Math.min(100, percent)), completed, total };
}

export type GitMergeTreeConflict = {
  path: string;
  conflictType: ConflictFileType;
  markerPreview: string;
};

export type GitMergeTreeResult = GitRunResult & {
  mergeBase: string;
  branchA: string;
  branchB: string;
  conflicts: GitMergeTreeConflict[];
  treeOid: string | null;
  usedMergeBaseFlag: boolean;
  usedWriteTree: boolean;
};

const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const STALE_GIT_INDEX_LOCK_MIN_AGE_MS = 2 * 60_000;
/** What this machine's `git merge-tree` can do, read once per process from its `-h`. */
let mergeTreeCapabilitiesPromise: Promise<{ mergeBaseFlag: boolean; writeTree: boolean }> | null = null;
const activeGitPids = new Set<number>();

function extractIndexLockPath(message: string): string | null {
  const singleQuoteMatch = message.match(/Unable to create '([^']*index\.lock)'/);
  if (singleQuoteMatch?.[1]) return singleQuoteMatch[1];
  const doubleQuoteMatch = message.match(/Unable to create "([^"]*index\.lock)"/);
  return doubleQuoteMatch?.[1] ?? null;
}

async function isIndexLockHeldByProcess(lockPath: string): Promise<boolean> {
  if (activeGitPids.size > 0) return true;
  if (process.platform === "win32") return false;
  try {
    const { stdout } = await execFileAsync("lsof", [lockPath], {
      encoding: "utf8",
      timeout: 2_000,
    });
    return stdout.trim().split(/\r?\n/).length > 1;
  } catch {
    return false;
  }
}

async function recoverStaleIndexLock(lockPath: string): Promise<boolean> {
  try {
    const normalizedPath = path.normalize(lockPath);
    if (path.basename(normalizedPath) !== "index.lock") return false;
    if (!normalizedPath.includes(`${path.sep}.git${path.sep}`)) return false;
    if (!fs.existsSync(lockPath)) return false;
    const stat = fs.statSync(lockPath);
    if (!stat.isFile()) return false;
    if (Date.now() - stat.mtimeMs < STALE_GIT_INDEX_LOCK_MIN_AGE_MS) return false;
    if (await isIndexLockHeldByProcess(lockPath)) return false;
    fs.renameSync(lockPath, `${lockPath}.stale-${Date.now()}`);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return true;
    }
    return false;
  }
}

async function shouldRetryAfterIndexLock(result: GitRunResult): Promise<boolean> {
  if (result.exitCode === 0) return false;
  const message = `${result.stderr}\n${result.stdout}`;
  const lockPath = extractIndexLockPath(message);
  if (!lockPath) return false;
  if (!message.includes("Another git process seems to be running")) return false;
  return await recoverStaleIndexLock(lockPath);
}

/**
 * `decoder` carries a character whose bytes a pipe read split in two into the
 * next chunk. `-z` output holds raw UTF-8 paths, so decoding each chunk alone
 * would turn such a path into one with U+FFFD in it.
 */
function appendChunkWithCap(args: {
  current: string;
  chunk: Buffer;
  currentBytes: number;
  maxBytes: number;
  decoder: StringDecoder;
}): { text: string; bytes: number; truncated: boolean } {
  const { current, chunk, currentBytes, maxBytes, decoder } = args;
  if (maxBytes <= 0 || currentBytes >= maxBytes) {
    return { text: current, bytes: currentBytes, truncated: true };
  }
  const remaining = maxBytes - currentBytes;
  if (chunk.length <= remaining) {
    return {
      text: current + decoder.write(chunk),
      bytes: currentBytes + chunk.length,
      truncated: false
    };
  }
  return {
    text: current + decoder.write(chunk.subarray(0, remaining)),
    bytes: maxBytes,
    truncated: true
  };
}

/** What runGitOnce needs from a child; ChildProcess and OffThreadChild both fit. */
type GitChild = {
  pid?: number;
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals): boolean;
  stdout: { on(event: "data", listener: (data: Buffer | string) => void): unknown };
  stderr: { on(event: "data", listener: (data: Buffer | string) => void): unknown };
  stdin: { on(event: "error", listener: () => void): unknown; end(text: string): unknown };
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "close", listener: (code: number | null) => void): unknown;
  once(event: "spawn", listener: () => void): unknown;
};

function describeIdleLimit(ms: number): string {
  if (ms >= 60_000 && ms % 60_000 === 0) {
    const minutes = ms / 60_000;
    return minutes === 1 ? "1 minute" : `${minutes} minutes`;
  }
  return `${Math.round(ms / 1000)} seconds`;
}

/** The git subcommand, with its verb for the two-word ones (`worktree add`), for a message. */
function gitSubcommandLabel(args: string[]): string {
  const words: string[] = [];
  for (let index = 0; index < args.length && words.length < 2; index += 1) {
    const arg = args[index] ?? "";
    // `-c key=value` and `-C <path>` come before the subcommand.
    if (arg === "-c" || arg === "-C") index += 1;
    else if (!arg.startsWith("-")) words.push(arg);
  }
  const [first, second] = words;
  if (!first) return "";
  return ["worktree", "submodule", "lfs", "stash", "remote"].includes(first) && second ? `${first} ${second}` : first;
}

/**
 * Which git stalled and where it stopped: the subcommand, and its last progress
 * line ("Updating files: 45% (100/220)", "Filtering content: …"), which tells a
 * slow disk from a filter waiting on the network.
 */
function describeStall(args: string[], stderr: string, idleTimeoutMs: number): string {
  const label = gitSubcommandLabel(args);
  const lastLine = stderr.split(/[\r\n]/).map((line) => line.trim()).filter(Boolean).pop()?.slice(0, 160) ?? "";
  return `Git${label ? ` ${label}` : ""} made no progress for ${describeIdleLimit(idleTimeoutMs)}, so ${BRAND.NAME} stopped it.`
    + (lastLine ? ` Its last output was: ${lastLine}` : "");
}

async function runGitOnce(args: string[], opts: GitRunOptions): Promise<GitRunResult> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const maxOutputBytes = Number.isFinite(opts.maxOutputBytes)
    ? Math.max(0, Math.floor(opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES))
    : DEFAULT_MAX_OUTPUT_BYTES;

  // Already cancelled (e.g. while queued for a git slot): never spawn a git
  // that would start writing only to be killed.
  if (opts.signal?.aborted) {
    return { exitCode: 130, stdout: "", stderr: "git was cancelled", cancelled: true };
  }
  const executable = await resolveGitExecutable();
  opts.onStart?.();
  return await new Promise<GitRunResult>((resolve) => {
    // A caller's env wins over GIT_READ_ENV and GIT_NO_PROMPT_ENV.
    const envPatch = { ...GIT_READ_ENV, ...GIT_NO_PROMPT_ENV, ...(opts.env ?? {}) };
    const spawnArgs = [...GIT_CONFIG_OVERRIDE_ARGS, ...args];
    // On Windows, CreateProcess runs on the calling thread, so a git spawned
    // here blocks the event loop for 5-1,000 ms. See offThreadSpawn.ts.
    const child: GitChild = offThreadSpawnEnabled()
      ? spawnOffThread(executable, spawnArgs, {
        cwd: opts.cwd,
        envPatch,
      })
      : spawn(executable, spawnArgs, {
        cwd: opts.cwd,
        env: { ...process.env, ...envPatch },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    const terminateChildTree = () => {
      if (child instanceof OffThreadChild) terminateOffThreadChildTree(child, "SIGKILL");
      else terminateProcessTree(child, "SIGKILL");
    };
    // An off-thread child learns its pid with the "spawn" event; a direct one
    // has it already. Adding it twice is harmless.
    const trackPid = () => {
      if (!settled && typeof child.pid === "number" && child.pid > 0) activeGitPids.add(child.pid);
    };
    child.once("spawn", trackPid);
    // Closed at once: git sees EOF on stdin exactly as it did with "ignore",
    // unless the caller has input for it (`check-ignore --stdin`). EPIPE when
    // git exits before reading it all is reported by the exit code instead.
    child.stdin.on("error", () => {});
    child.stdin.end(opts.stdin ?? "");

    let settled = false;
    trackPid();
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutTruncated = false;
    let stderrTruncated = false;

    let terminationReason: "timeout" | "stall" | "abort" | null = null;
    let terminationFallback: NodeJS.Timeout | null = null;
    const finish = (result: GitRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(onTimeout);
      if (idleTimer) clearTimeout(idleTimer);
      if (terminationFallback) clearTimeout(terminationFallback);
      opts.signal?.removeEventListener("abort", onAbort);
      if (typeof child.pid === "number" && child.pid > 0) {
        activeGitPids.delete(child.pid);
      }
      resolve(result);
    };

    const finishTermination = () => {
      const reason = terminationReason;
      let reasonFields: Partial<GitRunResult> = { cancelled: true };
      if (reason === "timeout") reasonFields = { timedOut: true };
      else if (reason === "stall") reasonFields = { timedOut: true, stalled: true };
      let fallbackStderr = "git was cancelled";
      if (reason === "timeout") fallbackStderr = "git timed out";
      else if (reason === "stall") fallbackStderr = describeStall(args, stderr, opts.idleTimeoutMs ?? 0);
      finish({
        exitCode: reason === "abort" ? 130 : 124,
        stdout,
        // A stalled git's stderr is its progress lines, which explain nothing.
        stderr: reason === "stall" || !stderr.length ? fallbackStderr : stderr,
        ...reasonFields,
        stdoutTruncated,
        stderrTruncated,
      });
    };

    const terminateAndWait = (reason: "timeout" | "stall" | "abort") => {
      if (terminationReason) return;
      terminationReason = reason;
      clearTimeout(onTimeout);
      if (idleTimer) clearTimeout(idleTimer);
      // The off-thread worker does the Windows taskkill synchronously, then
      // reports close. Do not let callers clean up a worktree while Git may
      // still be writing to it. The fallback covers a stuck worker/taskkill.
      terminateChildTree();
      if ((child.exitCode ?? null) !== null || (child.signalCode ?? null) !== null) {
        finishTermination();
        return;
      }
      terminationFallback = setTimeout(finishTermination, 5_000);
    };

    const onTimeout = setTimeout(() => terminateAndWait("timeout"), timeoutMs);
    const idleTimeoutMs = opts.idleTimeoutMs && opts.idleTimeoutMs > 0 ? opts.idleTimeoutMs : null;
    let idleTimer: NodeJS.Timeout | null = null;
    const armIdleTimer = () => {
      if (idleTimeoutMs === null || terminationReason || settled) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => terminateAndWait("stall"), idleTimeoutMs);
    };
    armIdleTimer();

    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    child.stdout.on("data", (d: Buffer | string) => {
      armIdleTimer();
      if (stdoutTruncated) return;
      const chunk = Buffer.isBuffer(d) ? d : Buffer.from(String(d), "utf8");
      const next = appendChunkWithCap({
        current: stdout,
        chunk,
        currentBytes: stdoutBytes,
        maxBytes: maxOutputBytes,
        decoder: stdoutDecoder,
      });
      stdout = next.text;
      stdoutBytes = next.bytes;
      stdoutTruncated = next.truncated;
    });
    let stderrLineBuffer = "";
    child.stderr.on("data", (d: Buffer | string) => {
      armIdleTimer();
      const chunk = Buffer.isBuffer(d) ? d : Buffer.from(String(d), "utf8");
      if (opts.onStderrLine) {
        stderrLineBuffer += chunk.toString("utf8");
        const parts = stderrLineBuffer.split(/[\r\n]/);
        stderrLineBuffer = parts.pop() ?? "";
        for (const part of parts) {
          if (!part.length) continue;
          try {
            opts.onStderrLine(part);
          } catch {
            // A progress observer must never break the git call it watches.
          }
        }
        // A pathological line with no terminator must not grow without bound.
        if (stderrLineBuffer.length > 64 * 1024) stderrLineBuffer = stderrLineBuffer.slice(-4096);
      }
      if (stderrTruncated) return;
      const next = appendChunkWithCap({
        current: stderr,
        chunk,
        currentBytes: stderrBytes,
        maxBytes: maxOutputBytes,
        decoder: stderrDecoder,
      });
      stderr = next.text;
      stderrBytes = next.bytes;
      stderrTruncated = next.truncated;
    });

    const onAbort = () => {
      terminateAndWait("abort");
    };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener("abort", onAbort, { once: true });
    }

    child.on("error", (error) => {
      if (terminationReason) {
        finishTermination();
        return;
      }
      const friendlyMessage = gitSpawnErrorMessage(error as NodeJS.ErrnoException, opts, executable);
      if ((error as NodeJS.ErrnoException).code === "ENOENT") forgetMissingGitExecutable(executable);
      finish({
        exitCode: 1,
        stdout,
        stderr: stderr.length ? stderr : friendlyMessage,
        stdoutTruncated,
        stderrTruncated
      });
    });

    child.on("close", (code) => {
      if (terminationReason) {
        finishTermination();
        return;
      }
      finish({
        exitCode: code ?? 1,
        stdout,
        stderr,
        stdoutTruncated,
        stderrTruncated
      });
    });
  });
}

/**
 * Global ceiling on concurrent `git` processes.
 *
 * Nothing bounded this before. A lane status refresh fans out with an uncapped
 * `Promise.all` per service, and on a 14-lane checkout that peaked at 32
 * simultaneous git processes — linear in lane count, so 40 lanes would reach
 * ~90. Measured spawn costs on that repo are 10-27 ms each, so serializing
 * behind a modest cap costs no meaningful wall time while removing the
 * thundering-herd tail. It matters much more on Windows, where process creation
 * runs 35-100 ms.
 *
 * One shared cap rather than a limit per call site: the fan-outs do not know
 * about each other, which is exactly how 32 happened.
 */
const MAX_CONCURRENT_GIT_PROCESSES = 12;
let runningGitProcesses = 0;
const gitProcessQueue: Array<() => void> = [];

async function acquireGitSlot(): Promise<void> {
  if (runningGitProcesses < MAX_CONCURRENT_GIT_PROCESSES) {
    runningGitProcesses += 1;
    return;
  }
  // The waiter is resolved by releaseGitSlot, which hands its slot over rather
  // than freeing it — so the count stays accurate and never dips below the
  // truth in the window between wake-up and resume. Decrementing first let a
  // caller arriving in that window see an undercount and overshoot the cap.
  await new Promise<void>((resolve) => { gitProcessQueue.push(resolve); });
}

function releaseGitSlot(): void {
  const next = gitProcessQueue.shift();
  if (next) next();
  else runningGitProcesses -= 1;
}

/**
 * The records of `git diff --name-status -z`, in order. A rename or copy
 * (`R100`, `C75`) carries its source in `oldPath`; every other status names
 * one path.
 */
export function parseNameStatusRecords(stdout: string): Array<{ letter: string; path: string; oldPath: string | null }> {
  const tokens = stdout.split("\0");
  const records: Array<{ letter: string; path: string; oldPath: string | null }> = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const letter = (tokens[index] ?? "").trim().charAt(0);
    if (!letter) continue;
    const first = tokens[index + 1] ?? "";
    index += 1;
    if (letter === "R" || letter === "C") {
      const destination = tokens[index + 1] ?? "";
      index += 1;
      if (destination) records.push({ letter, path: destination, oldPath: first });
      continue;
    }
    if (first) records.push({ letter, path: first, oldPath: null });
  }
  return records;
}

/**
 * Refresh a just-created worktree's index once, in the background.
 *
 * `git worktree add` writes the files and then the index in the same second,
 * so git cannot trust any entry's timestamp ("racily clean") and re-reads
 * every file on each status and diff. ADE's reads never write the index back
 * (`GIT_OPTIONAL_LOCKS=0`), so a new lane kept paying that until its first
 * `git add`: measured on this repository (7,800 files), every
 * `status --porcelain` on a new lane took 660 ms, 20-30 ms after the refresh.
 * The refresh waits until just past the second the checkout ended, or its own
 * index would be racy too. A failure (another git holds `index.lock`, the
 * lane was removed meanwhile) changes nothing; the next index write fixes it.
 */
export function refreshNewWorktreeIndexSoon(worktreePath: string): void {
  const msIntoSecond = Date.now() % 1_000;
  const timer = setTimeout(() => {
    if (!fs.existsSync(worktreePath)) return;
    void runGit(["update-index", "-q", "--refresh"], { cwd: worktreePath, timeoutMs: 60_000 }).catch(() => undefined);
  }, 1_000 - msIntoSecond + 50);
  timer.unref?.();
}

export async function runGit(args: string[], opts: GitRunOptions): Promise<GitRunResult> {
  // Mutations skip the queue. The cap exists to bound read fan-out — one
  // refresh issues ~130 reads across services that do not know about each
  // other — and mutations are neither numerous nor interchangeable with it:
  // they are user-initiated, and several run with multi-minute timeouts
  // (`rebase --continue` allows 300s). Queueing a Commit or Push behind a bulk
  // conflict assessment would be a priority inversion the old unbounded code
  // did not have, and it is one gate for every project in a shared brain.
  const mutating = isRefAffectingGitCommand(args);
  if (!mutating) await acquireGitSlot();
  let result: GitRunResult;
  try {
    result = await runGitOnce(args, opts);
    if (await shouldRetryAfterIndexLock(result)) {
      result = await runGitOnce(args, opts);
    }
  } finally {
    if (!mutating) releaseGitSlot();
  }
  // Invalidate on failure as well as success. A rejected push can still have
  // updated a remote-tracking ref, and an aborted rebase leaves HEAD moved — a
  // cache that only drops on success would keep serving the pre-command answer
  // for exactly the commands most likely to have changed it.
  //
  // Invalidating here rather than at each mutation call site is what makes the
  // cache safe to add: nothing has to remember, including code written later
  // and code that shells out through a path nobody mapped.
  if (mutating) {
    // `undefined` when this cwd's repo has not been resolved yet, which drops
    // every repository. Over-invalidating costs a re-read; guessing wrong the
    // other way serves a stale answer.
    invalidateGitRepoCache(knownGitCommonDir(opts.cwd));
  }
  return result;
}

/** The commit sha `ref` resolves to in `cwd`, or null when it does not resolve. */
export async function resolveGitCommit(ref: string, cwd: string, options: { timeoutMs?: number } = {}): Promise<string | null> {
  const trimmed = ref.trim();
  if (!trimmed) return null;
  const result = await runGit(["rev-parse", "--verify", "--quiet", `${trimmed}^{commit}`], {
    cwd,
    timeoutMs: options.timeoutMs ?? 8_000,
  });
  return result.exitCode === 0 ? result.stdout.trim() || null : null;
}

const gitCommonDirByCwd = new Map<string, string>();
const gitCommonDirRetryAtByCwd = new Map<string, number>();
const gitCommonDirInFlight = new Map<string, Promise<string>>();

/**
 * How long a failed common-dir probe is remembered.
 *
 * Neither extreme works. Memoizing a failure forever means one transient
 * timeout silently disables this repo's cache for the process lifetime.
 * Remembering nothing means a repo that genuinely cannot answer re-probes on
 * every single cached read *and* misses the cache — strictly worse than not
 * caching at all. A short window gives up on the repo briefly, then retries.
 */
const GIT_COMMON_DIR_RETRY_MS = 60_000;

/** The memoized common git dir for `cwd`, or undefined if not resolved yet. */
export function knownGitCommonDir(cwd: string): string | undefined {
  return gitCommonDirByCwd.get(pathKey(cwd));
}

/**
 * Absolute common git dir for `cwd` — the directory every lane worktree of one
 * repository shares, and therefore the key everything repo-scoped hangs off.
 *
 * Memoized for the process lifetime on success: a worktree's common dir is
 * fixed when the worktree is created. Returns `""` when the path is not a git
 * repository, which callers treat as "do not cache".
 *
 * Deliberately not `--path-format=absolute`, which needs git 2.31 (2021). Bare
 * `--git-common-dir` answers on every version and may return a path relative to
 * `cwd`, so resolve it here.
 */
export async function gitCommonDirFor(cwd: string): Promise<string> {
  const cacheKey = pathKey(cwd);
  const memo = gitCommonDirByCwd.get(cacheKey);
  if (memo !== undefined) return memo;
  const retryAt = gitCommonDirRetryAtByCwd.get(cacheKey);
  if (retryAt !== undefined && retryAt > Date.now()) return "";
  const existing = gitCommonDirInFlight.get(cacheKey);
  if (existing) return await existing;

  const request = (async () => {
    const res = await runGit(["rev-parse", "--git-common-dir"], {
      cwd,
      timeoutMs: 8_000,
      maxOutputBytes: 8 * 1024,
    });
    const raw = res.exitCode === 0 ? res.stdout.trim() : "";
    if (!raw) {
      gitCommonDirRetryAtByCwd.set(cacheKey, Date.now() + GIT_COMMON_DIR_RETRY_MS);
      return "";
    }
    const resolved = path.resolve(cwd, raw);
    gitCommonDirByCwd.set(cacheKey, resolved);
    gitCommonDirRetryAtByCwd.delete(cacheKey);
    return resolved;
  })().finally(() => {
    if (gitCommonDirInFlight.get(cacheKey) === request) gitCommonDirInFlight.delete(cacheKey);
  });
  gitCommonDirInFlight.set(cacheKey, request);
  return await request;
}

/**
 * Run a read-only git command whose answer is the same for every worktree of
 * the repository, serving it from the repo-scoped cache when it is warm.
 *
 * `key` must describe the question, not the caller — two services asking for
 * the same ref's SHA should collide on purpose.
 */
export async function runGitRepoCached(
  args: string[],
  opts: GitRunOptions,
  cache: { key: string; cacheClass: GitRepoCacheClass },
): Promise<GitRunResult> {
  const commonGitDir = await gitCommonDirFor(opts.cwd);
  return await cachedGitRepoValue<GitRunResult>({
    commonGitDir,
    key: cache.key,
    cacheClass: cache.cacheClass,
    load: () => runGit(args, opts),
  });
}

/**
 * The file a worktree's index lives in. Read from disk when the layout is the
 * plain one git itself writes (a `.git` folder, or a `.git` file whose one
 * `gitdir:` line names the worktree's admin folder) and the index is there;
 * otherwise (an environment that redirects git, anything unusual) asked of
 * git once per worktree. Empty when neither knows.
 */
export async function resolveWorktreeIndexPath(worktreePath: string): Promise<string> {
  if (!process.env.GIT_DIR && !process.env.GIT_INDEX_FILE && !process.env.GIT_COMMON_DIR) {
    try {
      const dotGit = path.join(worktreePath, ".git");
      const stat = await fs.promises.lstat(dotGit);
      let gitDir: string | null = null;
      if (stat.isDirectory()) gitDir = dotGit;
      else if (stat.isFile()) {
        const match = /^gitdir: (.+)$/.exec((await fs.promises.readFile(dotGit, "utf8")).trim());
        if (match?.[1] && !match[1].includes("\n")) gitDir = path.resolve(worktreePath, match[1].trim());
      }
      if (gitDir) {
        const indexPath = path.join(gitDir, "index");
        if ((await fs.promises.stat(indexPath)).isFile()) return indexPath;
      }
    } catch {
      // Fall through to git.
    }
  }
  const res = await runGitRepoCached(
    ["rev-parse", "--git-path", "index"],
    { cwd: worktreePath, timeoutMs: 10_000 },
    { key: `index-path:${worktreePath}`, cacheClass: "stable" },
  ).catch(() => null);
  // Relative to the worktree (`--path-format=absolute` needs git 2.31).
  return res && res.exitCode === 0 && res.stdout.trim() ? path.resolve(worktreePath, res.stdout.trim()) : "";
}

/**
 * A key that changes whenever the answer of a branch listing (`for-each-ref
 * refs/heads refs/remotes` with HEAD and upstream fields) can change: every
 * folder under `refs/heads` and `refs/remotes` (git updates a loose ref by
 * renaming a lock file into place, which moves its folder's mtime),
 * `packed-refs`, this worktree's `HEAD`, and the repository and worktree config. Null when
 * the layout is not the plain one git writes (or the environment redirects
 * git, or refs are in reftable/), so the caller asks git as before.
 */
export async function gitBranchRefsIdentity(worktreePath: string): Promise<string | null> {
  if (process.env.GIT_DIR || process.env.GIT_COMMON_DIR) return null;
  try {
    const dotGit = path.join(worktreePath, ".git");
    const stat = await fs.promises.lstat(dotGit);
    let gitDir: string | null = null;
    if (stat.isDirectory()) gitDir = dotGit;
    else if (stat.isFile()) {
      const match = /^gitdir: (.+)$/.exec((await fs.promises.readFile(dotGit, "utf8")).trim());
      if (match?.[1] && !match[1].includes("\n")) gitDir = path.resolve(worktreePath, match[1].trim());
    }
    const commonDir = await gitCommonDirFor(worktreePath);
    if (!gitDir || !commonDir) return null;
    // A reftable repository (git 2.45+) keeps refs in reftable/ files this key
    // does not read; no key, so the caller asks git every time.
    if (fs.existsSync(path.join(commonDir, "reftable"))) return null;
    const parts: string[] = [];
    const stamp = async (file: string, required: boolean): Promise<boolean> => {
      try {
        const s = await fs.promises.stat(file, { bigint: true });
        parts.push(`${s.ino}:${s.size}:${s.mtimeNs}`);
        return true;
      } catch {
        parts.push("-");
        return !required;
      }
    };
    if (!(await stamp(path.join(gitDir, "HEAD"), true))) return null;
    await stamp(path.join(commonDir, "config"), false);
    await stamp(path.join(gitDir, "config.worktree"), false);
    await stamp(path.join(commonDir, "packed-refs"), false);
    const walk = async (dir: string): Promise<void> => {
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        parts.push("-");
        return;
      }
      await stamp(dir, false);
      for (const entry of entries) if (entry.isDirectory()) await walk(path.join(dir, entry.name));
    };
    await walk(path.join(commonDir, "refs", "heads"));
    await walk(path.join(commonDir, "refs", "remotes"));
    return createHash("sha1").update(parts.join("|")).digest("hex");
  } catch {
    return null;
  }
}

async function fileStamp(file: string): Promise<string | null> {
  try {
    const s = await fs.promises.stat(file, { bigint: true });
    return `${s.ino}:${s.size}:${s.mtimeNs}`;
  } catch {
    return null;
  }
}

/** Every folder under `dir`, stamped (a loose ref update renames a lock file into its folder). */
async function folderTreeStamps(dir: string, parts: string[]): Promise<void> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    parts.push("-");
    return;
  }
  parts.push((await fileStamp(dir)) ?? "-");
  for (const entry of entries) if (entry.isDirectory()) await folderTreeStamps(path.join(dir, entry.name), parts);
}

/**
 * A key that changes whenever `git worktree list --porcelain`, run in the main
 * checkout `repoRoot`, can answer differently: the main `HEAD`, each linked
 * worktree's admin folder (its `HEAD`, its `gitdir` pointer and lock file),
 * whether that worktree's `.git` still exists (git reports a deleted one as
 * prunable), and the branch refs (the listing names each worktree's commit).
 * Null outside the plain layout (`.git` not a folder in `repoRoot`, a
 * redirected `GIT_DIR`, reftable refs), so the caller asks git.
 */
export async function gitWorktreeListIdentity(repoRoot: string): Promise<string | null> {
  if (process.env.GIT_DIR || process.env.GIT_COMMON_DIR) return null;
  try {
    const commonDir = path.join(repoRoot, ".git");
    if (!(await fs.promises.lstat(commonDir)).isDirectory()) return null;
    if (fs.existsSync(path.join(commonDir, "reftable"))) return null;
    const head = await fileStamp(path.join(commonDir, "HEAD"));
    if (!head) return null;
    const parts = [head, (await fileStamp(path.join(commonDir, "packed-refs"))) ?? "-"];
    await folderTreeStamps(path.join(commonDir, "refs", "heads"), parts);
    const adminRoot = path.join(commonDir, "worktrees");
    let names: string[] = [];
    try {
      names = (await fs.promises.readdir(adminRoot, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
    } catch {
      // No linked worktrees.
    }
    parts.push((await fileStamp(adminRoot)) ?? "-");
    for (const name of names) {
      const admin = path.join(adminRoot, name);
      parts.push(name);
      for (const file of ["HEAD", "gitdir", "locked"]) parts.push((await fileStamp(path.join(admin, file))) ?? "-");
      try {
        const pointer = (await fs.promises.readFile(path.join(admin, "gitdir"), "utf8")).trim();
        parts.push(pointer && fs.existsSync(path.resolve(admin, pointer)) ? "present" : "gone");
      } catch {
        parts.push("gone");
      }
    }
    return createHash("sha1").update(parts.join("|")).digest("hex");
  } catch {
    return null;
  }
}

/**
 * The folder and `.git` entry that decide whether a folder is a worktree root.
 * A `.git` folder is identified by its inode alone: its mtime moves on nearly
 * every git command (the index, lock files), which says nothing about the
 * answer. A `.git` file (a linked worktree's pointer) also by size and mtime,
 * since its content is the answer.
 */
async function worktreeRootSignature(worktreePath: string): Promise<string | null> {
  try {
    const [dir, dotGit] = await Promise.all([
      fs.promises.stat(worktreePath, { bigint: true }),
      fs.promises.lstat(path.join(worktreePath, ".git"), { bigint: true }),
    ]);
    const dotGitKey = dotGit.isDirectory() ? `dir:${dotGit.ino}` : `file:${dotGit.ino}:${dotGit.mtimeNs}:${dotGit.size}`;
    return `${dir.dev}:${dir.ino}|${dotGitKey}`;
  } catch {
    return null;
  }
}

const worktreeRootYes = new Map<string, string>();

/**
 * Whether `worktreePath` is a worktree root, from `check` (which runs git), with
 * a yes kept while the folder and its `.git` entry are the same. Only a yes is
 * kept: a no is also what a timeout or a git that failed to start reports, and
 * keeping it would hold the folder unavailable until a restart.
 */
export async function gitWorktreeRootCached(worktreePath: string, check: () => Promise<boolean>): Promise<boolean> {
  if (!worktreePath) return false;
  const key = path.resolve(worktreePath);
  const signature = await worktreeRootSignature(worktreePath);
  if (signature && worktreeRootYes.get(key) === signature) return true;
  const isRoot = await check();
  if (signature && isRoot) worktreeRootYes.set(key, signature);
  else worktreeRootYes.delete(key);
  return isRoot;
}


/** Where and when a read began, so its answer can stand in for another question (`rememberGitRepoResult`). */
export type GitRepoObservation = { commonGitDir: string; epoch: number; askedAtMs: number };

export async function beginGitRepoObservation(cwd: string): Promise<GitRepoObservation> {
  const commonGitDir = await gitCommonDirFor(cwd);
  return { commonGitDir, epoch: gitRepoCacheEpoch(commonGitDir), askedAtMs: Date.now() };
}

/** Serve `key` from `result` for the volatile window of the read that produced it. */
export function rememberGitRepoResult(observation: GitRepoObservation, key: string, result: GitRunResult): void {
  rememberGitRepoValue({ ...observation, key, cacheClass: "volatile", value: result });
}

export function resetGitCommonDirCacheForTests(): void {
  gitCommonDirByCwd.clear();
  gitCommonDirRetryAtByCwd.clear();
  gitCommonDirInFlight.clear();
}

/** `runGitOrThrow` throws this when `timeoutMs` or `idleTimeoutMs` stopped git. */
export class GitTimeoutError extends Error {
  constructor(message: string, readonly stalled: boolean) {
    super(message);
    this.name = "GitTimeoutError";
  }
}

export async function runGitOrThrow(args: string[], opts: GitRunOptions): Promise<string> {
  return gitStdoutOrThrow(await runGit(args, opts), args, opts);
}

/** `runGitOrThrow`'s handling of a result a caller ran itself: stdout, or the error. */
export function gitStdoutOrThrow(res: GitRunResult, args: string[], opts: GitRunOptions): string {
  if (res.cancelled) throw markExpected(new Error(opts.cancelMessage ?? "Git was cancelled."), "user");
  if (res.timedOut) {
    throw new GitTimeoutError(
      opts.timeoutMessage ?? formatGitExecutionError(res.stderr.trim() || `git ${args.join(" ")} timed out`),
      res.stalled === true,
    );
  }
  if (res.exitCode !== 0) {
    throw gitCommandError(res.stderr.trim() || res.stdout.trim() || `git ${args.join(" ")} failed`);
  }
  return res.stdout;
}

/**
 * The error for a failed git command, from its output: a folder git refuses
 * for its owner is a {@link GitUntrustedFolderError}; a machine that cannot
 * run git (no developer tools, the Xcode license, no git installed at all) is
 * marked an expected `environment` failure. `message` replaces the text shown
 * when the caller words it itself; it is not scrubbed, so pass git output in
 * it through `redactGitOutput` (the default already does).
 */
export function gitCommandError(raw: string, message: string = formatGitExecutionError(raw)): Error {
  const ownership = describeGitOwnershipProblem(raw);
  if (ownership) return new GitUntrustedFolderError(ownership);
  const error = new Error(message);
  // A file only the user can delete; the message names it.
  if (windowsReservedFileInGitError(raw)) return markExpected(error, "user");
  const noGit = GIT_TOOLCHAIN_MISSING.test(raw) || raw.startsWith(GIT_EXECUTABLE_NOT_FOUND);
  if (noGit) return markExpected(error, "environment");
  // The remote never answered: no network, a firewall on SSH's port, DNS.
  return GIT_REMOTE_UNREACHABLE.test(raw) ? markExpected(error, "network") : error;
}

/** Git's (and ssh's) words for a remote host it could not reach at all. */
const GIT_REMOTE_UNREACHABLE = /^ssh: connect to host \S+ port \d+: |^ssh: Could not resolve hostname |\bCould not resolve host: |\bFailed to connect to \S+ port \d+/m;

const GIT_UNINDEXABLE_FILE = /unable to index file '([^'\n]+)'/;
/** Device names Windows reserves, with or without an extension (`NUL`, `nul.txt`, `COM1`). */
const WINDOWS_RESERVED_FILE_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;

/**
 * The file in a failed `git add` whose name Windows reserves for a device. No
 * Windows program can open it, so git cannot add it, nor any folder that holds
 * it. It is nearly always made by mistake: `2>NUL` or `> NUL` run in a
 * Unix-style shell (Git Bash, an agent's shell) writes a file of that name
 * instead of discarding the output.
 */
function windowsReservedFileInGitError(raw: string): string | null {
  // Elsewhere these are ordinary names, and git fails on them for other reasons.
  if (process.platform !== "win32") return null;
  const file = GIT_UNINDEXABLE_FILE.exec(raw)?.[1];
  if (!file) return null;
  const name = file.split(/[\\/]/).pop() ?? "";
  return WINDOWS_RESERVED_FILE_NAME.test(name) ? file : null;
}
/**
 * Git's own words when it could not sign in to a remote. With prompts off (see
 * GIT_NO_PROMPT_ENV) these replace a prompt nobody could answer.
 */
const GIT_REMOTE_SIGN_IN_FAILED =
  /terminal prompts disabled|could not read (?:username|password)|authentication failed for|permission denied \(publickey|host key verification failed/i;

/** True when git's output says it could not sign in to the remote. */
export function isGitRemoteSignInFailure(raw: string): boolean {
  return GIT_REMOTE_SIGN_IN_FAILED.test(raw);
}

const GIT_REMOTE_SIGN_IN_HINT =
  `Git could not sign in to the remote, and ${BRAND.NAME} cannot answer a Git sign-in prompt. Sign in on the computer this lane is on. For GitHub over HTTPS, run \`gh auth login\` and then \`gh auth setup-git\` in a terminal there, or add a personal access token in Settings → GitHub, which ${BRAND.NAME} then lends to Git. For SSH, add your key to ssh-agent there and connect once with \`ssh -T git@<host>\` to accept the host key. Then try again.`;

export function formatGitExecutionError(raw: string): string {
  const ownership = describeGitOwnershipProblem(raw);
  if (ownership) return gitOwnershipMessage(ownership);
  const reservedFile = windowsReservedFileInGitError(raw);
  if (reservedFile) {
    const name = (reservedFile.split(/[\\/]/).pop() ?? "").split(".")[0].toUpperCase();
    return `Git can't add "${reservedFile}". Windows reserves the name ${name} for a device, so no program can open that file. `
      + `A command such as "2>NUL" in a Unix-style shell usually makes it by mistake. `
      // Git Bash is a POSIX shell: quoted for it, a folder named `$(…)` stays text.
      + `Delete the file, then try again. In Git Bash, from the project folder, run: rm ${quoteShellArg(reservedFile, { platform: "linux" })}`;
  }
  // Git repeats a remote URL, query and all; a token in it must not reach the message.
  if (GIT_REMOTE_SIGN_IN_FAILED.test(raw)) return `${redactGitOutput(raw)}\n\n${GIT_REMOTE_SIGN_IN_HINT}`;
  if (!XCODE_LICENSE_NOT_AGREED.test(raw)) return redactGitOutput(raw);
  return `${BRAND.NAME} needs Git to open and manage this project. macOS blocked Apple's Git because the Xcode license has not been accepted. This is a Git requirement, not a ${BRAND.NAME} iOS Simulator or code-signing requirement. In Terminal, run \`sudo xcodebuild -license\`, or install Git separately (for example with Homebrew) and restart ${BRAND.NAME}.`;
}

/**
 * Git refused a repository whose folder belongs to another account. Carries
 * the folder so the one flow allowed to fix it — the user opening that folder —
 * can ask them and call {@link trustGitSafeDirectory}. Everything else only
 * shows the message.
 */
export class GitUntrustedFolderError extends Error {
  readonly code = GIT_UNTRUSTED_FOLDER_CODE;
  readonly problem: GitOwnershipProblem;
  constructor(problem: GitOwnershipProblem) {
    super(gitOwnershipMessage(problem));
    this.name = "GitUntrustedFolderError";
    this.problem = problem;
  }
}

export function gitUntrustedFolderProblem(error: unknown): GitOwnershipProblem | null {
  if (error instanceof GitUntrustedFolderError) return error.problem;
  return null;
}

/**
 * {@link parseGitOwnershipError}, plus the owner POSIX git leaves out when it
 * is cheap to know: a folder owned by root (made with sudo) says so. Only a
 * stat — no user-database or PowerShell lookup on this path.
 */
export function describeGitOwnershipProblem(raw: string): GitOwnershipProblem | null {
  const problem = parseGitOwnershipError(raw);
  if (!problem || problem.owner || process.platform === "win32") return problem;
  try {
    if (fs.statSync(problem.path).uid === 0) return { ...problem, owner: "root" };
  } catch {
    // The folder is gone or unreadable; git's path is still the answer.
  }
  return problem;
}

/**
 * Add one folder to the user's global `safe.directory` list — only ever called
 * after the user said yes to trusting that folder. Idempotent: an entry that
 * already names it (case-insensitively for Windows paths) is left alone rather
 * than duplicated. Runs from the home directory, never inside the refused repo.
 */
export async function trustGitSafeDirectory(repoPath: string): Promise<{ spec: string; added: boolean }> {
  const spec = gitSafeDirectorySpec(repoPath);
  if (!spec || spec === "*") throw new Error(`${BRAND.NAME} only trusts a specific folder.`);
  const opts: GitRunOptions = { cwd: os.homedir(), timeoutMs: 10_000 };
  const listed = await runGit(["config", "--global", "--get-all", "safe.directory"], opts);
  // Exit 1 means the key is not set at all, which is fine.
  if (listed.exitCode !== 0 && listed.exitCode !== 1) {
    throw new Error(`${BRAND.NAME} could not read your Git settings: ${listed.stderr.trim() || `exit ${listed.exitCode}`}`);
  }
  const existing = listed.stdout.split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean);
  if (existing.some((entry) => gitSafeDirectorySpecsEqual(entry, spec))) {
    return { spec, added: false };
  }
  const added = await runGit(["config", "--global", "--add", "safe.directory", spec], opts);
  if (added.exitCode !== 0) {
    throw new Error(`${BRAND.NAME} could not update your Git settings: ${added.stderr.trim() || `exit ${added.exitCode}`}`);
  }
  return { spec, added: true };
}

/**
 * Read the HEAD SHA (or null if unavailable) for a given worktree path.
 * Shared across gitOperationsService and laneService.
 */
export async function getHeadSha(worktreePath: string): Promise<string | null> {
  // Shares the repo cache — and the key shape — with conflictService's own HEAD
  // read, which is how the two spawns every lane used to pay become one.
  const res = await runGitRepoCached(
    ["rev-parse", "HEAD"],
    { cwd: worktreePath, timeoutMs: 8_000 },
    { key: `rev-parse:${worktreePath}:HEAD`, cacheClass: "volatile" },
  );
  if (res.exitCode !== 0) return null;
  const sha = res.stdout.trim();
  return sha.length ? sha : null;
}

export function normalizeConflictType(raw: string): ConflictFileType {
  const value = raw.trim().toLowerCase();
  if (value.includes("rename")) return "rename";
  if (value.includes("delete")) return "delete";
  if (value.includes("add")) return "add";
  return "content";
}

function parseMergeTreeConflicts(output: string): GitMergeTreeConflict[] {
  const lines = output.split(/\r?\n/);
  const byPath = new Map<string, GitMergeTreeConflict>();

  const addConflict = (path: string, type: ConflictFileType, markerPreview: string) => {
    const clean = path.trim();
    if (!clean.length) return;
    if (byPath.has(clean)) return;
    byPath.set(clean, { path: clean, conflictType: type, markerPreview });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    // "CONFLICT (rename/delete): a renamed to b in A, but deleted in B." — the
    // file left in the tree is the renamed-to path, b.
    const renameDeleteMatch = line.match(/^CONFLICT \(([^)]*rename[^)]*)\): .+? renamed to (.+?) in .+?, but deleted in /);
    if (renameDeleteMatch) {
      const markerPreview = [lines[i], lines[i + 1], lines[i + 2]].filter(Boolean).join("\n");
      addConflict(renameDeleteMatch[2] ?? "", normalizeConflictType(renameDeleteMatch[1] ?? ""), markerPreview);
      continue;
    }
    // "CONFLICT (modify/delete): a.txt deleted in B and modified in A.  Version A of a.txt left in tree."
    // names the file first; the generic "... in <path>" match would read "tree.".
    const deleteMatch = line.match(/^CONFLICT \(([^)]*delete[^)]*)\): (.+?) deleted in /);
    if (deleteMatch) {
      const markerPreview = [lines[i], lines[i + 1], lines[i + 2]].filter(Boolean).join("\n");
      addConflict(deleteMatch[2] ?? "", normalizeConflictType(deleteMatch[1] ?? ""), markerPreview);
      continue;
    }
    const conflictMatch = line.match(/^CONFLICT \(([^)]+)\): .* in (.+)$/);
    if (conflictMatch) {
      const type = normalizeConflictType(conflictMatch[1] ?? "");
      const path = (conflictMatch[2] ?? "").trim();
      const markerPreview = [lines[i], lines[i + 1], lines[i + 2]].filter(Boolean).join("\n");
      addConflict(path, type, markerPreview);
      continue;
    }

    const autoMergingMatch = line.match(/^Auto-merging (.+)$/);
    if (autoMergingMatch && (lines[i + 1] ?? "").startsWith("CONFLICT")) {
      const next = lines[i + 1] ?? "";
      const typeMatch = next.match(/^CONFLICT \(([^)]+)\):/);
      const type = normalizeConflictType(typeMatch?.[1] ?? "");
      const path = (autoMergingMatch[1] ?? "").trim();
      const markerPreview = [line, next, lines[i + 2]].filter(Boolean).join("\n");
      addConflict(path, type, markerPreview);
    }
  }

  return Array.from(byPath.values());
}

function parseMergeTreeTreeOid(output: string): string | null {
  const first = output
    .replace(/\0/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!first) return null;
  return /^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(first) ? first : null;
}

function looksLikeMergeTreeUsage(output: string): boolean {
  const normalized = output.trim().toLowerCase();
  if (!normalized.length) return false;
  return normalized.includes("usage: git merge-tree")
    || normalized.includes("unknown option")
    || normalized.includes("unknown switch");
}

/**
 * Git before 2.38 has only the legacy trivial-merge form, and answers `-h`,
 * or a `--write-tree` call, with its one-line usage (`usage: git merge-tree
 * <base-tree> <branch1> <branch2>`). A newer git's usage names `--write-tree`.
 */
function looksLikeLegacyOnlyMergeTree(output: string): boolean {
  const normalized = output.toLowerCase();
  return normalized.includes("usage: git merge-tree") && !normalized.includes("--write-tree");
}

const LEGACY_MERGE_TREE_SECTION = /^(merged|added in remote|added in local|added in both|removed in remote|removed in local|removed in both|changed in both)$/;
const LEGACY_MERGE_TREE_ENTRY = /^ {2}(base|our|their|result) +\d+ ([0-9a-f]{40}(?:[0-9a-f]{24})?) (.+)$/i;

/**
 * Conflicts from the legacy `git merge-tree <base> <a> <b>` output: sections
 * headed "changed in both", "added in both", "removed in remote", ..., each
 * listing the base/our/their entries and then a diff of the merged result.
 * A content or add/add conflict carries conflict markers in that diff; a
 * side that removed a file the other side changed is a delete conflict.
 *
 * A section with no diff body and different sides is either a binary file
 * (no markers to print) or a clean merge whose result equals ours. Only the
 * caller can tell them apart, so those come back as `unmarked` candidates.
 */
type LegacyUnmarkedCandidate = { path: string; ourSha: string; theirSha: string; conflictType: ConflictFileType };

function parseLegacyMergeTreeConflicts(output: string): {
  conflicts: GitMergeTreeConflict[];
  unmarked: LegacyUnmarkedCandidate[];
} {
  const conflicts: GitMergeTreeConflict[] = [];
  const unmarked: LegacyUnmarkedCandidate[] = [];
  const seen = new Set<string>();
  const lines = output.split(/\r?\n/);
  let index = 0;
  while (index < lines.length) {
    // Headers sit in column 0; a diff line (" merged", "+removed in remote")
    // never does, so lines are matched as they are, not trimmed.
    const header = lines[index] ?? "";
    if (!LEGACY_MERGE_TREE_SECTION.test(header)) {
      index += 1;
      continue;
    }
    const entries = new Map<string, { sha: string; path: string }>();
    const body: string[] = [];
    index += 1;
    while (index < lines.length && !LEGACY_MERGE_TREE_SECTION.test(lines[index] ?? "")) {
      const line = lines[index] ?? "";
      const entry = LEGACY_MERGE_TREE_ENTRY.exec(line);
      if (entry && body.length === 0) {
        entries.set(entry[1]!.toLowerCase(), { sha: entry[2]!, path: entry[3]! });
      } else {
        body.push(line);
      }
      index += 1;
    }
    const filePath = (entries.get("our") ?? entries.get("their") ?? entries.get("base") ?? entries.get("result"))?.path?.trim();
    if (!filePath || seen.has(filePath)) continue;
    const markerIndex = body.findIndex((line) => /^\+<{7}( |$)/.test(line));
    let conflictType: ConflictFileType | null = null;
    const our = entries.get("our");
    const their = entries.get("their");
    const bothSidesSection = header === "changed in both" || header === "added in both";
    if (
      markerIndex < 0
      && bothSidesSection
      && !body.some((line) => line.trim().length > 0)
      && our && their && our.sha !== their.sha
    ) {
      seen.add(filePath);
      unmarked.push({
        path: filePath,
        ourSha: our.sha,
        theirSha: their.sha,
        conflictType: header === "added in both" ? "add" : "content",
      });
      continue;
    }
    if (markerIndex >= 0) {
      conflictType = header === "added in both" ? "add" : "content";
    } else if (header === "removed in remote" || header === "removed in local") {
      const base = entries.get("base");
      const kept = entries.get(header === "removed in remote" ? "our" : "their");
      if (base && kept && base.sha !== kept.sha) conflictType = "delete";
    }
    if (!conflictType) continue;
    seen.add(filePath);
    const preview = markerIndex >= 0
      ? [header, ...body.slice(markerIndex, markerIndex + 3)].join("\n")
      : header;
    conflicts.push({ path: filePath, conflictType, markerPreview: preview });
  }
  return { conflicts, unmarked };
}

/** Whether git counts the change between two blobs as binary (`-\t-` in numstat). */
async function blobsDifferAsBinary(cwd: string, ourSha: string, theirSha: string, timeoutMs: number): Promise<boolean> {
  const numstat = await runGit(["diff", "--numstat", ourSha, theirSha], { cwd, timeoutMs });
  return numstat.exitCode === 0 && /^-\t-\t/m.test(numstat.stdout);
}

/**
 * The same answer from a git too old for `--write-tree`: the legacy form
 * always exits 0, so its exit code is set from the conflicts it printed (0
 * clean, 1 conflicts), the way callers read `--write-tree`. It writes no
 * tree, so `treeOid` is null. When even that fails, the result names the
 * machine's git version and the version ADE needs.
 */
async function runLegacyGitMergeTree(args: {
  cwd: string;
  mergeBase: string;
  branchA: string;
  branchB: string;
  timeoutMs: number;
}): Promise<GitMergeTreeResult> {
  const base = {
    mergeBase: args.mergeBase,
    branchA: args.branchA,
    branchB: args.branchB,
    treeOid: null,
    usedMergeBaseFlag: false,
    usedWriteTree: false,
  };
  const legacy = args.mergeBase.trim()
    ? await runGit(["merge-tree", args.mergeBase, args.branchA, args.branchB], {
        cwd: args.cwd,
        timeoutMs: args.timeoutMs,
        maxOutputBytes: 32 * 1024 * 1024,
      })
    : null;
  if (legacy && legacy.exitCode === 0 && !legacy.stdoutTruncated) {
    const { conflicts, unmarked } = parseLegacyMergeTreeConflicts(legacy.stdout);
    // A binary file changed on both sides is a conflict with no markers; a
    // text file with no body merged cleanly into ours.
    for (const candidate of unmarked) {
      if (await blobsDifferAsBinary(args.cwd, candidate.ourSha, candidate.theirSha, args.timeoutMs)) {
        conflicts.push({ path: candidate.path, conflictType: candidate.conflictType, markerPreview: "binary file changed on both sides" });
      }
    }
    return { ...legacy, ...base, exitCode: conflicts.length > 0 ? 1 : 0, conflicts };
  }
  // The legacy form ran and failed on its own terms (a timeout, a bad ref,
  // output past the cap): say that, not that git is too old.
  if (legacy) {
    return {
      ...legacy,
      ...base,
      exitCode: legacy.exitCode === 0 ? 128 : legacy.exitCode,
      stderr: legacy.stdoutTruncated
        ? `git merge-tree printed more than ${BRAND.NAME} reads for a conflict check.`
        : legacy.stderr,
      conflicts: [],
    };
  }
  // No merge base: the legacy form needs one, and only --write-tree merges without.
  const version = await runGit(["--version"], { cwd: args.cwd, timeoutMs: 10_000 }).catch(() => null);
  const versionText = version?.exitCode === 0 ? version.stdout.trim().replace(/^git version\s*/i, "") : "";
  return {
    exitCode: 128,
    stdout: "",
    stderr:
      `This machine's git${versionText ? ` (${versionText})` : ""} is too old for ${BRAND.NAME}'s conflict check, ` +
      "which needs git merge-tree --write-tree. Update git to 2.38 or newer.",
    ...base,
    conflicts: [],
  };
}

type MergeTreeCapabilities = { mergeBaseFlag: boolean; writeTree: boolean };

const CURRENT_GIT_MERGE_TREE: MergeTreeCapabilities = { mergeBaseFlag: true, writeTree: true };

/**
 * `--merge-base` arrived in git 2.40 and `--write-tree` in 2.38; `-h` lists
 * both when present. Only a probe that printed git's usage is kept for the
 * process: `runGit` resolves a spawn error or a timeout too, and caching that
 * would pin a wrong answer. Until a probe answers, a current git is assumed,
 * and `runGitMergeTree` corrects it from the real call's usage answer.
 */
async function mergeTreeCapabilities(cwd: string): Promise<MergeTreeCapabilities> {
  if (!mergeTreeCapabilitiesPromise) {
    const probe = (async (): Promise<MergeTreeCapabilities> => {
      const help = await runGit(["merge-tree", "-h"], { cwd, timeoutMs: 10_000 });
      const combined = `${help.stdout}\n${help.stderr}`;
      if (!combined.toLowerCase().includes("usage: git merge-tree")) {
        mergeTreeCapabilitiesPromise = null;
        return CURRENT_GIT_MERGE_TREE;
      }
      return {
        mergeBaseFlag: combined.toLowerCase().includes("--merge-base"),
        writeTree: !looksLikeLegacyOnlyMergeTree(combined),
      };
    })().catch(() => {
      mergeTreeCapabilitiesPromise = null;
      return CURRENT_GIT_MERGE_TREE;
    });
    mergeTreeCapabilitiesPromise = probe;
  }
  return await mergeTreeCapabilitiesPromise;
}

export async function runGitMergeTree(args: {
  cwd: string;
  mergeBase: string;
  branchA: string;
  branchB: string;
  timeoutMs?: number;
  /** `mergeBase` is not the branches' own, so a git that would ignore it must not be asked. */
  exactMergeBase?: boolean;
}): Promise<GitMergeTreeResult> {
  const timeoutMs = args.timeoutMs ?? 45_000;
  const capabilities = await mergeTreeCapabilities(args.cwd);
  if (!capabilities.writeTree || (args.exactMergeBase && !capabilities.mergeBaseFlag)) {
    return await runLegacyGitMergeTree({ ...args, timeoutMs });
  }
  const writeTreeCmd = (mergeBaseFlag: boolean) => mergeBaseFlag
    ? [
        "merge-tree",
        "--write-tree",
        "--messages",
        "--merge-base",
        args.mergeBase,
        args.branchA,
        args.branchB
      ]
    : [
        "merge-tree",
        "--write-tree",
        "--messages",
        args.branchA,
        args.branchB
      ];

  let usedMergeBaseFlag = capabilities.mergeBaseFlag;
  let writeTree = await runGit(writeTreeCmd(usedMergeBaseFlag), { cwd: args.cwd, timeoutMs });
  let combined = `${writeTree.stdout}\n${writeTree.stderr}`;
  // The real call is the final word when the probe could not answer: a git
  // with only the legacy form falls back to it, and one without
  // `--merge-base` (2.38-2.39) runs again without it. Either answer is kept.
  if (looksLikeLegacyOnlyMergeTree(combined)) {
    mergeTreeCapabilitiesPromise = Promise.resolve({ mergeBaseFlag: false, writeTree: false });
    return await runLegacyGitMergeTree({ ...args, timeoutMs });
  }
  if (usedMergeBaseFlag && looksLikeMergeTreeUsage(combined)) {
    mergeTreeCapabilitiesPromise = Promise.resolve({ mergeBaseFlag: false, writeTree: true });
    if (args.exactMergeBase) return await runLegacyGitMergeTree({ ...args, timeoutMs });
    usedMergeBaseFlag = false;
    writeTree = await runGit(writeTreeCmd(false), { cwd: args.cwd, timeoutMs });
    combined = `${writeTree.stdout}\n${writeTree.stderr}`;
  }

  return {
    ...writeTree,
    mergeBase: args.mergeBase,
    branchA: args.branchA,
    branchB: args.branchB,
    conflicts: looksLikeMergeTreeUsage(combined) ? [] : parseMergeTreeConflicts(combined),
    treeOid: parseMergeTreeTreeOid(writeTree.stdout),
    usedMergeBaseFlag,
    usedWriteTree: true
  };
}
