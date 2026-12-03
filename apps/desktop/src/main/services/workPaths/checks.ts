import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { ADE_DIR_NAMES, isUnderAdeDirRelative } from "../../../shared/adeDirNames";
import { runGit, type GitRunResult } from "../git/git";
import { detectInstalledShells } from "../pty/terminalShells";
import { terminateProcessTree } from "../shared/processExecution";
import { signalProcessGroup } from "../shared/utils";
import { WORK_PATH_LEDGER_FILE } from "./store";

const MAX_FINGERPRINT_FILE_BYTES = 16 * 1024 * 1024;
const FILE_HASH_CACHE_LIMIT = 4096;
const ledgerPaths = ADE_DIR_NAMES.flatMap((dir) =>
  ["", "-wal", "-shm", "-journal"].map((suffix) => `:(exclude,top,literal)${dir}/${WORK_PATH_LEDGER_FILE}${suffix}`));
const nonLedger = ["--", ".", ...ledgerPaths];

type FileHash = { stamp: string; value: string };
export type WorkPathCodeFingerprint = { value: string; label: string; sha: string };

function gitOutput(result: GitRunResult, name: string): string {
  if (result.exitCode !== 0 || result.stdoutTruncated) throw new Error(`Could not fingerprint ${name}.`);
  return result.stdout;
}

function missingPath(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
  throw error;
}

export function createWorkPathCodeFingerprinter() {
  const fileHashes = new Map<string, FileHash>();

  async function changedPath(file: string): Promise<string> {
    const stat = await fs.lstat(file, { bigint: true }).catch(missingPath);
    if (!stat) return "deleted";
    const hash = createHash("sha256").update(String(stat.mode));
    if (stat.isSymbolicLink()) hash.update(await fs.readlink(file, { encoding: "buffer" }));
    if (stat.isFile()) {
      const stamp = JSON.stringify([stat.size, stat.mtimeNs, stat.ctimeNs, stat.ino].map(String));
      const cached = fileHashes.get(file);
      if (cached?.stamp === stamp) return cached.value;
      if (stat.size > MAX_FINGERPRINT_FILE_BYTES) throw new Error(`Changed file "${path.basename(file)}" exceeds the 16 MiB fingerprint limit.`);
      let bytes = 0;
      for await (const chunk of createReadStream(file)) {
        bytes += chunk.length;
        if (bytes > MAX_FINGERPRINT_FILE_BYTES) throw new Error(`Changed file "${path.basename(file)}" exceeds the 16 MiB fingerprint limit.`);
        hash.update(chunk);
      }
      const after = await fs.lstat(file, { bigint: true });
      if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs || after.ctimeNs !== stat.ctimeNs || after.ino !== stat.ino) {
        throw new Error(`Changed file "${path.basename(file)}" was edited while it was fingerprinted.`);
      }
      const value = hash.digest("hex");
      fileHashes.delete(file);
      fileHashes.set(file, { stamp, value });
      if (fileHashes.size > FILE_HASH_CACHE_LIMIT) fileHashes.delete(fileHashes.keys().next().value!);
      return value;
    }
    if (stat.isDirectory()) {
      const git = await fs.lstat(path.join(file, ".git")).catch(missingPath);
      if (git?.isDirectory() || git?.isFile()) hash.update((await fingerprint(file)).value);
      else {
        for (const name of (await fs.readdir(file)).sort()) {
          hash.update(JSON.stringify([name, await changedPath(path.join(file, name))]));
        }
      }
    }
    return hash.digest("hex");
  }

  /** Hash the index and dirty working copy, including untracked source and symlinks. */
  async function fingerprint(cwd: string): Promise<WorkPathCodeFingerprint> {
    const opts = { cwd, timeoutMs: 10_000, maxOutputBytes: 8 * 1024 * 1024 };
    const [head, status, index] = await Promise.all([
      runGit(["rev-parse", "--verify", "HEAD"], opts),
      runGit(["--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=none", ...nonLedger], opts),
      runGit(["diff", "--cached", "--raw", "--no-abbrev", "--no-renames", "-z", ...nonLedger], opts),
    ]);
    const entries = gitOutput(status, "git status").split("\0")
      .filter((entry) => entry && !(entry.startsWith("?? ") && isUnderAdeDirRelative(entry.slice(3))));
    const sha = head.exitCode === 128 && !head.timedOut ? "" : gitOutput(head, "HEAD").trim();
    const hash = createHash("sha256").update(JSON.stringify([sha, entries, gitOutput(index, "the git index")]));
    for (const entry of entries) {
      const relative = entry.slice(3).replace(/\/$/, "");
      if (!relative || relative.includes("\uFFFD") || path.isAbsolute(relative) || relative.split("/").includes("..")) {
        throw new Error("Could not fingerprint a changed path.");
      }
      hash.update(JSON.stringify([relative, await changedPath(path.join(cwd, relative))]));
    }
    return { value: hash.digest("hex"), sha, label: `${sha.slice(0, 7) || "No commits yet"}${entries.length ? " + uncommitted changes" : ""}` };
  }

  return fingerprint;
}

export const WORK_PATH_MISSING_SHELL = "Script checks need Git Bash on Windows.";
let windowsBash: string | undefined;
export async function workPathScriptShell(): Promise<string | null> {
  if (process.platform !== "win32") return "/bin/sh";
  windowsBash ??= (await detectInstalledShells()).find((shell) => shell.id === "git-bash")?.path;
  return windowsBash ?? null;
}

const SCRIPT_TIMEOUT_MS = 60_000;
const OUTPUT_TAIL_BYTES = 8_192;

export async function runWorkPathScript(
  shell: string, command: string, cwd: string, pathDirectory: string, signal: AbortSignal,
): Promise<{ passed: boolean; detail: string }> {
  signal.throwIfAborted();
  const shellVariables = new Set(["path", "home", "user", "logname", "lang", "tmp", "temp", "tmpdir", "systemroot", "windir", "comspec", "pathext", "userprofile", "appdata", "localappdata"]);
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => shellVariables.has(name.toLowerCase()) || name.startsWith("LC_"))),
    DAEX_PATH_DIR: process.platform === "win32" ? pathDirectory.replaceAll("\\", "/") : pathDirectory,
  };
  return new Promise((resolve, reject) => {
    const child = spawn(shell, ["-c", command], {
      cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
      detached: process.platform !== "win32",
    });
    let tail = Buffer.alloc(0);
    let reaped = false;
    let timedOut = false;
    const capture = (chunk: Buffer) => {
      tail = Buffer.concat([tail, chunk]).subarray(-OUTPUT_TAIL_BYTES);
    };
    const reap = (forced = false) => {
      if (reaped) return;
      reaped = true;
      if (process.platform === "win32") {
        if (forced) terminateProcessTree(child, "SIGKILL");
      } else if (child.pid !== undefined) {
        try {
          signalProcessGroup(child.pid, "SIGKILL");
        } catch {
          // The group has already exited.
        }
      }
    };
    const abort = () => {
      reap(true);
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const timer = setTimeout(() => { timedOut = true; abort(); }, SCRIPT_TIMEOUT_MS);
    timer.unref();
    const finish = (passed: boolean, summary: string) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (signal.aborted) reject(signal.reason);
      else resolve({ passed: passed && !timedOut, detail: [timedOut ? "Script timed out after 60 seconds." : summary, tail.toString("utf8").trim()].filter(Boolean).join("\n") });
    };
    signal.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", capture);
    child.stderr.on("data", capture);
    child.once("error", (error) => finish(false, error.message));
    child.once("exit", () => reap());
    child.once("close", (code) => finish(code === 0, code === null ? "Script was stopped." : `Script exited with code ${code}.`));
  });
}
