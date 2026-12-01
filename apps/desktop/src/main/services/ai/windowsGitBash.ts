import fs from "node:fs";
import path from "node:path";

/**
 * Git Bash of a Git for Windows install, or null.
 *
 * On Windows, `bash.exe` found on PATH is usually `C:\Windows\System32\bash.exe`,
 * the WSL launcher: commands then run in Linux, against `/mnt/c` paths, with
 * Linux tools. Agents that run shell commands (Pi's `bash` tool, Kimi) need
 * Git Bash instead, so this looks for it by install location only:
 *
 * 1. `<root>\Git\bin\bash.exe` under Program Files, Program Files (x86), and
 *    `%LOCALAPPDATA%\Programs` (Git's "install for me only").
 * 2. The Git for Windows install whose `cmd`, `bin`, `mingw64\bin` or
 *    `usr\bin` directory is on PATH.
 *
 * It returns `<root>\bin\bash.exe`, the launcher that sets up MSYSTEM and PATH,
 * never a `bash.exe` found by name. Lightweight on purpose: the Pi worker
 * bundles it. Never throws.
 */
export function findWindowsGitBash(args?: {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** Reports whether a candidate path is a file on disk. */
  exists?: (candidate: string) => boolean;
}): string | null {
  const platform = args?.platform ?? process.platform;
  if (platform !== "win32") return null;
  const env = args?.env ?? process.env;
  const exists = args?.exists ?? ((candidate: string) => {
    try {
      return fs.statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
  // Windows variable names are case-insensitive, but only on `process.env`
  // itself: a spread copy keeps the real spelling, `ProgramFiles`, and
  // `env.PROGRAMFILES` reads undefined there.
  const windowsVar = (name: string): string | undefined => {
    const upper = name.toUpperCase();
    const key = name in env ? name : Object.keys(env).find((candidate) => candidate.toUpperCase() === upper);
    const value = key === undefined ? undefined : env[key]?.trim();
    return value ? value : undefined;
  };
  const win = path.win32;
  const localAppData = windowsVar("LOCALAPPDATA");
  const installRoots = [
    windowsVar("ProgramFiles"),
    windowsVar("ProgramW6432"),
    windowsVar("ProgramFiles(x86)"),
    localAppData ? win.join(localAppData, "Programs") : undefined,
  ]
    .filter((root): root is string => Boolean(root))
    .map((root) => win.join(root, "Git"));
  const pathRoots: string[] = [];
  for (const dir of (windowsVar("PATH") ?? "").split(";")) {
    const normalized = dir.trim().replace(/^"|"$/g, "").replace(/[\\/]+$/, "");
    if (!normalized) continue;
    const base = win.basename(normalized).toLowerCase();
    const parent = win.dirname(normalized);
    const parentBase = win.basename(parent).toLowerCase();
    if (base === "cmd") pathRoots.push(parent);
    else if (base === "bin" && (parentBase === "mingw64" || parentBase === "usr")) pathRoots.push(win.dirname(parent));
    else if (base === "bin") pathRoots.push(parent);
  }
  const seen = new Set<string>();
  const candidates = [
    ...installRoots.map((root) => ({ root, fromPath: false })),
    ...pathRoots.map((root) => ({ root, fromPath: true })),
  ];
  for (const { root, fromPath } of candidates) {
    const bash = win.join(root, "bin", "bash.exe");
    const key = bash.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (!exists(bash)) continue;
    // A PATH directory names a Git install only when Git is really there, so
    // `<dir>\..\bin\bash.exe` alone is not enough: git.exe must sit beside it.
    if (fromPath && !exists(win.join(root, "cmd", "git.exe")) && !exists(win.join(root, "bin", "git.exe"))) continue;
    return bash;
  }
  return null;
}
