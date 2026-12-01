import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AdeCliInstallResult, AdeCliStatus } from "../../../shared/types/adeCli";
import {
  ADE_AGENT_SKILLS_DIRS_ENV,
  ADE_BUNDLED_AGENT_SKILLS_DIR_ENV,
  joinAdeAgentSkillRoots,
  splitAdeAgentSkillRoots,
} from "../../../shared/agentSkillRoots";
import { cleanupLegacyAdeSkills } from "../skills/legacySkillCleanupService";
import { withoutWithheldAgentSkillsEnv } from "../skills/agentSkillRuntimeService";
import type { Logger } from "../logging/logger";
import { spawnAsync } from "../shared/utils";
import { pathsEqual } from "../shared/pathCompare";
import { stripHostRuntimeEnv } from "../shared/hostRuntimeEnv";
import {
  getPathEnvValue,
  setPathEnvValue,
} from "../ai/cliExecutableResolver";
import {
  electronCliLaunchSpec,
  installWindowsCliLauncher,
  resolveWindowsCliLauncherSource,
} from "./windowsCliLauncher";
import { BRAND } from "../../../shared/brand";
import { resolveDefaultAdeHome } from "../../../shared/adeDirNames";

type CreateAdeCliServiceArgs = {
  isPackaged: boolean;
  resourcesPath: string | null | undefined;
  userDataPath: string;
  appExecutablePath: string;
  env?: NodeJS.ProcessEnv;
  devRepoRoot?: string | null;
  logger: Logger;
};

type ResolvedCliPaths = {
  commandPath: string | null;
  binDir: string | null;
  installerPath: string | null;
  cliJsPath: string | null;
  source: "packaged" | "dev" | "missing";
};

type DevCliEntry = {
  repoRoot: string;
  cliPath: string;
  entryKind: "built" | "source";
};

const PATH_DELIMITER = path.delimiter;
const VALID_COMMAND_NAME = /^ade(?:-[a-z0-9][a-z0-9-]*)?$/;
let legacySkillCleanupScheduled = false;

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function pathDelimiter(): string {
  return process.platform === "win32" ? ";" : PATH_DELIMITER;
}

function commandFileName(commandName: string): string {
  return process.platform === "win32" ? `${commandName}.cmd` : commandName;
}

function installerFileName(): "install-path.sh" | "install-path.cmd" {
  return process.platform === "win32" ? "install-path.cmd" : "install-path.sh";
}

function isExecutable(filePath: string | null | undefined): boolean {
  if (!filePath) return false;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform === "win32") return true;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function pathExistsDirectory(dir: string | null | undefined): boolean {
  if (!dir) return false;
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function prependAgentSkillsRoot(existing: string | undefined, root: string | null): string | undefined {
  if (!root || !pathExistsDirectory(root)) return existing;
  return joinAdeAgentSkillRoots([root, ...splitAdeAgentSkillRoots(existing)]);
}

function canonicalDirectoryWithin(root: string | null, boundary: string | null): string | null {
  if (!root || !boundary) return null;
  try {
    const canonicalRoot = fs.realpathSync(root);
    const canonicalBoundary = fs.realpathSync(boundary);
    if (!fs.statSync(canonicalRoot).isDirectory()) return null;
    const relative = path.relative(canonicalBoundary, canonicalRoot);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;
    return canonicalRoot;
  } catch {
    return null;
  }
}

function resolveBundledAgentSkillsRoot(args: CreateAdeCliServiceArgs): string | null {
  if (args.isPackaged && args.resourcesPath) {
    const packagedRoot = canonicalDirectoryWithin(
      path.join(args.resourcesPath, "agent-skills"),
      args.resourcesPath,
    );
    if (packagedRoot) return packagedRoot;
  }

  if (args.isPackaged) return null;

  const devRepoCandidates = [
    args.devRepoRoot ? path.resolve(args.devRepoRoot) : null,
    typeof __dirname === "string" ? findRepoRoot(__dirname) : null,
  ];
  for (const repoRoot of devRepoCandidates) {
    if (!repoRoot) continue;
    const canonicalRoot = canonicalDirectoryWithin(
      path.join(repoRoot, "apps", "desktop", "resources", "agent-skills"),
      repoRoot,
    );
    if (canonicalRoot) return canonicalRoot;
  }
  return null;
}

function normalizePackageChannel(value: unknown): "alpha" | null {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  return normalized === "alpha" ? normalized : null;
}

function sanitizeCommandName(value: unknown): string | null {
  const normalized = typeof value === "string" ? value.trim() : "";
  return VALID_COMMAND_NAME.test(normalized) ? normalized : null;
}

function resolveCommandName(args: CreateAdeCliServiceArgs): string {
  const env = args.env ?? process.env;
  const explicit = sanitizeCommandName(env.ADE_CLI_INSTALL_NAME);
  if (explicit) return explicit;
  const channel = normalizePackageChannel(env.ADE_PACKAGE_CHANNEL);
  if (args.isPackaged && channel) return `ade-${channel}`;
  return args.isPackaged ? "ade" : "ade-dev";
}

/**
 * The `daex` name for an installed `ade` command name: `ade` -> `daex`,
 * `ade-alpha` -> `daex-alpha`, `ade-dev` -> `daex-dev`. `daex` is the
 * command's name and `ade` its permanent alias, so every place this service
 * installs one installs the other beside it. Null for a custom name that is
 * not an `ade` name.
 */
export function daexCommandName(commandName: string): string | null {
  if (commandName === BRAND.LEGACY_CLI) return BRAND.CLI;
  if (commandName.startsWith(`${BRAND.LEGACY_CLI}-`)) return `${BRAND.CLI}${commandName.slice(BRAND.LEGACY_CLI.length)}`;
  return null;
}

function splitPathEntries(value: string | null | undefined): string[] {
  return (value ?? "").split(pathDelimiter()).map((entry) => entry.trim()).filter(Boolean);
}

function pathEntriesEqual(entry: string, directory: string): boolean {
  try {
    return pathsEqual(path.resolve(entry), path.resolve(directory));
  } catch {
    return false;
  }
}

function pathContainsDir(pathValue: string | null | undefined, dir: string | null): boolean {
  if (!dir) return false;
  return splitPathEntries(pathValue).some((entry) => pathEntriesEqual(entry, dir));
}

function removePathDir(pathValue: string | null | undefined, dir: string | null | undefined): string | undefined {
  const trimmedDir = dir?.trim();
  if (pathValue == null || !trimmedDir) return pathValue ?? undefined;
  const remaining = splitPathEntries(pathValue).filter((entry) => !pathEntriesEqual(entry, trimmedDir));
  return remaining.join(pathDelimiter());
}

function prependPathDir(pathValue: string | null | undefined, dir: string | null): string | undefined {
  if (!dir) return pathValue ?? undefined;
  if (pathContainsDir(pathValue, dir)) return pathValue ?? undefined;
  const current = pathValue?.trim();
  return current ? `${dir}${pathDelimiter()}${current}` : dir;
}

function resolveCommandOnPath(command: string, pathValue: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  const rawExtensions = process.platform === "win32"
    ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
    : [""];
  const extensions = process.platform === "win32"
    ? Array.from(new Set(rawExtensions.flatMap((ext) => [ext, ext.toLowerCase(), ext.toUpperCase()])))
    : rawExtensions;
  const suffixes = process.platform === "win32" && path.extname(command) ? [""] : extensions;
  for (const entry of splitPathEntries(pathValue)) {
    for (const ext of suffixes) {
      const candidate = path.join(entry, `${command}${ext}`);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

function escapeCmdSetValue(value: string): string {
  return value.replace(/%/g, "%%").replace(/"/g, "\"\"");
}

function createWindowsShimScript(args: {
  cliJsPath: string;
  entryKind: "built" | "source";
  tsxBinPath: string | null;
  tsxImportPath: string | null;
  appExecutablePath: string;
}): string {
  return [
    "@echo off",
    "setlocal",
    `set "CLI_JS=${escapeCmdSetValue(args.cliJsPath)}"`,
    `set "CLI_ENTRY_KIND=${escapeCmdSetValue(args.entryKind)}"`,
    `set "TSX_BIN=${escapeCmdSetValue(args.tsxBinPath ?? "")}"`,
    `set "TSX_IMPORT=${escapeCmdSetValue(args.tsxImportPath ?? "")}"`,
    `set "APP_EXE=${escapeCmdSetValue(args.appExecutablePath)}"`,
    "if /I \"%CLI_ENTRY_KIND%\"==\"source\" (",
    "  if exist \"%TSX_BIN%\" (",
    "    \"%TSX_BIN%\" \"%CLI_JS%\" %*",
    "    exit /b %ERRORLEVEL%",
    "  )",
    "  if not exist \"%TSX_IMPORT%\" (",
    `    echo ${BRAND.CLI}: Local source CLI fallback requires repo-local tsx. Run npm run install:apps or npm --prefix apps/ade-cli run build. 1>&2`,
    "    exit /b 127",
    "  )",
    "  if defined ADE_CLI_NODE (",
    "    \"%ADE_CLI_NODE%\" --import \"%TSX_IMPORT%\" \"%CLI_JS%\" %*",
    "    exit /b %ERRORLEVEL%",
    "  )",
    "  if exist \"%APP_EXE%\" (",
    "    set \"ELECTRON_RUN_AS_NODE=1\"",
    "    \"%APP_EXE%\" --import \"%TSX_IMPORT%\" \"%CLI_JS%\" %*",
    "    exit /b %ERRORLEVEL%",
    "  )",
    "  where node >nul 2>nul",
    "  if not errorlevel 1 (",
    "    node -e \"process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)\" >nul 2>nul",
    "    if not errorlevel 1 (",
    "      node --import \"%TSX_IMPORT%\" \"%CLI_JS%\" %*",
    "      exit /b %ERRORLEVEL%",
    "    )",
    "  )",
    `  echo ${BRAND.CLI}: Node.js 22+ or the ${BRAND.NAME} Electron runtime is required to run this source CLI. 1>&2`,
    "  exit /b 127",
    ")",
    "if defined ADE_CLI_NODE (",
    "  \"%ADE_CLI_NODE%\" \"%CLI_JS%\" %*",
    "  exit /b %ERRORLEVEL%",
    ")",
    "if exist \"%APP_EXE%\" (",
    "  set \"ELECTRON_RUN_AS_NODE=1\"",
    "  \"%APP_EXE%\" \"%CLI_JS%\" %*",
    "  exit /b %ERRORLEVEL%",
    ")",
    "where node >nul 2>nul",
    "if not errorlevel 1 (",
    "  node -e \"process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)\" >nul 2>nul",
    "  if not errorlevel 1 (",
    "    node \"%CLI_JS%\" %*",
    "    exit /b %ERRORLEVEL%",
    "  )",
    ")",
    `echo ${BRAND.CLI}: Node.js 22+ or the ${BRAND.NAME} Electron runtime is required to run this CLI. 1>&2`,
    "exit /b 127",
    "",
  ].join("\r\n");
}

function findRepoRoot(startDir: string): string | null {
  let cursor = path.resolve(startDir);
  while (true) {
    if (
      fs.existsSync(path.join(cursor, "apps", "ade-cli", "package.json")) &&
      fs.existsSync(path.join(cursor, "apps", "desktop", "package.json"))
    ) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) return null;
    cursor = parent;
  }
}

function latestMtimeMs(root: string): number {
  let latest = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return latest;
  }
  for (const entry of entries) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      latest = Math.max(latest, latestMtimeMs(fullPath));
      continue;
    }
    if (!entry.isFile()) continue;
    try {
      latest = Math.max(latest, fs.statSync(fullPath).mtimeMs);
    } catch {
      // Ignore files that disappear during freshness checks.
    }
  }
  return latest;
}

function isBuiltCliFresh(builtCli: string, sourceCli: string): boolean {
  try {
    const builtMtime = fs.statSync(builtCli).mtimeMs;
    const sourceRoot = path.dirname(sourceCli);
    return builtMtime >= latestMtimeMs(sourceRoot);
  } catch {
    return false;
  }
}

function resolveDevCliEntry(devRepoRoot?: string | null): DevCliEntry | null {
  const repoCandidates: string[] = [];
  if (devRepoRoot) repoCandidates.push(path.resolve(devRepoRoot));
  const candidates = [
    process.cwd(),
    typeof __dirname === "string" ? __dirname : null,
    typeof __dirname === "string" ? path.resolve(__dirname, "..", "..", "..", "..") : null,
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const repoRoot = findRepoRoot(candidate);
    if (!repoRoot) continue;
    repoCandidates.push(repoRoot);
  }
  for (const repoRoot of [...new Set(repoCandidates)]) {
    const builtCli = path.join(repoRoot, "apps", "ade-cli", "dist", "cli.cjs");
    const sourceCli = path.join(repoRoot, "apps", "ade-cli", "src", "cli.ts");
    if (fs.existsSync(sourceCli) && (!fs.existsSync(builtCli) || !isBuiltCliFresh(builtCli, sourceCli))) {
      return {
        repoRoot,
        cliPath: sourceCli,
        entryKind: "source",
      };
    }
    if (fs.existsSync(builtCli)) {
      return {
        repoRoot,
        cliPath: builtCli,
        entryKind: "built",
      };
    }
    if (fs.existsSync(sourceCli)) {
      return {
        repoRoot,
        cliPath: sourceCli,
        entryKind: "source",
      };
    }
  }
  return null;
}

function writeDevShim(args: {
  commandName: string;
  cliJsPath: string;
  entryKind: "built" | "source";
  tsxBinPath: string | null;
  tsxImportPath: string | null;
  userDataPath: string;
  appExecutablePath: string;
  logger: Logger;
}): { commandPath: string; binDir: string } | null {
  const binDir = path.join(args.userDataPath, "ade-cli", "bin");
  const commandPath = path.join(binDir, commandFileName(args.commandName));
  const script = process.platform === "win32" ? createWindowsShimScript(args) : [
    "#!/bin/sh",
    "set -eu",
    `CLI_JS=${shellQuote(args.cliJsPath)}`,
    `CLI_ENTRY_KIND=${shellQuote(args.entryKind)}`,
    `TSX_BIN=${shellQuote(args.tsxBinPath ?? "")}`,
    `TSX_IMPORT=${shellQuote(args.tsxImportPath ?? "")}`,
    `APP_EXE=${shellQuote(args.appExecutablePath)}`,
    "if [ \"$CLI_ENTRY_KIND\" = \"source\" ]; then",
    "  if [ -x \"$TSX_BIN\" ]; then",
    "    exec \"$TSX_BIN\" \"$CLI_JS\" \"$@\"",
    "  fi",
    "  if [ ! -f \"$TSX_IMPORT\" ]; then",
    `    echo "${BRAND.CLI}: Local source CLI fallback requires repo-local tsx. Run npm run install:apps or npm --prefix apps/ade-cli run build." >&2`,
    "    exit 127",
    "  fi",
    "  if [ -n \"${ADE_CLI_NODE:-}\" ]; then",
    "    exec \"$ADE_CLI_NODE\" --import \"$TSX_IMPORT\" \"$CLI_JS\" \"$@\"",
    "  fi",
    "  if [ -x \"$APP_EXE\" ]; then",
    "    ELECTRON_RUN_AS_NODE=1 exec \"$APP_EXE\" --import \"$TSX_IMPORT\" \"$CLI_JS\" \"$@\"",
    "  fi",
    "  if command -v node >/dev/null 2>&1; then",
    "    NODE_MAJOR=$(node -p \"Number(process.versions.node.split('.')[0])\" 2>/dev/null || echo 0)",
    "    if [ \"$NODE_MAJOR\" -ge 22 ]; then",
    "      exec node --import \"$TSX_IMPORT\" \"$CLI_JS\" \"$@\"",
    "    fi",
    "  fi",
    "  if command -v asdf >/dev/null 2>&1; then",
    "    exec asdf exec node --import \"$TSX_IMPORT\" \"$CLI_JS\" \"$@\"",
    "  fi",
    `  echo "${BRAND.CLI}: Node.js 22+ or the ${BRAND.NAME} Electron runtime is required to run this source CLI." >&2`,
    "  exit 127",
    "fi",
    "if [ -n \"${ADE_CLI_NODE:-}\" ]; then",
    "  exec \"$ADE_CLI_NODE\" \"$CLI_JS\" \"$@\"",
    "fi",
    "if [ -x \"$APP_EXE\" ]; then",
    "  ELECTRON_RUN_AS_NODE=1 exec \"$APP_EXE\" \"$CLI_JS\" \"$@\"",
    "fi",
    "if command -v node >/dev/null 2>&1; then",
    "  NODE_MAJOR=$(node -p \"Number(process.versions.node.split('.')[0])\" 2>/dev/null || echo 0)",
    "  if [ \"$NODE_MAJOR\" -ge 22 ]; then",
    "    exec node \"$CLI_JS\" \"$@\"",
    "  fi",
    "fi",
    "if command -v asdf >/dev/null 2>&1; then",
    "  exec asdf exec node \"$CLI_JS\" \"$@\"",
    "fi",
    `echo "${BRAND.CLI}: Node.js 22+ or the ${BRAND.NAME} Electron runtime is required to run this CLI." >&2`,
    "exit 127",
    "",
  ].join("\n");

  try {
    fs.mkdirSync(binDir, { recursive: true });
    // The same shim under the `daex` name too, so agents with this folder on
    // PATH can type either. The script does not read its own name.
    const aliasName = daexCommandName(args.commandName);
    const shimPaths = [commandPath, ...(aliasName ? [path.join(binDir, commandFileName(aliasName))] : [])];
    for (const shimPath of shimPaths) {
      fs.writeFileSync(shimPath, script, process.platform === "win32"
        ? { encoding: "utf8" }
        : { encoding: "utf8", mode: 0o755 });
      if (process.platform !== "win32") fs.chmodSync(shimPath, 0o755);
    }
    return { commandPath, binDir };
  } catch (error) {
    args.logger.warn("ade_cli.dev_shim_failed", {
      path: commandPath,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

function resolveCliPaths(args: CreateAdeCliServiceArgs, commandName: string): ResolvedCliPaths {
  const resourcesPath = args.resourcesPath ? path.resolve(args.resourcesPath) : null;
  const packagedBinDir = resourcesPath ? path.join(resourcesPath, "ade-cli", "bin") : null;
  const packagedCommandPath = packagedBinDir ? path.join(packagedBinDir, commandFileName(commandName)) : null;
  const fallbackPackagedCommandPath = packagedBinDir && commandName !== "ade" ? path.join(packagedBinDir, commandFileName("ade")) : null;
  const packagedCliJsPath = resourcesPath ? path.join(resourcesPath, "ade-cli", "cli.cjs") : null;
  const packagedInstallerPath = resourcesPath ? path.join(resourcesPath, "ade-cli", installerFileName()) : null;

  if (args.isPackaged && (isExecutable(packagedCommandPath) || isExecutable(fallbackPackagedCommandPath))) {
    return {
      commandPath: isExecutable(packagedCommandPath) ? packagedCommandPath : fallbackPackagedCommandPath,
      binDir: packagedBinDir,
      installerPath: isExecutable(packagedInstallerPath) ? packagedInstallerPath : null,
      cliJsPath: fs.existsSync(packagedCliJsPath ?? "") ? packagedCliJsPath : null,
      source: "packaged",
    };
  }

  // A packaged app must only advertise a CLI shipped with that app. Falling
  // back to a development checkout can make a broken package appear healthy
  // and hand agents a command path that does not exist on the user's machine.
  if (args.isPackaged) {
    return {
      commandPath: null,
      binDir: null,
      installerPath: null,
      cliJsPath: null,
      source: "missing",
    };
  }

  const devCli = resolveDevCliEntry(args.devRepoRoot);
  if (devCli) {
    const shim = writeDevShim({
      commandName,
      cliJsPath: devCli.cliPath,
      entryKind: devCli.entryKind,
      tsxBinPath: path.join(devCli.repoRoot, "apps", "ade-cli", "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx"),
      tsxImportPath: path.join(devCli.repoRoot, "apps", "ade-cli", "node_modules", "tsx", "dist", "loader.mjs"),
      userDataPath: args.userDataPath,
      appExecutablePath: args.appExecutablePath,
      logger: args.logger,
    });
    if (shim) {
      return {
        commandPath: shim.commandPath,
        binDir: shim.binDir,
        installerPath: null,
        cliJsPath: devCli.cliPath,
        source: "dev",
      };
    }
  }

  return {
    commandPath: null,
    binDir: null,
    installerPath: null,
    cliJsPath: null,
    source: "missing",
  };
}

function homeDir(env: NodeJS.ProcessEnv = process.env): string {
  if (process.platform === "win32") {
    return env.USERPROFILE?.trim() || env.HOME?.trim() || os.homedir();
  }
  return env.HOME?.trim() || os.homedir();
}

function installTargetPath(commandName: string, env: NodeJS.ProcessEnv = process.env): string {
  if (process.platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim() || path.join(homeDir(env), "AppData", "Local");
    return path.join(localAppData, "ADE", "bin", `${commandName}.cmd`);
  }
  return path.join(homeDir(env), ".local", "bin", commandName);
}

type ShellProfile = { path: string; flavor: "posix" | "fish" };

function shellProfilePath(env: NodeJS.ProcessEnv = process.env): ShellProfile {
  const shell = env.SHELL?.trim() ?? "";
  const home = homeDir(env);
  if (shell.endsWith("zsh")) return { path: path.join(home, ".zshrc"), flavor: "posix" };
  if (shell.endsWith("bash")) return { path: path.join(home, ".bashrc"), flavor: "posix" };
  if (shell.endsWith("fish")) return { path: path.join(home, ".config", "fish", "config.fish"), flavor: "fish" };
  return { path: path.join(home, ".profile"), flavor: "posix" };
}

function shellPathEntry(targetDir: string, env: NodeJS.ProcessEnv = process.env): string {
  const home = homeDir(env);
  const relativeToHome = path.relative(home, targetDir);
  if (relativeToHome && !relativeToHome.startsWith("..") && !path.isAbsolute(relativeToHome)) {
    return `$HOME/${relativeToHome.split(path.sep).join("/")}`;
  }
  return targetDir;
}

type ShellPathResult = { profilePath: string; modified: boolean };

function ensureUserBinOnShellPath(
  targetDir: string,
  env: NodeJS.ProcessEnv = process.env,
): ShellPathResult | null {
  if (process.platform === "win32" || pathContainsDir(getPathEnvValue(env), targetDir)) return null;
  const profile = shellProfilePath(env);
  const entry = shellPathEntry(targetDir, env);
  const marker = "# ADE CLI";
  const line =
    profile.flavor === "fish" ? `fish_add_path -gP ${entry}` : `export PATH="${entry}:$PATH"`;
  const existing = fs.existsSync(profile.path) ? fs.readFileSync(profile.path, "utf8") : "";
  if (existing.includes(marker) || existing.includes(line) || existing.includes(targetDir)) {
    return { profilePath: profile.path, modified: false };
  }
  const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
  fs.mkdirSync(path.dirname(profile.path), { recursive: true });
  fs.appendFileSync(profile.path, `${prefix}\n${marker}\n${line}\n`);
  return { profilePath: profile.path, modified: true };
}

function statusMessage(args: {
  /** The name to show: the `daex` name when there is one. */
  commandName: string;
  /** The `ade` name, which may be on PATH while the `daex` name is not. */
  legacyCommandName: string;
  /** `ade` resolves on the Terminal PATH. */
  terminalInstalled: boolean;
  /** There is a `daex` name and it does not resolve on the Terminal PATH. */
  aliasMissing: boolean;
  bundledAvailable: boolean;
  agentPathReady: boolean;
  installAvailable: boolean;
  isPackaged: boolean;
}): { message: string; nextAction: string | null } {
  if (args.terminalInstalled && args.agentPathReady && !args.aliasMissing) {
    return {
      message: `The ${args.commandName} command is available to Terminal and ${BRAND.NAME}-launched agents.`,
      nextAction: null,
    };
  }
  if (args.terminalInstalled && args.agentPathReady) {
    return {
      message: `${args.legacyCommandName} is installed for Terminal, but ${args.commandName} is not yet.`,
      nextAction: args.installAvailable ? `Install for Terminal to add the ${args.commandName} command.` : null,
    };
  }
  if (args.agentPathReady && args.bundledAvailable) {
    return {
      message: `${BRAND.NAME}-launched agents can use ${args.commandName}. Terminal access is not installed yet.`,
      nextAction: args.installAvailable
        ? `Install the ${args.commandName} command for Terminal access.`
        : "Run npm link in apps/ade-cli for local development.",
    };
  }
  if (args.bundledAvailable) {
    return {
      message: `The bundled ${args.commandName} command is present, but it is not on the agent PATH yet.`,
      nextAction: `Restart ${BRAND.NAME} so new agent sessions receive the bundled CLI path.`,
    };
  }
  return {
    message: args.isPackaged
      ? `The bundled ${args.commandName} command is missing from this app build.`
      : `The local ${BRAND.NAME} CLI build was not found.`,
    nextAction: args.isPackaged
      ? `Reinstall or update ${BRAND.NAME}.`
      : "Run npm --prefix apps/ade-cli run build.",
  };
}

/** Why ADE_CLI_PATH stays `ade.cmd` is logged once per process, not per project. */
let windowsLauncherFallbackLogged = false;

/**
 * The packaged Windows app's `ade.exe` launcher for ADE_CLI_PATH
 * (windowsCliLauncher.ts), installed under userData. It runs what
 * `bin\ade.cmd` runs (`ADE.exe …\ade-cli\cli.cjs` as Node, with the app's
 * module dirs on NODE_PATH and this channel's ADE_HOME as the default brain)
 * without cmd.exe. Null off Windows, in a dev build, or when the launcher
 * cannot be installed (logged once); the caller keeps `ade.cmd`.
 */
function resolvePackagedWindowsCliLauncher(
  args: CreateAdeCliServiceArgs,
  resolved: ResolvedCliPaths,
  env: NodeJS.ProcessEnv,
): string | null {
  if (process.platform !== "win32" || resolved.source !== "packaged" || !resolved.cliJsPath || !args.resourcesPath) {
    return null;
  }
  const resourcesPath = path.resolve(args.resourcesPath);
  const adeHome = env.ADE_HOME?.trim();
  const installed = installWindowsCliLauncher({
    launcherSource: resolveWindowsCliLauncherSource({ resourcesPath: args.resourcesPath }),
    dir: path.join(args.userDataPath, "ade-cli-launcher"),
    spec: electronCliLaunchSpec({
      execPath: args.appExecutablePath,
      entryPath: resolved.cliJsPath,
      nodeModulePaths: [
        path.join(resourcesPath, "app.asar.unpacked", "node_modules"),
        path.join(resourcesPath, "app.asar", "node_modules"),
      ],
      brainDefaults: adeHome ? [["ADE_HOME", adeHome]] : [],
      adeHome: adeHome || resolveDefaultAdeHome(null, env.USERPROFILE?.trim() || os.homedir()),
    }),
  });
  if (installed.reason && !windowsLauncherFallbackLogged) {
    windowsLauncherFallbackLogged = true;
    args.logger.warn("ade_cli.windows_launcher_unavailable", {
      reason: installed.reason,
      fallback: resolved.commandPath,
      effect: "ADE_CLI_PATH names ade.cmd, which cuts a multi-line argument at its first line",
    });
  }
  return installed.exePath;
}

export function createAdeCliService(args: CreateAdeCliServiceArgs) {
  const commandName = resolveCommandName(args);
  const aliasCommandName = daexCommandName(commandName);
  const resolved = resolveCliPaths(args, commandName);
  const bundledAgentSkillsRoot = resolveBundledAgentSkillsRoot(args);
  // Migrate away from the old user-global copies. New sessions receive the
  // bundled root directly; unrelated harnesses should not see ADE capabilities.
  if (
    bundledAgentSkillsRoot
    && process.env.ADE_DISABLE_SKILL_CLEANUP !== "1"
    && !process.env.VITEST
    && !legacySkillCleanupScheduled
  ) {
    legacySkillCleanupScheduled = true;
    const cleanupTask = setImmediate(() => {
      try {
        cleanupLegacyAdeSkills({
          bundledRoot: bundledAgentSkillsRoot,
        });
      } catch (error) {
        // Best-effort migration: cleanup runs outside the startup critical path
        // and must never prevent ADE from launching.
        args.logger.warn("ade_cli.legacy_skill_cleanup_failed", {
          bundledRoot: bundledAgentSkillsRoot,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });
    cleanupTask.unref?.();
  }
  const envSnapshot = args.env ?? process.env;
  const hostPathSnapshot = getPathEnvValue(envSnapshot);
  const windowsLauncherPath = resolvePackagedWindowsCliLauncher(args, resolved, envSnapshot);

  const agentEnv = (baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => {
    const next: NodeJS.ProcessEnv = stripHostRuntimeEnv({ ...baseEnv });
    if (resolved.commandPath) {
      const nextPath = prependPathDir(getPathEnvValue(next), resolved.binDir);
      if (nextPath) setPathEnvValue(next, nextPath);
      // On Windows the native launcher, not `ade.cmd`: cmd.exe cuts a
      // multi-line argument at its first line feed. `ade.cmd` stays on PATH.
      next.ADE_CLI_PATH = windowsLauncherPath ?? resolved.commandPath;
      if (resolved.binDir) next.ADE_CLI_BIN_DIR = resolved.binDir;
      // Delegation trusts this as the identity of `ADE_CLI_PATH`, so an inherited
      // value naming another build must not ride along with our command.
      if (resolved.cliJsPath) next.ADE_CLI_ENTRY_PATH = resolved.cliJsPath;
      else delete next.ADE_CLI_ENTRY_PATH;
    } else {
      // A missing bundled CLI must not inherit an older CLI location through
      // explicit resolver variables or PATH. Otherwise a downstream shell can
      // silently select a different channel/version after ADE cleared only the
      // direct executable path.
      const inheritedBinDir = next.ADE_CLI_BIN_DIR;
      const pathWithoutInheritedCli = removePathDir(getPathEnvValue(next), inheritedBinDir);
      if (pathWithoutInheritedCli !== undefined) setPathEnvValue(next, pathWithoutInheritedCli);
      delete next.ADE_CLI_PATH;
      delete next.ADE_CLI_BIN_DIR;
      delete next.ADE_CLI_ENTRY_PATH;
    }
    next[ADE_AGENT_SKILLS_DIRS_ENV] = prependAgentSkillsRoot(next[ADE_AGENT_SKILLS_DIRS_ENV], bundledAgentSkillsRoot);
    if (bundledAgentSkillsRoot) {
      next[ADE_BUNDLED_AGENT_SKILLS_DIR_ENV] = bundledAgentSkillsRoot;
    } else {
      delete next[ADE_BUNDLED_AGENT_SKILLS_DIR_ENV];
    }
    return next;
  };

  const applyToProcessEnv = (): void => {
    const next = agentEnv(process.env);
    const nextPath = getPathEnvValue(next);
    if (nextPath !== undefined) setPathEnvValue(process.env, nextPath);
    else {
      for (const key of Object.keys(process.env)) {
        if (key.toLowerCase() === "path") delete process.env[key];
      }
    }
    if (next.ADE_CLI_PATH) process.env.ADE_CLI_PATH = next.ADE_CLI_PATH;
    else delete process.env.ADE_CLI_PATH;
    if (next.ADE_CLI_BIN_DIR) process.env.ADE_CLI_BIN_DIR = next.ADE_CLI_BIN_DIR;
    else delete process.env.ADE_CLI_BIN_DIR;
    if (next.ADE_CLI_ENTRY_PATH) process.env.ADE_CLI_ENTRY_PATH = next.ADE_CLI_ENTRY_PATH;
    else delete process.env.ADE_CLI_ENTRY_PATH;
    if (next[ADE_AGENT_SKILLS_DIRS_ENV]) process.env[ADE_AGENT_SKILLS_DIRS_ENV] = next[ADE_AGENT_SKILLS_DIRS_ENV];
    if (next[ADE_BUNDLED_AGENT_SKILLS_DIR_ENV]) {
      process.env[ADE_BUNDLED_AGENT_SKILLS_DIR_ENV] = next[ADE_BUNDLED_AGENT_SKILLS_DIR_ENV];
    } else {
      delete process.env[ADE_BUNDLED_AGENT_SKILLS_DIR_ENV];
    }
  };

  const getStatus = async (): Promise<AdeCliStatus> => {
    const terminalCommandPath = resolveCommandOnPath(commandName, hostPathSnapshot, envSnapshot);
    // `terminalInstalled` stays about `ade`: another install (Homebrew,
    // install.sh) owning `ade` is what keeps the auto-install away. Whether
    // `daex` resolves too is reported beside it.
    const terminalAliasCommandPath = aliasCommandName
      ? resolveCommandOnPath(aliasCommandName, hostPathSnapshot, envSnapshot)
      : null;
    const targetPath = installTargetPath(commandName, envSnapshot);
    const targetDir = path.dirname(targetPath);
    const terminalInstalled = Boolean(terminalCommandPath);
    const bundledAvailable = Boolean(resolved.commandPath && isExecutable(resolved.commandPath));
    const hostPathEnv: NodeJS.ProcessEnv = {};
    if (hostPathSnapshot) setPathEnvValue(hostPathEnv, hostPathSnapshot);
    const agentPathReady = bundledAvailable && pathContainsDir(getPathEnvValue(agentEnv(hostPathEnv)), resolved.binDir);
    const packagedInstallAvailable = resolved.source === "packaged" && isExecutable(resolved.installerPath);
    const installAvailable = packagedInstallAvailable || (resolved.source === "dev" && bundledAvailable);
    const message = statusMessage({
      commandName: aliasCommandName ?? commandName,
      legacyCommandName: commandName,
      terminalInstalled,
      aliasMissing: aliasCommandName != null && terminalAliasCommandPath == null,
      bundledAvailable,
      agentPathReady,
      installAvailable,
      isPackaged: args.isPackaged,
    });

    return {
      command: commandName,
      aliasCommand: aliasCommandName,
      terminalAliasCommandPath,
      platform: process.platform,
      isPackaged: args.isPackaged,
      bundledAvailable,
      bundledBinDir: resolved.binDir,
      bundledCommandPath: resolved.commandPath,
      installerPath: resolved.installerPath,
      agentPathReady,
      terminalInstalled,
      terminalCommandPath,
      installAvailable,
      installTargetPath: targetPath,
      aliasInstallTargetPath: aliasCommandName ? installTargetPath(aliasCommandName, envSnapshot) : null,
      installTargetDirOnPath: pathContainsDir(hostPathSnapshot, targetDir),
      message: message.message,
      nextAction: message.nextAction,
    };
  };

  /**
   * Writes the command files and, by default, puts their folder on PATH (the
   * shell profile here; on Windows `install-path.cmd` edits the user PATH).
   * `keepPath` writes the files only: no shell profile, no user PATH, so a
   * folder the person took off PATH stays off.
   */
  const installForUser = async (options: { keepPath?: boolean } = {}): Promise<AdeCliInstallResult> => {
    const installDevCommand = resolved.source === "dev" && isExecutable(resolved.commandPath);
    if (!isExecutable(resolved.installerPath) && !installDevCommand) {
      const status = await getStatus();
      return {
        ok: false,
        message: args.isPackaged
          ? `The ${BRAND.NAME} CLI installer is missing from this app build.`
          : `The local ${BRAND.NAME} CLI build was not found.`,
        status,
      };
    }

    try {
      if (installDevCommand) {
        const targetPath = installTargetPath(commandName, envSnapshot);
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.rmSync(targetPath, { force: true });
        fs.symlinkSync(resolved.commandPath!, targetPath);
        if (aliasCommandName) {
          const aliasTargetPath = installTargetPath(aliasCommandName, envSnapshot);
          fs.rmSync(aliasTargetPath, { force: true });
          fs.symlinkSync(resolved.commandPath!, aliasTargetPath);
        }
      } else {
        // `ADE_SKIP_USER_PATH_UPDATE=1` is install-path.cmd's switch for leaving
        // the user PATH alone; install-path.sh never edits PATH.
        // install-path.cmd with no target writes the Stable names (`ade.cmd`,
        // `daex.cmd`), so a channel build names its own target, as
        // windows-install-setup.ps1 does; the script derives `daex-<channel>`
        // from it. install-path.sh reads the channel itself.
        const result = await spawnAsync(
          resolved.installerPath!,
          process.platform === "win32" ? [installTargetPath(commandName, envSnapshot)] : [],
          options.keepPath ? { env: { ...process.env, ADE_SKIP_USER_PATH_UPDATE: "1" } } : undefined,
        );
        if (result.status !== 0) {
          throw new Error(result.stderr.trim() || result.stdout.trim() || `${BRAND.NAME} CLI installer failed.`);
        }
      }
      const targetDir = path.dirname(installTargetPath(commandName, envSnapshot));
      const profileResult = options.keepPath ? null : ensureUserBinOnShellPath(targetDir, envSnapshot);
      const status = await getStatus();
      // "daex (and its ade alias)": both names went in side by side.
      const installedNames = aliasCommandName ? `${aliasCommandName} (and its ${commandName} alias)` : commandName;
      const doctorName = aliasCommandName ?? commandName;
      return {
        ok: true,
        message: options.keepPath
          ? `Installed ${installedNames} at ${status.installTargetPath}.`
          : process.platform === "win32"
          ? `Installed ${installedNames} for Terminal access and added ${targetDir} to the user PATH if it was missing. Open a new terminal, then run: ${doctorName} doctor.`
          : profileResult
          ? profileResult.modified
            ? `Installed ${installedNames} for Terminal access and added ${targetDir} to ${profileResult.profilePath}. Open a new terminal or source that file.`
            : `Installed ${installedNames} for Terminal access. PATH entry already present in ${profileResult.profilePath}; open a new terminal or source that file.`
          : status.installTargetDirOnPath
          ? `Installed ${installedNames} for Terminal access.`
          : `Installed ${installedNames} at ${status.installTargetPath}. Add ${path.dirname(status.installTargetPath)} to PATH if your shell cannot find it.`,
        status,
      };
    } catch (error) {
      args.logger.warn("ade_cli.install_failed", {
        installerPath: resolved.installerPath,
        error: error instanceof Error ? error.message : String(error),
      });
      const status = await getStatus();
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
        status,
      };
    }
  };

  return {
    getStatus,
    installForUser,
    agentEnv: (baseEnv?: NodeJS.ProcessEnv) => withoutWithheldAgentSkillsEnv(agentEnv(baseEnv)),
    applyToProcessEnv,
    resolved,
  };
}
