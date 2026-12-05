import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyShellConfigEnv,
  augmentPathWithKnownCliDirs,
  augmentProcessPathWithShellAndKnownCliDirs,
  getPathEnvKey,
  getPathEnvValue,
  onShellPathRefreshed,
  primeShellPathCache,
  readCachedShellConfigEnv,
  readSavedShellPaths,
  saveShellPaths,
  refreshWindowsPersistedPathDirs,
  resolveExecutableCandidatesFromKnownLocations,
  resolveExecutableFromKnownLocations,
  setPathEnvValue,
} from "./cliExecutableResolver";

type ExecFileCallback = (error: Error | null) => void;
const childProcessMock = vi.hoisted(() => ({
  execFile: null as null | ((command: string, args: string[], options: unknown, callback: ExecFileCallback) => void),
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFile: (...args: unknown[]) =>
      childProcessMock.execFile
        ? childProcessMock.execFile(...(args as [string, string[], unknown, ExecFileCallback]))
        : (actual.execFile as (...inner: unknown[]) => unknown)(...args),
  };
});

const originalPlatform = process.platform;
const originalPathDelimiter = path.delimiter;

/**
 * Windows cannot execute an extension-less file, so a fixture that stands in
 * for an installed CLI has to carry a PATHEXT extension there — the same shape
 * `npm i -g` produces (`codex.cmd` next to the `#!/bin/sh` `codex`).
 */
function executableFileName(command: string): string {
  return process.platform === "win32" ? `${command}.cmd` : command;
}

function makeExecutable(filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, "#!/bin/sh\nexit 0\n", "utf8");
  fs.chmodSync(filePath, 0o755);
}

function setPlatform(value: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", {
    value,
    configurable: true,
  });
}

function setPathDelimiter(value: string): void {
  Object.defineProperty(path, "delimiter", {
    value,
    configurable: true,
  });
}

function currentPathDelimiter(): string {
  return process.platform === "win32" ? ";" : path.delimiter;
}

describe("cliExecutableResolver", () => {
  let tempRoot: string | null = null;

  afterEach(() => {
    childProcessMock.execFile = null;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    setPlatform(originalPlatform);
    setPathDelimiter(originalPathDelimiter);
    if (tempRoot) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
      tempRoot = null;
    }
  });

  it("discovers codex from an npm prefix configured in ~/.npmrc", () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-path-"));
    const homeDir = path.join(tempRoot, "home");
    const prefixDir = path.join(homeDir, ".npm-global");
    makeExecutable(path.join(prefixDir, "bin", executableFileName("codex")));
    fs.mkdirSync(homeDir, { recursive: true });
    fs.writeFileSync(path.join(homeDir, ".npmrc"), "prefix=~/.npm-global\n", "utf8");

    // Hide system-installed codex so it doesn't win the known-dirs race.
    const realStatSync = fs.statSync;
    vi.spyOn(fs, "statSync").mockImplementation(((p: fs.PathLike, opts?: any) => {
      const normalizedCandidate = path.normalize(String(p));
      const normalizedTempRoot = path.normalize(tempRoot!);
      const candidateBase = path.parse(normalizedCandidate).name.toLowerCase();
      if (candidateBase === "codex" && !normalizedCandidate.startsWith(normalizedTempRoot)) {
        const err: NodeJS.ErrnoException = new Error("ENOENT");
        err.code = "ENOENT";
        throw err;
      }
      return realStatSync(normalizedCandidate, opts);
    }) as typeof fs.statSync);

    const env = {
      HOME: homeDir,
      PATH: "/usr/bin:/bin",
    };

    expect(resolveExecutableFromKnownLocations("codex", env)).toEqual({
      path: path.join(prefixDir, "bin", executableFileName("codex")),
      source: "known-dir",
    });
  });

  it("augments PATH with npm-global bins discovered from ~/.npmrc", () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-path-"));
    const homeDir = path.join(tempRoot, "home");
    fs.mkdirSync(homeDir, { recursive: true });
    fs.writeFileSync(path.join(homeDir, ".npmrc"), "prefix=~/.npm-global\n", "utf8");

    const nextPath = augmentPathWithKnownCliDirs("/usr/bin:/bin", {
      HOME: homeDir,
      PATH: "/usr/bin:/bin",
    });

    expect(nextPath.split(currentPathDelimiter())).toContain(path.join(homeDir, ".npm-global", "bin"));
  });

  it("keeps both Intel and Apple Silicon Homebrew bins on PATH", () => {
    // Homebrew is a macOS layout claim, and PATH parsing is delimiter-sensitive,
    // so pin the platform instead of inheriting the host's.
    setPlatform("darwin");
    setPathDelimiter(":");
    const nextPath = augmentPathWithKnownCliDirs("/usr/local/bin:/usr/bin:/bin", {
      HOME: "/tmp/ade-home",
      PATH: "/usr/local/bin:/usr/bin:/bin",
    });

    const entries = nextPath.split(currentPathDelimiter());
    expect(entries).toContain("/usr/local/bin");
    expect(entries).toContain("/opt/homebrew/bin");
  });

  it("discovers kimi from ~/.kimi-code/bin when PATH does not include it", () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-kimi-"));
    const homeDir = path.join(tempRoot, "home");
    makeExecutable(path.join(homeDir, ".kimi-code", "bin", executableFileName("kimi")));

    const realStatSync = fs.statSync;
    vi.spyOn(fs, "statSync").mockImplementation(((p: fs.PathLike, opts?: any) => {
      const normalizedCandidate = path.normalize(String(p));
      const normalizedTempRoot = path.normalize(tempRoot!);
      const candidateBase = path.parse(normalizedCandidate).name.toLowerCase();
      if (candidateBase === "kimi" && !normalizedCandidate.startsWith(normalizedTempRoot)) {
        const err: NodeJS.ErrnoException = new Error("ENOENT");
        err.code = "ENOENT";
        throw err;
      }
      return realStatSync(normalizedCandidate, opts);
    }) as typeof fs.statSync);

    expect(resolveExecutableFromKnownLocations("kimi", {
      HOME: homeDir,
      PATH: "/usr/bin:/bin",
    })).toEqual({
      path: path.join(homeDir, ".kimi-code", "bin", executableFileName("kimi")),
      source: "known-dir",
    });
  });

  it("returns all executable candidates in PATH then known-directory order", () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-candidates-"));
    const homeDir = path.join(tempRoot, "home");
    const firstBin = path.join(tempRoot, "first");
    const secondBin = path.join(tempRoot, "second");
    const knownBin = path.join(homeDir, ".local", "bin");
    makeExecutable(path.join(firstBin, executableFileName("git")));
    makeExecutable(path.join(secondBin, executableFileName("git")));
    makeExecutable(path.join(knownBin, executableFileName("git")));

    const realStatSync = fs.statSync;
    vi.spyOn(fs, "statSync").mockImplementation(((p: fs.PathLike, opts?: any) => {
      const normalizedCandidate = path.normalize(String(p));
      if (path.parse(normalizedCandidate).name === "git" && !normalizedCandidate.startsWith(tempRoot!)) {
        const err: NodeJS.ErrnoException = new Error("ENOENT");
        err.code = "ENOENT";
        throw err;
      }
      return realStatSync(normalizedCandidate, opts);
    }) as typeof fs.statSync);

    const candidates = resolveExecutableCandidatesFromKnownLocations("git", {
      HOME: homeDir,
      PATH: [firstBin, secondBin].join(path.delimiter),
    });

    expect(candidates.slice(0, 3)).toEqual([
      { path: path.join(firstBin, executableFileName("git")), source: "path" },
      { path: path.join(secondBin, executableFileName("git")), source: "path" },
      { path: path.join(knownBin, executableFileName("git")), source: "known-dir" },
    ]);
  });

  // Windows reads no login shell, so there is no probe to retry or reuse.
  it.skipIf(process.platform === "win32")("retries a login-shell PATH probe that failed in the background and reuses one that answered", async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-shell-probe-"));
    const answers = path.join(tempRoot, "shell-answers");
    const fakeShell = path.join(tempRoot, "fake-login-shell");
    fs.writeFileSync(
      fakeShell,
      `#!/bin/sh\n[ -f "${answers}" ] || exit 1\nexport PATH="/fake/login/bin:$PATH"\nexec /bin/sh "$@"\n`,
      "utf8",
    );
    fs.chmodSync(fakeShell, 0o755);
    const env = { SHELL: fakeShell, HOME: tempRoot, PATH: `/usr/bin${currentPathDelimiter()}/bin` };
    // The fake shell fails by exiting, never by timing out, so a long timeout
    // only keeps a slow spawn on a loaded machine from being killed.
    const probe = () => augmentProcessPathWithShellAndKnownCliDirs({ env, timeoutMs: 15_000 }).split(currentPathDelimiter());
    let backgroundAnswered!: () => void;
    const answered = new Promise<void>((resolve) => { backgroundAnswered = resolve; });
    const stopListening = onShellPathRefreshed(() => backgroundAnswered());

    try {
      // A shell that fails (a timeout under load, a broken rc file) is not remembered...
      expect(probe()).not.toContain("/fake/login/bin");
      fs.writeFileSync(answers, "", "utf8");
      // ...and the next agent env does not wait on it again: it returns at once
      // without the login PATH...
      expect(probe()).not.toContain("/fake/login/bin");
      // ...and past the short retry gap a background probe retries; once that
      // answers, agent envs get the login PATH.
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(Date.now() + 5_000);
        expect(probe()).not.toContain("/fake/login/bin");
        await answered;
      } finally {
        vi.useRealTimers();
      }
      expect(probe()).toContain("/fake/login/bin");
    } finally {
      stopListening();
    }
    // An answer is reused instead of spawning a shell per turn.
    fs.rmSync(answers);
    expect(probe()).toContain("/fake/login/bin");
  });

  it.skipIf(process.platform === "win32")("reuses a login-shell PATH answer when the caller passes the augmented PATH back in", () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-shell-feedback-"));
    const spawnLog = path.join(tempRoot, "spawns.log");
    const fakeShell = path.join(tempRoot, "fake-login-shell");
    fs.writeFileSync(
      fakeShell,
      `#!/bin/sh\necho spawn >> "${spawnLog}"\nexport PATH="/fake/login/bin:$PATH"\nexec /bin/sh "$@"\n`,
      "utf8",
    );
    fs.chmodSync(fakeShell, 0o755);
    const spawns = () => (fs.existsSync(spawnLog) ? fs.readFileSync(spawnLog, "utf8").split("\n").filter(Boolean).length : 0);
    const env: NodeJS.ProcessEnv = { SHELL: fakeShell, HOME: tempRoot, PATH: `/usr/bin${currentPathDelimiter()}/bin` };

    const first = augmentProcessPathWithShellAndKnownCliDirs({ env });
    const spawnsAfterFirst = spawns();
    // The next call's env carries the PATH the last one produced; it must not re-probe the shell.
    augmentProcessPathWithShellAndKnownCliDirs({ env: { ...env, PATH: first } });
    expect(spawns()).toBe(spawnsAfterFirst);
  });

  it.skipIf(process.platform === "win32")("reads the source-control config dirs in the same shell probe as PATH", () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-shell-config-env-"));
    const spawnLog = path.join(tempRoot, "spawns.log");
    const fakeShell = path.join(tempRoot, "fake-shell");
    // The login profile sets all three (GLab empty); the interactive rc overrides GH.
    fs.writeFileSync(
      fakeShell,
      `#!/bin/sh\necho spawn >> "${spawnLog}"\nexport GH_CONFIG_DIR="/login/gh dir" GLAB_CONFIG_DIR="" AZURE_CONFIG_DIR=/login/azure\n`
        + `[ "$1" = "-ic" ] && export GH_CONFIG_DIR=/interactive/gh\nexec /bin/sh "$@"\n`,
      "utf8",
    );
    fs.chmodSync(fakeShell, 0o755);
    const env: NodeJS.ProcessEnv = { SHELL: fakeShell, HOME: tempRoot, PATH: `/usr/bin${currentPathDelimiter()}/bin` };

    augmentProcessPathWithShellAndKnownCliDirs({ env, includeInteractiveShell: true, timeoutMs: 15_000 });
    const spawns = fs.readFileSync(spawnLog, "utf8").split("\n").filter(Boolean).length;
    expect(spawns).toBe(2);
    // The interactive shell's value wins over the login shell's.
    expect(readCachedShellConfigEnv({ env })).toEqual({
      GH_CONFIG_DIR: "/interactive/gh",
      AZURE_CONFIG_DIR: "/login/azure",
    });
    // Reading them never spawns a shell.
    expect(fs.readFileSync(spawnLog, "utf8").split("\n").filter(Boolean).length).toBe(spawns);

    const cacheFile = path.join(tempRoot, "shell-path-cache.json");
    saveShellPaths(cacheFile);
    const saved = readSavedShellPaths(cacheFile).filter((entry) => entry.shell === fakeShell);
    expect(saved.map((entry) => [entry.flag, entry.env])).toEqual(expect.arrayContaining([
      ["-lc", { GH_CONFIG_DIR: "/login/gh dir", AZURE_CONFIG_DIR: "/login/azure" }],
      ["-ic", { GH_CONFIG_DIR: "/interactive/gh", AZURE_CONFIG_DIR: "/login/azure" }],
    ]));
  });

  it("reads shell PATH cache files from before config dirs were saved, and drops a malformed env only", () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-shell-cache-compat-"));
    const cacheFile = path.join(tempRoot, "shell-path-cache.json");
    const shell = path.join(tempRoot, "zsh");
    fs.writeFileSync(cacheFile, JSON.stringify([
      { shell, flag: "-lc", home: tempRoot, value: "/old/bin" },
      { shell, flag: "-ic", home: tempRoot, value: "/new/bin", env: { GH_CONFIG_DIR: 42, AZURE_CONFIG_DIR: "/az", EVIL: "/x" } },
    ]), "utf8");

    const entries = readSavedShellPaths(cacheFile);
    expect(entries).toEqual([
      { shell, flag: "-lc", home: tempRoot, value: "/old/bin" },
      { shell, flag: "-ic", home: tempRoot, value: "/new/bin", env: { AZURE_CONFIG_DIR: "/az" } },
    ]);
    primeShellPathCache(entries);
    setPlatform("linux");
    expect(readCachedShellConfigEnv({ env: { SHELL: shell, HOME: tempRoot } }))
      .toEqual({ AZURE_CONFIG_DIR: "/az" });
    // Windows runs no POSIX shell probe, so it never takes these from a cache.
    setPlatform("win32");
    expect(readCachedShellConfigEnv({ env: { SHELL: shell, HOME: tempRoot } })).toEqual({});
  });

  it("applies shell config dirs unless the launch env set them, and takes back only its own", () => {
    const target: NodeJS.ProcessEnv = { GH_CONFIG_DIR: "/launch/gh", GLAB_CONFIG_DIR: "" };
    const launchEnv: NodeJS.ProcessEnv = { ...target };
    const applied = {};

    applyShellConfigEnv({
      target,
      launchEnv,
      shellEnv: { GH_CONFIG_DIR: "/shell/gh", GLAB_CONFIG_DIR: "/shell/glab", AZURE_CONFIG_DIR: "/shell/az" },
      applied,
    });
    // An explicit launch value wins; an empty one does not count as set.
    expect(target).toEqual({ GH_CONFIG_DIR: "/launch/gh", GLAB_CONFIG_DIR: "/shell/glab", AZURE_CONFIG_DIR: "/shell/az" });

    // The profile drops both; something else changed Azure's meanwhile and keeps it.
    target.AZURE_CONFIG_DIR = "/someone/else";
    applyShellConfigEnv({ target, launchEnv, shellEnv: {}, applied });
    expect(target).toEqual({ GH_CONFIG_DIR: "/launch/gh", AZURE_CONFIG_DIR: "/someone/else" });
  });

  it("augments PATH with known CLI dirs on Windows", () => {
    setPlatform("win32");
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-path-"));
    const homeDir = path.join(tempRoot, "home");
    const scoopShims = path.join(homeDir, "scoop", "shims");
    fs.mkdirSync(scoopShims, { recursive: true });
    const fakeCodex = path.join(scoopShims, "codex.cmd");
    fs.writeFileSync(fakeCodex, "@echo off\r\n", "utf8");

    const nextPath = augmentProcessPathWithShellAndKnownCliDirs({
      env: {
        USERPROFILE: homeDir,
        HOME: homeDir,
        PATH: "C:\\Windows\\System32",
      },
    });

    expect(nextPath.split(currentPathDelimiter())).toContain(scoopShims);
  });

  it("reads and updates Windows Path without creating duplicate PATH keys", () => {
    setPlatform("win32");
    const env: NodeJS.ProcessEnv = {
      Path: "C:\\Windows\\System32",
    };

    expect(getPathEnvValue(env)).toBe("C:\\Windows\\System32");
    setPathEnvValue(env, "C:\\Tools;C:\\Windows\\System32");

    expect(env.Path).toBe("C:\\Tools;C:\\Windows\\System32");
    expect(env.PATH).toBeUndefined();
  });

  it("prefers the canonical uppercase PATH when case-variant duplicates exist", () => {
    setPlatform("win32");
    // Simulates the pathological case where earlier code set
    // `process.env.PATH = …` on a Windows process that originally inherited
    // only `Path` — leaving both keys with different values. getPathEnvValue
    // must read the updated `PATH` (canonical), not the stale `Path`.
    const env: NodeJS.ProcessEnv = {
      Path: "C:\\Stale",
      PATH: "C:\\Updated",
    };
    expect(getPathEnvValue(env)).toBe("C:\\Updated");

    // setPathEnvValue collapses the duplicate so readers cannot diverge.
    setPathEnvValue(env, "C:\\NextValue");
    expect(env.PATH).toBe("C:\\NextValue");
    expect(env.Path).toBeUndefined();
  });

  it("prefers USERPROFILE over a Git Bash-style HOME for Windows known dirs", () => {
    setPlatform("win32");
    setPathDelimiter(";");
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-path-"));
    const gitBashHome = "/c/Users/Alice";
    const userProfile = "C:\\Users\\Alice";
    const scoopShims = path.join(userProfile, "scoop", "shims");
    const voltaBin = path.join(userProfile, ".volta", "bin");
    const opencodeBin = path.join(userProfile, ".opencode", "bin");
    const realExecutable = path.join(tempRoot, "codex.CMD");
    makeExecutable(realExecutable);

    const realStatSync = fs.statSync;
    vi.spyOn(fs, "statSync").mockImplementation(((candidatePath: fs.PathLike, opts?: any) => {
      const normalizedCandidate = path.normalize(String(candidatePath));
      if (normalizedCandidate.toLowerCase() === path.normalize(path.join(scoopShims, "codex.CMD")).toLowerCase()) {
        return realStatSync(realExecutable, opts);
      }
      const err: NodeJS.ErrnoException = new Error("ENOENT");
      err.code = "ENOENT";
      throw err;
    }) as typeof fs.statSync);
    const realReaddirSync = fs.readdirSync.bind(fs);
    vi.spyOn(fs, "readdirSync").mockImplementation(((directory: fs.PathLike, options?: any) => {
      if (path.normalize(String(directory)).toLowerCase() === path.normalize(scoopShims).toLowerCase()) {
        return ["codex.CMD"] as any;
      }
      return realReaddirSync(directory, options);
    }) as typeof fs.readdirSync);

    const nextPath = augmentPathWithKnownCliDirs("C:\\Windows\\System32", {
      HOME: gitBashHome,
      USERPROFILE: userProfile,
      PATH: "C:\\Windows\\System32",
    });

    expect(nextPath).toContain(scoopShims);
    expect(nextPath).toContain(voltaBin);
    expect(nextPath).toContain(opencodeBin);
    expect(nextPath).not.toContain(path.join(gitBashHome, "scoop", "shims"));
    expect(nextPath).not.toContain(path.join(gitBashHome, ".volta", "bin"));
    expect(nextPath).not.toContain(path.join(gitBashHome, ".opencode", "bin"));

    expect(resolveExecutableFromKnownLocations("codex", {
      HOME: gitBashHome,
      USERPROFILE: userProfile,
      PATH: "C:\\Windows\\System32",
    })).toEqual({
      // The listing and stat mocks model the case-insensitive Windows lookup
      // while preserving the executable's spelling on disk.
      path: path.join(scoopShims, "codex.CMD"),
      source: "known-dir",
    });
  });

  it("resolves Windows executables using PATHEXT suffixes", () => {
    setPlatform("win32");
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-path-"));
    const binDir = path.join(tempRoot, "bin");
    const executablePath = path.join(binDir, "codex.CMD");
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(executablePath, "@echo off\r\n", "utf8");

    const env = {
      PATH: binDir,
      PATHEXT: ".EXE;.CMD;.BAT",
    };

    expect(resolveExecutableFromKnownLocations("codex", env)).toEqual({
      path: executablePath,
      source: "path",
    });
  });

  it("resolves Windows executables from Path when PATH is absent", () => {
    setPlatform("win32");
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-path-"));
    const binDir = path.join(tempRoot, "bin");
    const executablePath = path.join(binDir, "codex.cmd");
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(executablePath, "@echo off\r\n", "utf8");

    const resolved = resolveExecutableFromKnownLocations("codex", {
      Path: binDir,
      PATHEXT: ".CMD;.EXE",
    });
    expect(resolved?.source).toBe("path");
    expect(resolved?.path.toLowerCase()).toBe(executablePath.toLowerCase());
  });

  it("reads the persisted machine and user Path from `reg export`, including non-ASCII folders", async () => {
    setPlatform("win32");
    vi.stubEnv("ADE_DISABLE_OFF_THREAD_SPAWN", "1");
    vi.stubEnv("SystemRoot", String.raw`C:\Windows`);
    // `reg export` writes UTF-16 with a BOM: REG_EXPAND_SZ as `hex(2):` bytes
    // wrapped with `\` continuations, REG_SZ as a quoted string with `\\` escapes.
    const machinePath = String.raw`%SYSTEMROOT%\system32;C:\Users\José\bin;C:\ツール`;
    const hexBytes = [...Buffer.from(`${machinePath}\0`, "utf16le")].map((byte) => byte.toString(16).padStart(2, "0"));
    const hexLines: string[] = [];
    for (let index = 0; index < hexBytes.length; index += 24) hexLines.push(hexBytes.slice(index, index + 24).join(","));
    const exports: Record<string, string> = {
      [String.raw`HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment`]:
        `"ComSpec"="C:\\\\Windows\\\\cmd.exe"\r\n"Path"=hex(2):${hexLines.join(",\\\r\n  ")}\r\n`,
      [String.raw`HKCU\Environment`]:
        `"TEMP"="x"\r\n"Path"="C:\\\\Users\\\\José\\\\AppData\\\\Local\\\\cursor-agent;"\r\n`,
    };
    childProcessMock.execFile = (_command, args, _options, callback) => {
      const [, key, file] = args;
      const body = exports[key!];
      if (body === undefined) return callback(new Error(`unexpected key ${key}`));
      fs.writeFileSync(file!, Buffer.from(`\uFEFFWindows Registry Editor Version 5.00\r\n\r\n[${key}]\r\n${body}`, "utf16le"));
      callback(null);
    };
    // Earlier Windows cases start a background refresh; let it settle first.
    await refreshWindowsPersistedPathDirs();

    await expect(refreshWindowsPersistedPathDirs({ force: true })).resolves.toEqual([
      String.raw`C:\Windows\system32`,
      String.raw`C:\Users\José\bin`,
      String.raw`C:\ツール`,
      String.raw`C:\Users\José\AppData\Local\cursor-agent`,
    ]);

    // A failed read keeps the last answer instead of dropping every folder.
    childProcessMock.execFile = (_command, _args, _options, callback) => callback(new Error("reg failed"));
    await expect(refreshWindowsPersistedPathDirs({ force: true })).resolves.toHaveLength(4);
  });

  it("supports explicit platform overrides on getPathEnvKey/Value and setPathEnvValue", () => {
    const winEnv: NodeJS.ProcessEnv = { Path: String.raw`C:\Windows` };
    expect(getPathEnvKey(winEnv, "win32")).toBe("Path");
    expect(getPathEnvValue(winEnv, "win32")).toBe(String.raw`C:\Windows`);

    setPathEnvValue(winEnv, String.raw`C:\Tools;C:\Windows`, "win32");
    expect(Object.keys(winEnv).filter((k) => k.toLowerCase() === "path")).toEqual(["Path"]);
    expect(winEnv.Path).toBe(String.raw`C:\Tools;C:\Windows`);

    const dupWinEnv: NodeJS.ProcessEnv = { Path: String.raw`C:\Old`, PATH: String.raw`C:\New` };
    setPathEnvValue(dupWinEnv, String.raw`C:\Merged`, "win32");
    expect(Object.keys(dupWinEnv).filter((k) => k.toLowerCase() === "path")).toEqual(["PATH"]);
    expect(dupWinEnv.PATH).toBe(String.raw`C:\Merged`);

    const posixEnv: NodeJS.ProcessEnv = { Path: "/custom", PATH: "/usr/bin" };
    expect(getPathEnvKey(posixEnv, "linux")).toBe("PATH");
    expect(getPathEnvValue(posixEnv, "linux")).toBe("/usr/bin");
  });
});
