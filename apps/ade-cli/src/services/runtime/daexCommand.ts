import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ADE_CLI_VIA_CMD_ENV } from "../../../../desktop/src/main/services/cli/windowsCliLauncher";

/**
 * `daex` is the command's name and `ade` its permanent alias.
 *
 * The standalone runtime binary stays `ade` (`ade.exe`): released `ade brain
 * update`s, services and scripts replace and run it by that name. `daex` sits
 * beside it and runs it:
 *
 * - macOS/Linux: a relative symlink `daex -> ade`, so every later update of
 *   `ade` is also `daex`'s.
 * - Windows: `daex.cmd` for cmd and PowerShell and an extensionless `daex` for
 *   Git Bash (which never tries `.cmd` and keeps a multi-line argument whole),
 *   both naming `ade.exe` by their own folder. The same two files
 *   install-runtime.ps1 writes.
 *
 * A `daex` that is not one of these (someone else's file, or a symlink to
 * something other than an `ade`) is left alone.
 * Best effort: returns the paths it wrote or confirmed and the error that
 * stopped it, if any, and never throws, since `ade` works either way.
 */
export function ensureDaexCommandBesideBinary(
  binaryPath: string,
  platform: NodeJS.Platform = process.platform,
): { written: string[]; error: string | null } {
  const dir = path.dirname(binaryPath);
  const base = path.basename(binaryPath);
  const written: string[] = [];
  try {
    if (platform === "win32") {
      if (base.toLowerCase() !== "ade.exe") return { written, error: null };
      const cmdPath = path.join(dir, "daex.cmd");
      const cmdBody = [
        "@echo off",
        "setlocal",
        "rem cmd.exe ends a command at its first line feed; the CLI reads this marker to warn.",
        `set "${ADE_CLI_VIA_CMD_ENV}=1"`,
        '"%~dp0ade.exe" %*',
        "exit /b %ERRORLEVEL%",
        "",
      ].join("\r\n");
      if (writeOwned(cmdPath, cmdBody)) written.push(cmdPath);
      const shPath = path.join(dir, "daex");
      const shBody = '#!/bin/sh\nexec "$(dirname -- "$0")/ade.exe" "$@"\n';
      if (writeOwned(shPath, shBody)) written.push(shPath);
      return { written, error: null };
    }
    if (base !== "ade") return { written, error: null };
    const linkPath = path.join(dir, "daex");
    let existing: fs.Stats | null = null;
    try {
      existing = fs.lstatSync(linkPath);
    } catch {
      existing = null;
    }
    if (existing && !existing.isSymbolicLink()) return { written, error: null };
    if (existing) {
      const target = fs.readlinkSync(linkPath);
      if (target === "ade") return { written: [linkPath], error: null };
      // Only a link to some `ade` (or an empty one) is ours to repoint.
      if (target !== "" && path.posix.basename(target) !== "ade") return { written, error: null };
      fs.rmSync(linkPath, { force: true });
    }
    fs.symlinkSync("ade", linkPath);
    written.push(linkPath);
  } catch (error) {
    // Best effort: `ade` still works; the caller logs why.
    return { written, error: error instanceof Error ? error.message : String(error) };
  }
  return { written, error: null };
}

/**
 * macOS/Linux only: whether the `ade` binary answers when run through its
 * `daex` link. A release from before the DAEX names reads the link's name as a
 * command ("Unknown command '.../daex'"), so a link beside one is removed and
 * `ade` stays the command. Windows needs no check: `daex.cmd` runs `ade.exe`
 * by its own name. Returns true when the link answers with a version line,
 * or when there is no link of ours to check.
 * DAEX-OLD-RELEASES: drop once installs of releases older than 1.2.138 no
 * longer matter.
 */
export function keepDaexLinkOnlyIfItAnswers(
  binaryPath: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === "win32" || path.basename(binaryPath) !== "ade") return true;
  const linkPath = path.join(path.dirname(binaryPath), "daex");
  try {
    if (!fs.lstatSync(linkPath).isSymbolicLink() || fs.readlinkSync(linkPath) !== "ade") return true;
  } catch {
    return true;
  }
  const result = spawnSync(linkPath, ["--version"], {
    env: { ...env, ADE_CLI_VERSION: "", ADE_CLI_NO_DELEGATE: "1", DAEX_CLI_NO_DELEGATE: "1" },
    encoding: "utf8",
    timeout: 30_000,
  });
  if (/^(?:ade|daex) \d/.test(String(result.stdout ?? "").trim())) return true;
  fs.rmSync(linkPath, { force: true });
  return false;
}

/** Write `body` unless a different file that never names ade.exe is there. */
function writeOwned(filePath: string, body: string): boolean {
  let current: string | null = null;
  try {
    current = fs.readFileSync(filePath, "utf8");
  } catch {
    current = null;
  }
  if (current === body) return true;
  if (current != null && !/ade\.exe/i.test(current)) return false;
  fs.writeFileSync(filePath, body, "utf8");
  return true;
}
