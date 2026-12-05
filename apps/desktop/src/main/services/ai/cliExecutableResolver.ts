import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveTrustedWindowsTool } from "../../../../../ade-cli/src/lib/trustedWindowsTools";
import { execFileOffThread, offThreadSpawnEnabled } from "../shared/offThreadSpawn";
import { captureError } from "../../../shared/sentry/capture";

type ResolutionSource = "path" | "known-dir";
const PATH_MARKER_START = "__ADE_PATH_START__";
const PATH_MARKER_END = "__ADE_PATH_END__";
const ENV_MARKER_START = "__ADE_ENV_START__";
const ENV_MARKER_END = "__ADE_ENV_END__";
/** Separates the env values in a shell probe's answer (ASCII unit separator). */
const ENV_VALUE_SEPARATOR = "\u001f";

/**
 * Variables a GUI launch (Dock, Finder, a desktop launcher) misses when the
 * user sets them in a shell profile, read by the same shell probe as PATH.
 * The source-control CLIs keep their sign-in and defaults under these.
 */
export const SHELL_CONFIG_ENV_NAMES = ["GH_CONFIG_DIR", "GLAB_CONFIG_DIR", "AZURE_CONFIG_DIR"] as const;
export type ShellConfigEnvName = (typeof SHELL_CONFIG_ENV_NAMES)[number];
export type ShellConfigEnv = Partial<Record<ShellConfigEnvName, string>>;

/** One shell's answer: its PATH and the non-empty config variables it sets. */
type ShellProbeAnswer = { path: string; env: ShellConfigEnv };

export type ResolvedExecutable = {
  path: string;
  source: ResolutionSource;
};

function* executableCandidatesFromKnownLocations(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): Generator<ResolvedExecutable> {
  const seen = new Set<string>();
  const nextCandidate = (
    candidatePath: string | null,
    source: ResolutionSource,
  ): ResolvedExecutable | null => {
    if (!candidatePath || seen.has(candidatePath)) return null;
    seen.add(candidatePath);
    return { path: candidatePath, source };
  };

  for (const dir of splitPathEntries(getPathEnvValue(env))) {
    const candidate = nextCandidate(resolveFromDirs(command, [dir], env), "path");
    if (candidate) yield candidate;
  }
  for (const dir of getKnownBinDirs(command, env)) {
    const candidate = nextCandidate(resolveFromDirs(command, [dir], env), "known-dir");
    if (candidate) yield candidate;
  }
  // Windows: directories an installer added to the persisted PATH after this
  // process started (see refreshWindowsPersistedPathDirs). Last, so every
  // resolution that worked before is unchanged; this only finds what the
  // inherited PATH and the known install dirs miss.
  for (const dir of cachedWindowsPersistedPathDirs()) {
    const candidate = nextCandidate(resolveFromDirs(command, [dir], env), "path");
    if (candidate) yield candidate;
  }
}

export function resolveExecutableCandidatesFromKnownLocations(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedExecutable[] {
  return [...executableCandidatesFromKnownLocations(command, env)];
}

function getHomeDir(env: NodeJS.ProcessEnv): string {
  const profile = env.USERPROFILE?.trim();
  if (process.platform === "win32") {
    if (profile && profile.length > 0) return profile;
    const home = env.HOME?.trim();
    if (home && home.length > 0) return home;
    return os.homedir();
  }
  const home = env.HOME?.trim();
  if (home && home.length > 0) return home;
  return os.homedir();
}

function uniqueNonEmpty(values: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    out.add(trimmed);
  }
  return [...out];
}

function pathListDelimiter(): string {
  return process.platform === "win32" ? ";" : path.delimiter;
}

export function getPathEnvKey(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== "win32") return "PATH";
  // If multiple case-variants exist (e.g. both `PATH` and `Path` because
  // callers mutated `process.env.PATH` directly while Windows originally
  // set `Path`), prefer the canonical uppercase key so readers do not pick
  // up a stale inherited value.
  const keys = Object.keys(env).filter((key) => key.toLowerCase() === "path");
  if (keys.length === 0) return "Path";
  if (keys.includes("PATH")) return "PATH";
  return keys[0]!;
}

export function getPathEnvValue(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  return env[getPathEnvKey(env, platform)];
}

export function setPathEnvValue(
  env: NodeJS.ProcessEnv,
  value: string,
  platform: NodeJS.Platform = process.platform,
): void {
  const key = getPathEnvKey(env, platform);
  if (platform === "win32") {
    for (const existing of Object.keys(env)) {
      if (existing.toLowerCase() === "path" && existing !== key) {
        delete env[existing];
      }
    }
  }
  env[key] = value;
}

function expandHomePath(input: string, homeDir: string): string {
  if (input === "~") return homeDir;
  if (input.startsWith("~/")) return path.join(homeDir, input.slice(2));
  return input;
}

function parseNpmPrefix(line: string, homeDir: string): string | null {
  const match = line.match(/^\s*prefix\s*=\s*(.+?)\s*$/);
  if (!match) return null;
  const raw = match[1].trim().replace(/^['"]|['"]$/g, "");
  if (!raw) return null;
  return expandHomePath(raw, homeDir);
}

/**
 * How long a shell PATH or npm prefix read is reused. Both are read on every
 * agent env build -- the shell one by spawning a login shell synchronously,
 * which stalled the brain's event loop (and every chat's status with it) for
 * each turn. Neither changes between turns; an edited rc file shows up within
 * a minute.
 */
const ENVIRONMENT_PROBE_TTL_MS = 60_000;
const ENVIRONMENT_PROBE_CACHE_MAX = 32;
const npmPrefixBinDirsCache = new Map<string, { at: number; value: string[] }>();
const shellPathCache = new Map<string, { at: number; value: ShellProbeAnswer }>();

function rememberProbe<T>(cache: Map<string, { at: number; value: T }>, key: string, value: T): void {
  if (cache.size >= ENVIRONMENT_PROBE_CACHE_MAX && !cache.has(key)) cache.clear();
  cache.set(key, { at: Date.now(), value });
}

function memoizeProbe<T>(cache: Map<string, { at: number; value: T }>, key: string, read: () => T): T {
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < ENVIRONMENT_PROBE_TTL_MS) return cached.value;
  const value = read();
  rememberProbe(cache, key, value);
  return value;
}

function readNpmPrefixBinDirs(env: NodeJS.ProcessEnv): string[] {
  const homeDir = getHomeDir(env);
  return memoizeProbe(npmPrefixBinDirsCache, homeDir, () => readNpmPrefixBinDirsUncached(homeDir));
}

function readNpmPrefixBinDirsUncached(homeDir: string): string[] {
  const rcPaths = [
    path.join(homeDir, ".npmrc"),
    path.join(homeDir, ".config", "npm", "npmrc"),
  ];
  const prefixes = new Set<string>();

  for (const rcPath of rcPaths) {
    try {
      const raw = fs.readFileSync(rcPath, "utf8");
      for (const line of raw.split(/\r?\n/)) {
        const prefix = parseNpmPrefix(line, homeDir);
        if (prefix) prefixes.add(prefix);
      }
    } catch {
      // Ignore unreadable npmrc files.
    }
  }

  return uniqueNonEmpty(
    [...prefixes].flatMap((prefix) =>
      process.platform === "win32"
        ? [prefix, path.join(prefix, "bin")]
        : [path.join(prefix, "bin")],
    ),
  );
}

function getWindowsKnownBinDirs(env: NodeJS.ProcessEnv, command: string): string[] {
  const homeDir = getHomeDir(env);
  const localAppData = env.LOCALAPPDATA?.trim();
  const appData = env.APPDATA?.trim();
  const programFiles = env.ProgramFiles?.trim();
  const programFilesX86 = env["ProgramFiles(x86)"]?.trim();
  const programData = env.ProgramData?.trim();
  const scoop = env.SCOOP?.trim();
  const bunInstall = env.BUN_INSTALL?.trim();
  const voltaHome = env.VOLTA_HOME?.trim();
  const pnpmHome = env.PNPM_HOME?.trim();
  const asdfDataDir = env.ASDF_DATA_DIR?.trim();
  const codexInstallDir = env.CODEX_INSTALL_DIR?.trim();

  return uniqueNonEmpty([
    // `npm i -g` writes `<cmd>.cmd` / `<cmd>.ps1` shims straight into %APPDATA%\npm.
    appData ? path.join(appData, "npm") : "",
    // Standalone/native installers put per-tool binaries under %LOCALAPPDATA%\Programs
    // or %ProgramFiles%, either directly in the tool directory or in its `bin`.
    // Claude Code's Windows installer instead uses %USERPROFILE%\.local\bin
    // (`claude.exe`), and WinGet publishes shims into the WinGet\Links dir — both
    // are listed below.
    ...(localAppData
      ? [
          path.join(localAppData, "Programs", command),
          path.join(localAppData, "Programs", command, "bin"),
        ]
      : []),
    ...(programFiles
      ? [
          path.join(programFiles, command),
          path.join(programFiles, command, "bin"),
        ]
      : []),
    localAppData ? path.join(localAppData, "Programs", "cursor", "resources", "app", "bin") : "",
    localAppData ? path.join(localAppData, "Programs", "Microsoft VS Code", "bin") : "",
    localAppData ? path.join(localAppData, "Microsoft", "WinGet", "Links") : "",
    programFiles ? path.join(programFiles, "cursor", "resources", "app", "bin") : "",
    programFiles ? path.join(programFiles, "Microsoft VS Code", "bin") : "",
    programFiles ? path.join(programFiles, "Git", "cmd") : "",
    programFiles ? path.join(programFiles, "nodejs") : "",
    programFilesX86 ? path.join(programFilesX86, "Microsoft VS Code", "bin") : "",
    programData ? path.join(programData, "chocolatey", "bin") : "",
    scoop ? path.join(scoop, "shims") : path.join(homeDir, "scoop", "shims"),
    path.join(homeDir, ".local", "bin"),
    path.join(homeDir, ".npm-global", "bin"),
    path.join(homeDir, ".yarn", "bin"),
    path.join(homeDir, ".config", "yarn", "global", "node_modules", ".bin"),
    localAppData ? path.join(localAppData, "pnpm") : "",
    path.join(homeDir, ".pnpm-global", "bin"),
    path.join(homeDir, ".bun", "bin"),
    path.join(homeDir, ".opencode", "bin"),
    path.join(homeDir, ".volta", "bin"),
    path.join(homeDir, ".asdf", "shims"),
    path.join(homeDir, ".asdf", "bin"),
    path.join(homeDir, ".nvm", "current", "bin"),
    path.join(homeDir, ".mise", "shims"),
    path.join(homeDir, ".mise", "bin"),
    path.join(homeDir, "bin"),
    bunInstall ? path.join(bunInstall, "bin") : "",
    voltaHome ? path.join(voltaHome, "bin") : "",
    pnpmHome || "",
    asdfDataDir ? path.join(asdfDataDir, "shims") : "",
    ...readNpmPrefixBinDirs(env),
    // Codex's standalone Windows installer (chatgpt.com/codex/install.ps1)
    // unpacks to $CODEX_HOME\packages\standalone\current and exposes the binary
    // through %CODEX_INSTALL_DIR%, defaulting to
    // %LOCALAPPDATA%\Programs\OpenAI\Codex\bin. It prepends that to the
    // *persisted* user PATH, which an already-running ADE never sees — so a PATH
    // lookup alone reports a real install as absent. macOS needs no equivalent
    // entry: the Unix default is $HOME/.local/bin, already listed above.
    command === "codex" ? (codexInstallDir || "") : "",
    command === "codex" && localAppData
      ? path.join(localAppData, "Programs", "OpenAI", "Codex", "bin")
      : "",
    command === "kimi" ? path.join(homeDir, ".kimi-code", "bin") : "",
    command === "kimi" && env.KIMI_CODE_HOME?.trim()
      ? path.join(env.KIMI_CODE_HOME.trim(), "bin")
      : "",
    // Cursor's Windows installer (cursor.com/install, PowerShell) writes
    // `agent.cmd`/`cursor-agent.cmd` (+ `.ps1`) into %LOCALAPPDATA%\cursor-agent
    // and adds that directory to the persisted user PATH only.
    (command === "agent" || command === "cursor-agent") && localAppData
      ? path.join(localAppData, "cursor-agent")
      : "",
  ]);
}

/**
 * The PATH a new Windows process would get today, from the registry.
 *
 * A process inherits PATH once, at launch. An installer that adds its bin dir
 * to the persisted user or machine PATH (Cursor's `agent`, Copilot via WinGet,
 * Codex's standalone installer) therefore stays invisible to an ADE — desktop
 * main or the long-lived brain — that was already running, and every such CLI
 * reads as "not installed" until ADE restarts. Explorer and new terminals pick
 * the change up from `HKCU\Environment` and the machine-wide `Session Manager\
 * Environment`; so does this.
 *
 * Read with `reg.exe` (two processes, in parallel, off the event loop where the
 * off-thread spawner is on) and reused for {@link WINDOWS_PERSISTED_PATH_TTL_MS}.
 * The synchronous readers never spawn: they take the cached answer and start a
 * background refresh when it is missing or stale, so a cold first call sees
 * only the inherited PATH. Detection paths that can wait call
 * {@link refreshWindowsPersistedPathDirs} first. macOS/Linux: always empty.
 */
const WINDOWS_PERSISTED_PATH_TTL_MS = 30_000;
const WINDOWS_PERSISTED_PATH_TIMEOUT_MS = 5_000;
const WINDOWS_PERSISTED_PATH_KEYS = [
  "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
  "HKCU\\Environment",
] as const;
let windowsPersistedPath: { at: number; dirs: string[] } | null = null;
let windowsPersistedPathRead: Promise<string[]> | null = null;

/**
 * The raw (unexpanded) `Path` value from a `reg export` file: UTF-16, values
 * wrapped with `\` continuations, `REG_SZ` as a quoted string and
 * `REG_EXPAND_SZ` as `hex(2):` UTF-16 bytes.
 */
function parseRegExportPathValue(text: string): string | null {
  const joined = text.replace(/^\uFEFF/, "").replace(/\\\r?\n\s*/g, "");
  const line = joined.split(/\r?\n/).find((entry) => /^"path"=/i.test(entry));
  if (!line) return null;
  const raw = line.slice(line.indexOf("=") + 1).trim();
  if (raw.startsWith('"') && raw.endsWith('"')) return raw.slice(1, -1).replace(/\\(["\\])/g, "$1");
  const hex = /^hex\(2\):(.*)$/i.exec(raw);
  if (!hex) return null;
  const bytes = Buffer.from(hex[1]!.split(",").filter(Boolean).map((byte) => Number.parseInt(byte, 16)));
  return bytes.toString("utf16le").replace(/\0+$/, "");
}

/** Expand `%VAR%` references the way Explorer does, case-insensitively; unknown ones stay literal. */
function expandWindowsEnvReferences(value: string, env: NodeJS.ProcessEnv): string {
  const lookup = new Map<string, string>();
  for (const [key, entry] of Object.entries(env)) {
    if (typeof entry === "string") lookup.set(key.toLowerCase(), entry);
  }
  return value.replace(/%([^%;]+)%/g, (whole, name: string) => lookup.get(name.toLowerCase()) ?? whole);
}

/**
 * Reads `Path` under `key` through `reg export`, which writes UTF-16 to a
 * file. `reg query` writes to a pipe in the console's OEM code page and
 * mangles a folder such as `C:\\Users\\José` or one in Japanese; changing the
 * code page first would change it for the console of a terminal the brain
 * was started from, too.
 */
async function queryRegistryPathValue(key: string): Promise<string | null> {
  let regExe = "reg.exe";
  try {
    regExe = resolveTrustedWindowsTool("reg");
  } catch {
    // Non-standard install: fall back to the PATH spelling.
  }
  const file = path.join(os.tmpdir(), `ade-path-${process.pid}-${randomUUID()}.reg`);
  const args = ["export", key, file, "/y"];
  try {
    const exitCode = offThreadSpawnEnabled()
      ? (await execFileOffThread(regExe, args, { timeoutMs: WINDOWS_PERSISTED_PATH_TIMEOUT_MS })).exitCode
      : await new Promise<number | null>((resolve) => {
        try {
          execFile(regExe, args, { timeout: WINDOWS_PERSISTED_PATH_TIMEOUT_MS, windowsHide: true }, (error) => {
            resolve(error ? null : 0);
          });
        } catch {
          resolve(null);
        }
      });
    if (exitCode !== 0) return null;
    return parseRegExportPathValue((await fs.promises.readFile(file)).toString("utf16le"));
  } catch {
    return null;
  } finally {
    await fs.promises.rm(file, { force: true }).catch(() => undefined);
  }
}

/**
 * The persisted machine + user PATH directories (machine first, as Windows
 * builds a new process's PATH), refreshed when older than the TTL. Never
 * rejects; a failed read keeps the previous answer.
 */
export function refreshWindowsPersistedPathDirs(options: { force?: boolean } = {}): Promise<string[]> {
  if (process.platform !== "win32") return Promise.resolve([]);
  if (
    !options.force
    && windowsPersistedPath
    && Date.now() - windowsPersistedPath.at < WINDOWS_PERSISTED_PATH_TTL_MS
  ) {
    return Promise.resolve(windowsPersistedPath.dirs);
  }
  if (windowsPersistedPathRead) return windowsPersistedPathRead;
  const read = (async () => {
    try {
      const values = await Promise.all(WINDOWS_PERSISTED_PATH_KEYS.map((key) => queryRegistryPathValue(key)));
      if (values.every((value) => value === null)) {
        // Keep the last answer; retry after another TTL rather than on every call.
        if (windowsPersistedPath) windowsPersistedPath.at = Date.now();
        else windowsPersistedPath = { at: Date.now(), dirs: [] };
        return windowsPersistedPath.dirs;
      }
      const dirs = uniqueNonEmpty(
        values.flatMap((value) => splitPathEntries(value ? expandWindowsEnvReferences(value, process.env) : undefined)),
      );
      windowsPersistedPath = { at: Date.now(), dirs };
      return dirs;
    } catch {
      if (!windowsPersistedPath) windowsPersistedPath = { at: Date.now(), dirs: [] };
      return windowsPersistedPath.dirs;
    } finally {
      windowsPersistedPathRead = null;
    }
  })();
  windowsPersistedPathRead = read;
  return read;
}

/** Cached persisted PATH dirs; starts a background refresh when missing or stale. Never spawns synchronously. */
function cachedWindowsPersistedPathDirs(): string[] {
  if (process.platform !== "win32") return [];
  const current = windowsPersistedPath;
  if (!current || Date.now() - current.at >= WINDOWS_PERSISTED_PATH_TTL_MS) {
    void refreshWindowsPersistedPathDirs();
  }
  return current?.dirs ?? [];
}

function getUnixLikeKnownBinDirs(env: NodeJS.ProcessEnv, command: string): string[] {
  const homeDir = getHomeDir(env);
  const bunInstall = env.BUN_INSTALL?.trim();
  const voltaHome = env.VOLTA_HOME?.trim();
  const pnpmHome = env.PNPM_HOME?.trim();
  const asdfDataDir = env.ASDF_DATA_DIR?.trim();

  return uniqueNonEmpty([
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/local/sbin",
    "/usr/bin",
    "/bin",
    path.join(homeDir, ".local", "bin"),
    path.join(homeDir, ".npm-global", "bin"),
    path.join(homeDir, ".yarn", "bin"),
    path.join(homeDir, ".config", "yarn", "global", "node_modules", ".bin"),
    path.join(homeDir, "Library", "pnpm"),
    path.join(homeDir, ".pnpm-global", "bin"),
    path.join(homeDir, ".bun", "bin"),
    path.join(homeDir, ".opencode", "bin"),
    path.join(homeDir, ".volta", "bin"),
    path.join(homeDir, ".asdf", "shims"),
    path.join(homeDir, ".asdf", "bin"),
    path.join(homeDir, ".nvm", "current", "bin"),
    path.join(homeDir, ".mise", "shims"),
    path.join(homeDir, ".mise", "bin"),
    path.join(homeDir, "bin"),
    bunInstall ? path.join(bunInstall, "bin") : "",
    voltaHome ? path.join(voltaHome, "bin") : "",
    pnpmHome || "",
    asdfDataDir ? path.join(asdfDataDir, "shims") : "",
    ...readNpmPrefixBinDirs(env),
    command === "codex" ? "/Applications/Codex.app/Contents/Resources" : "",
    command === "kimi" ? path.join(homeDir, ".kimi-code", "bin") : "",
    command === "kimi" && env.KIMI_CODE_HOME?.trim()
      ? path.join(env.KIMI_CODE_HOME.trim(), "bin")
      : "",
  ]);
}

function getKnownBinDirs(
  command: string,
  env: NodeJS.ProcessEnv,
): string[] {
  return process.platform === "win32"
    ? getWindowsKnownBinDirs(env, command)
    : getUnixLikeKnownBinDirs(env, command);
}

export function isExecutableFile(candidatePath: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    const stat = fs.statSync(candidatePath);
    return stat.isFile() && (platform === "win32" || (stat.mode & 0o111) !== 0);
  } catch {
    return false;
  }
}

/** Windows launcher extensions, in the order Windows itself would try them. */
export function windowsExecutableExtensions(env: NodeJS.ProcessEnv = process.env): string[] {
  // PATHEXT is conventionally uppercase while the files on disk are lowercase
  // (`claude.exe`, `codex.cmd`). Normalize so resolved paths match the real
  // filename; NTFS lookups are case-insensitive either way.
  const pathext = uniqueNonEmpty((env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";"))
    .map((ext) => (ext.startsWith(".") ? ext : `.${ext}`).toLowerCase());
  // PATHEXT never lists .PS1 (PowerShell resolves scripts itself), but a
  // PowerShell-only shim is still a real, launchable install. Try it last so a
  // .exe/.cmd sibling always wins — those run under cmd.exe, .ps1 does not.
  if (!pathext.some((ext) => ext.toLowerCase() === ".ps1")) pathext.push(".ps1");
  return pathext;
}

/**
 * Windows directory listings, reused for a few seconds.
 *
 * Matching against a listing also reports the name as it is spelled on disk:
 * NTFS lookups ignore case, so `codex.cmd` resolves against `codex.CMD`, and the
 * resolved path is surfaced in Settings and handed to other tools.
 *
 * Probing `<dir>\<command><ext>` for every PATHEXT extension in both casings
 * is 26 `stat` calls per directory, and a miss walks every PATH entry plus the
 * known install dirs. Measured on a Windows PC with an 80-entry PATH: resolving
 * the 14 CLIs ADE looks for took 29,536 `stat` calls and ~450 ms, on the
 * brain's event loop, on every provider detection pass. One `readdir` per
 * directory answers every candidate name for every command, in the casing on
 * disk. Ten seconds covers a detection pass; a CLI installed since is found on
 * the next pass, or at once after {@link invalidateExecutableLookupCache}.
 */
const WINDOWS_DIR_LISTING_TTL_MS = 10_000;
const windowsDirListings = new Map<string, { expiresAt: number; names: Map<string, string> }>();

function windowsDirEntries(dir: string): Map<string, string> {
  const now = Date.now();
  const cached = windowsDirListings.get(dir);
  if (cached && cached.expiresAt > now) return cached.names;
  const names = new Map<string, string>();
  try {
    for (const entry of fs.readdirSync(dir)) {
      const key = entry.toLowerCase();
      if (!names.has(key)) names.set(key, entry);
    }
  } catch {
    // Missing or unreadable: nothing resolves here.
  }
  windowsDirListings.set(dir, { expiresAt: now + WINDOWS_DIR_LISTING_TTL_MS, names });
  return names;
}

/** Forget cached directory listings, e.g. before a forced provider re-detection. */
export function invalidateExecutableLookupCache(): void {
  windowsDirListings.clear();
}

function resolveFromWindowsDir(command: string, dir: string, extensions: readonly string[]): string | null {
  const entries = windowsDirEntries(dir);
  if (entries.size === 0) return null;
  const candidateNames = extensions.length > 0 ? extensions.map((ext) => `${command}${ext}`) : [command];
  for (const name of candidateNames) {
    const actual = entries.get(name.toLowerCase());
    if (!actual) continue;
    const candidatePath = path.join(dir, actual);
    if (isExecutableFile(candidatePath)) return candidatePath;
  }
  return null;
}

function resolveFromDirs(
  command: string,
  dirs: Iterable<string>,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (process.platform === "win32") {
    // Windows cannot execute an extension-less file. `npm i -g` drops three
    // shims side by side — `codex` (a `#!/bin/sh` script for Git Bash),
    // `codex.cmd` and `codex.ps1` — and only the latter two are launchable
    // here. Trying `path.join(dir, command)` first therefore handed callers the
    // sh script: ADE's own spawns survived it because `resolveCliSpawnInvocation`
    // wraps extension-less commands in `cmd.exe`, which re-applies PATHEXT, but
    // every consumer that spawns the resolved path directly (the Claude Agent
    // SDK via `pathToClaudeCodeExecutable`, node-pty, provider SDKs) gets ENOENT.
    // Resolve the way Windows does: PATHEXT only, in PATHEXT order, reported
    // in the casing on disk (case-insensitive match, so a case-sensitive
    // directory resolves too).
    const extensions = path.extname(command).length > 0 ? [] : windowsExecutableExtensions(env);
    for (const dir of dirs) {
      const resolved = resolveFromWindowsDir(command, dir, extensions);
      if (resolved) return resolved;
    }
    return null;
  }

  // On other platforms the bare name is the executable.
  for (const dir of dirs) {
    const candidatePath = path.join(dir, command);
    if (isExecutableFile(candidatePath)) return candidatePath;
  }
  return null;
}

export function splitPathEntries(pathValue: string | undefined): string[] {
  if (!pathValue) return [];
  return uniqueNonEmpty(pathValue.split(pathListDelimiter()));
}

export function mergePathEntries(...values: Array<string | undefined | null>): string {
  return uniqueNonEmpty(values.flatMap((value) => splitPathEntries(value ?? undefined))).join(pathListDelimiter());
}

export function augmentPathWithKnownCliDirs(
  pathValue: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return mergePathEntries(
    pathValue,
    ...["claude", "codex", "agent", "cursor-agent", "droid", "opencode"].map((command) =>
      getKnownBinDirs(command, env).join(pathListDelimiter())),
  );
}

function shellProbeKey(shellPath: string, shellFlag: "-lc" | "-ic", home: string): string {
  return [shellPath, shellFlag, home].join(SHELL_PATH_KEY_SEPARATOR);
}

function readShellPath(
  shellPath: string,
  shellFlag: "-lc" | "-ic",
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
): string | null {
  const source = env ?? process.env;
  // Keyed on the shell and HOME (where its rc files live), not on PATH: callers
  // pass the augmented PATH back in, so a PATH key missed on every such call and
  // spawned a login shell synchronously. The inherited PATH is still merged in
  // fresh by augmentProcessPathWithShellAndKnownCliDirs, so a PATH change shows
  // up at once; only what the shell itself adds waits for the TTL.
  const key = shellProbeKey(shellPath, shellFlag, source.HOME ?? "");
  // Once a shell has answered, never wait on it again: an expired answer is
  // returned as is while one background probe replaces it. Re-probing
  // synchronously at expiry spawned a login (and interactive) shell on the
  // brain's event loop exactly when agents were busy, with up to a second of
  // timeout each.
  const cached = shellPathCache.get(key);
  if (cached) {
    if (Date.now() - cached.at >= ENVIRONMENT_PROBE_TTL_MS) {
      refreshShellPathInBackground(key, shellPath, shellFlag, timeoutMs, env);
    }
    return cached.value.path;
  }
  // A null is a timeout or a broken rc file -- most likely under exactly the
  // load this cache is for. It is not kept as an answer, but for a short while
  // the retry runs in the background instead of synchronously on every agent
  // env build: a timing-out shell blocked the brain for its whole timeout each.
  const failedAt = shellPathFailedAt.get(key);
  if (failedAt !== undefined && Date.now() - failedAt < SHELL_PATH_FAILURE_BACKOFF_MS) {
    // At most one background retry per few seconds: a shell that keeps failing
    // is not respawned on every agent env build.
    if (Date.now() - failedAt >= SHELL_PATH_RETRY_GAP_MS) {
      refreshShellPathInBackground(key, shellPath, shellFlag, timeoutMs, env);
    }
    return null;
  }
  const resolved = readShellPathUncached(shellPath, shellFlag, timeoutMs, env);
  if (resolved !== null) {
    rememberProbe(shellPathCache, key, resolved);
    shellPathFailedAt.delete(key);
  } else {
    if (shellPathFailedAt.size >= ENVIRONMENT_PROBE_CACHE_MAX && !shellPathFailedAt.has(key)) shellPathFailedAt.clear();
    shellPathFailedAt.set(key, Date.now());
  }
  return resolved?.path ?? null;
}

/** How long after a failed synchronous shell probe its retries run in the background only. */
const SHELL_PATH_FAILURE_BACKOFF_MS = 30_000;
/** The shortest gap between background retries of a shell probe that failed. */
const SHELL_PATH_RETRY_GAP_MS = 2_000;
const shellPathFailedAt = new Map<string, number>();

/** A shell's PATH answer, as kept across launches by `primeShellPathCache`. */
export type PersistedShellPath = {
  shell: string;
  flag: "-lc" | "-ic";
  home: string;
  value: string;
  /** The shell's config variables; absent in files saved before they were read. */
  env?: ShellConfigEnv;
};

const SHELL_PATH_KEY_SEPARATOR = "\u0000";

/**
 * Seeds the shell PATH cache with the answers an earlier launch saved. They
 * count as expired: the first read returns them at once and starts one
 * background probe that replaces them, so a launch never waits on a login or
 * interactive shell once one answer has been saved. Live answers win.
 */
export function primeShellPathCache(entries: readonly PersistedShellPath[]): void {
  for (const entry of entries) {
    const key = shellProbeKey(entry.shell, entry.flag, entry.home);
    if (!shellPathCache.has(key)) {
      shellPathCache.set(key, { at: 0, value: { path: entry.value, env: sanitizeShellConfigEnv(entry.env) } });
    }
  }
}

/** The shell PATH answers held now, to save for the next launch. */
export function shellPathCacheEntries(): PersistedShellPath[] {
  const entries: PersistedShellPath[] = [];
  for (const [key, { value }] of shellPathCache) {
    const [shell, flag, home] = key.split(SHELL_PATH_KEY_SEPARATOR);
    if (flag !== "-lc" && flag !== "-ic") continue;
    entries.push({
      shell: shell ?? "",
      flag,
      home: home ?? "",
      value: value.path,
      ...(Object.keys(value.env).length > 0 ? { env: value.env } : {}),
    });
  }
  return entries;
}

/** The file in the app's user data that keeps the shells' PATH answers across launches. */
export const SHELL_PATH_CACHE_FILE = "shell-path-cache.json";
const SHELL_PATH_CACHE_MAX_BYTES = 256 * 1024;

export function readSavedShellPaths(cacheFile: string): PersistedShellPath[] {
  try {
    if (fs.statSync(cacheFile).size > SHELL_PATH_CACHE_MAX_BYTES) return [];
    const parsed = JSON.parse(fs.readFileSync(cacheFile, "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is PersistedShellPath =>
      entry != null
      && typeof entry === "object"
      && typeof entry.shell === "string"
      && (entry.flag === "-lc" || entry.flag === "-ic")
      && typeof entry.home === "string"
      && typeof entry.value === "string"
      && entry.value.length > 0)
      .map((entry) => {
        // A malformed `env` drops only the env, never the PATH answer.
        const env = sanitizeShellConfigEnv(entry.env);
        const { env: _ignored, ...rest } = entry;
        return Object.keys(env).length > 0 ? { ...rest, env } : rest;
      });
  } catch (error) {
    // No file yet is the first launch; anything else is worth a line.
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      captureError(error, { fingerprint: ["shell-path-cache", "read"] });
    }
    return [];
  }
}

/** Writes the shell PATH answers when they differ from the saved ones. Best effort. */
export function saveShellPaths(cacheFile: string): void {
  try {
    const entries = shellPathCacheEntries();
    if (entries.length === 0) return;
    const serialized = JSON.stringify(entries);
    try {
      if (fs.readFileSync(cacheFile, "utf8") === serialized) return;
    } catch {
      // Nothing saved yet.
    }
    const tempPath = `${cacheFile}.${process.pid}.tmp`;
    fs.writeFileSync(tempPath, serialized, "utf8");
    fs.renameSync(tempPath, cacheFile);
  } catch (error) {
    // The next launch probes the shells itself.
    captureError(error, { fingerprint: ["shell-path-cache", "write"] });
  }
}

const shellPathRefreshListeners = new Set<() => void>();

/** Called after a background probe replaced a shell PATH answer with a different one. */
export function onShellPathRefreshed(listener: () => void): () => void {
  shellPathRefreshListeners.add(listener);
  return () => shellPathRefreshListeners.delete(listener);
}

const shellPathRefreshesInFlight = new Set<string>();

function refreshShellPathInBackground(
  key: string,
  shellPath: string,
  shellFlag: "-lc" | "-ic",
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
): void {
  if (shellPathRefreshesInFlight.has(key)) return;
  shellPathRefreshesInFlight.add(key);
  try {
    const child = execFile(
      shellPath,
      shellPathProbeArgs(shellFlag),
      { encoding: "utf-8", env, timeout: timeoutMs, killSignal: "SIGKILL", windowsHide: true },
      (_error, stdout) => {
        shellPathRefreshesInFlight.delete(key);
        const resolved = parseShellPathProbeOutput(stdout);
        const entry = shellPathCache.get(key);
        // A failed refresh keeps the last answer; it is tried again after
        // another TTL rather than on every call.
        if (resolved !== null) {
          rememberProbe(shellPathCache, key, resolved);
          shellPathFailedAt.delete(key);
        } else if (entry) entry.at = Date.now();
        // A shell that never answers keeps its retries in the background
        // instead of earning a synchronous probe again after each window.
        else if (shellPathFailedAt.has(key)) shellPathFailedAt.set(key, Date.now());
        if (resolved !== null && !sameShellProbeAnswer(resolved, entry?.value)) {
          for (const listener of shellPathRefreshListeners) {
            try {
              listener();
            } catch (error) {
              // A listener's failure must not stop the others.
              captureError(error, { fingerprint: ["shell-path-cache", "refresh-listener"] });
            }
          }
        }
      },
    );
    // execFile cannot take `stdio`; an rc file that reads stdin must see EOF,
    // as it does from the synchronous probe, not wait out the timeout.
    child.stdin?.end();
  } catch {
    shellPathRefreshesInFlight.delete(key);
  }
}

function shellPathProbeArgs(shellFlag: "-lc" | "-ic"): string[] {
  // One printf, one spawn: PATH, then the config variables split by \037.
  // Use `${VAR:-}` so profiles with `set -u` (`nounset`) do not abort before
  // printf runs when an optional config variable is unset.
  const envFormat = SHELL_CONFIG_ENV_NAMES.map(() => "%s").join("\\037");
  const envArgs = SHELL_CONFIG_ENV_NAMES.map((name) => `"\${${name}:-}"`).join(" ");
  return [
    shellFlag,
    `printf '${PATH_MARKER_START}%s${PATH_MARKER_END}${ENV_MARKER_START}${envFormat}${ENV_MARKER_END}' "\${PATH:-}" ${envArgs}`,
  ];
}

function sanitizeShellConfigEnv(raw: unknown): ShellConfigEnv {
  const env: ShellConfigEnv = {};
  if (raw == null || typeof raw !== "object") return env;
  for (const name of SHELL_CONFIG_ENV_NAMES) {
    const value = (raw as Record<string, unknown>)[name];
    if (typeof value === "string" && value.trim().length > 0) env[name] = value;
  }
  return env;
}

function sameShellProbeAnswer(a: ShellProbeAnswer, b: ShellProbeAnswer | undefined): boolean {
  if (!b || a.path !== b.path) return false;
  return SHELL_CONFIG_ENV_NAMES.every((name) => a.env[name] === b.env[name]);
}

function parseShellPathProbeOutput(raw: string): ShellProbeAnswer | null {
  const startIdx = raw.indexOf(PATH_MARKER_START);
  const endIdx = raw.indexOf(PATH_MARKER_END, startIdx + PATH_MARKER_START.length);
  if (startIdx === -1 || endIdx === -1) return null;
  const resolved = raw.slice(startIdx + PATH_MARKER_START.length, endIdx).trim();
  if (resolved.length === 0) return null;
  const env: ShellConfigEnv = {};
  const envStart = raw.indexOf(ENV_MARKER_START, endIdx);
  const envEnd = envStart === -1 ? -1 : raw.indexOf(ENV_MARKER_END, envStart + ENV_MARKER_START.length);
  const values = envStart !== -1 && envEnd !== -1
    ? raw.slice(envStart + ENV_MARKER_START.length, envEnd).split(ENV_VALUE_SEPARATOR)
    : [];
  // A shell whose printf does not turn \037 into a separator answers one
  // unsplit string; its env is dropped rather than misassigned.
  if (values.length === SHELL_CONFIG_ENV_NAMES.length) {
    SHELL_CONFIG_ENV_NAMES.forEach((name, index) => {
      const value = values[index];
      if (value && value.trim().length > 0) env[name] = value;
    });
  }
  return { path: resolved, env };
}

function readShellPathUncached(
  shellPath: string,
  shellFlag: "-lc" | "-ic",
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
): ShellProbeAnswer | null {
  try {
    const raw = execFileSync(
      shellPath,
      shellPathProbeArgs(shellFlag),
      {
        encoding: "utf-8",
        env,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: timeoutMs,
        // SIGTERM can be ignored, and this synchronous call then waits for as
        // long as the shell likes. Only SIGKILL holds the timeout.
        killSignal: "SIGKILL",
        windowsHide: true,
      },
    );
    return parseShellPathProbeOutput(raw);
  } catch (error) {
    // A slow rc file that had already printed PATH still answered.
    const stdout = (error as { stdout?: unknown } | null)?.stdout;
    return typeof stdout === "string" ? parseShellPathProbeOutput(stdout) : null;
  }
}

export function augmentProcessPathWithShellAndKnownCliDirs(args?: {
  env?: NodeJS.ProcessEnv;
  includeInteractiveShell?: boolean;
  timeoutMs?: number;
  /**
   * Put the shell's entries (interactive, then login) ahead of `env`'s PATH,
   * the order the user's own terminal ends up with. For a plain `/bin/sh` that
   * never runs the rc files, so `/usr/local/bin/node` does not shadow the
   * version manager's Node. Ignored on Windows.
   */
  preferShellOrder?: boolean;
}): string {
  const env = args?.env ?? process.env;

  if (process.platform === "win32") {
    // Windows has no direct `sh -ic` equivalent here; includeInteractiveShell
    // and timeoutMs are intentionally ignored in favor of env PATH, the
    // known CLI dirs, and the persisted (registry) PATH. The persisted entries
    // go last so existing precedence is unchanged; they are what lets a CLI
    // installed while ADE runs, and its own child processes, resolve without
    // restarting ADE.
    return mergePathEntries(
      augmentPathWithKnownCliDirs(getPathEnvValue(env), env),
      cachedWindowsPersistedPathDirs().join(pathListDelimiter()),
    );
  }

  if (process.platform !== "darwin" && process.platform !== "linux") {
    return getPathEnvValue(env) ?? process.env.PATH ?? "";
  }

  const shellPath = env.SHELL?.trim() || "/bin/sh";
  const timeoutMs = args?.timeoutMs ?? 1_000;
  const loginPath = readShellPath(shellPath, "-lc", timeoutMs, env);
  const interactivePath = args?.includeInteractiveShell
    ? readShellPath(shellPath, "-ic", timeoutMs, env)
    : null;

  return augmentPathWithKnownCliDirs(
    args?.preferShellOrder
      ? mergePathEntries(interactivePath, loginPath, getPathEnvValue(env))
      : mergePathEntries(getPathEnvValue(env), loginPath, interactivePath),
    env,
  );
}

/**
 * The config variables (`SHELL_CONFIG_ENV_NAMES`) the user's shells set, from
 * the answers `augmentProcessPathWithShellAndKnownCliDirs` already holds. It
 * never spawns a shell. The interactive shell's value wins, as it runs after
 * the login profile in a terminal. Empty on Windows and before any answer.
 */
export function readCachedShellConfigEnv(args?: { env?: NodeJS.ProcessEnv }): ShellConfigEnv {
  if (process.platform !== "darwin" && process.platform !== "linux") return {};
  const env = args?.env ?? process.env;
  const shellPath = env.SHELL?.trim() || "/bin/sh";
  const home = env.HOME ?? "";
  const login = shellPathCache.get(shellProbeKey(shellPath, "-lc", home))?.value.env;
  const interactive = shellPathCache.get(shellProbeKey(shellPath, "-ic", home))?.value.env;
  return { ...login, ...interactive };
}

/**
 * Puts the shell's config variables into `target` (the process env), except
 * one `launchEnv` set: an explicit launch value always wins. `applied` keeps
 * what earlier calls set, so a variable the profile no longer sets is taken
 * back only if it still holds the value this set.
 */
export function applyShellConfigEnv(args: {
  target: NodeJS.ProcessEnv;
  launchEnv: NodeJS.ProcessEnv;
  shellEnv: ShellConfigEnv;
  applied: ShellConfigEnv;
}): void {
  const { target, launchEnv, shellEnv, applied } = args;
  for (const name of SHELL_CONFIG_ENV_NAMES) {
    if (launchEnv[name]?.trim()) continue;
    const value = shellEnv[name];
    if (value) {
      target[name] = value;
      applied[name] = value;
    } else if (applied[name] !== undefined) {
      if (target[name] === applied[name]) delete target[name];
      delete applied[name];
    }
  }
}

export function resolveExecutableFromKnownLocations(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedExecutable | null {
  return executableCandidatesFromKnownLocations(command, env).next().value ?? null;
}
