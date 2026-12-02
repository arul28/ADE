import fs from "node:fs";
import path from "node:path";
import type { Logger } from "../logging/logger";
import { pathsEqual } from "../shared/pathCompare";
import type { AdeCliAutoInstall, GlobalState } from "../state/globalState";
import { runningAppImagePath } from "../native/runningAppImage";
import type { createAdeCliService } from "./adeCliService";

/**
 * Installing the app is the opt-in for the `ade` command, exactly as running
 * `curl -fsSL https://ade-app.dev/install.sh | sh` is. The DMG has no
 * install-time hook (drag-and-drop copies a bundle; no code runs) and this app
 * has no onboarding flow, so app startup is the only chance to make the command
 * exist for a user who never opens Settings and never learns it is there.
 *
 * It writes to the user's shell profile, so it is deliberately timid:
 *
 * - It never runs when `ade` already resolves on the user's PATH. Homebrew,
 *   `install.sh`'s `~/.ade/bin/ade`, and a hand-made symlink all count; ADE must
 *   not shadow or clobber an install it does not own.
 * - It runs once ever, not once per launch, via a marker in the global state
 *   file. Deleting the binary or stripping the PATH line afterwards is a
 *   deliberate act and must not be silently undone on the next launch.
 * - It only marks a machine settled once it knows the outcome. A build that
 *   shipped without the installer leaves no marker, so an update self-heals.
 *
 * Failure is silent and non-fatal: this is a convenience and must never block
 * or error app startup. The Settings card remains the surface a user reads and
 * the way to repair or reinstall.
 *
 * `daex` is the command's name now and `ade` its permanent alias. A fresh
 * install writes both. A machine settled before `daex` existed gets its
 * `daex` from `ensureDaexAlias`, and only when the `ade` in the install
 * folder is one this app wrote and no `daex` sits beside it: the installer is
 * re-run, at most once per app version and without touching a shell profile
 * or the user PATH, which rewrites `ade` as it was and adds `daex` beside it.
 * Homebrew and install.sh add `daex` themselves.
 */

export type AdeCliAutoInstallOutcome =
  /** Turned off for this process (used by tests and packaging smokes). */
  | "disabled"
  /** A previous launch already settled this machine. */
  | "already-settled"
  /** Some other install already owns `ade` on the user's PATH. */
  | "already-available"
  /** This build cannot install it (no packaged installer / no local build). */
  | "unavailable"
  | "installed"
  | "failed";

type AdeCliAutoInstallArgs = {
  adeCli: Pick<ReturnType<typeof createAdeCliService>, "getStatus" | "installForUser">;
  logger: Logger;
  readState: () => GlobalState;
  writeState: (state: GlobalState) => void;
  /** This app's version: the `daex` step runs the installer at most once per version. */
  appVersion: string;
  /**
   * A file the Windows installer leaves when an update could neither refresh
   * nor restore ADE's own `ade` shim (`windows-install-setup.ps1`). Its presence
   * overrides the run-once marker: the shim may be half-written, so it is
   * rewritten, and the file is removed only once that succeeds.
   */
  repairRequestPath?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
};

/**
 * An AppImage's `ade` is a shim that names the image file, and that file moves
 * when the user moves it and on every update, which renames it to the new
 * version. The running image re-points a shim of its own kind and nothing else.
 */
function appImageShimNamesAnotherFile(shimPath: string, appImage: string): boolean {
  let shim: string;
  try {
    shim = fs.readFileSync(shimPath, "utf8");
  } catch {
    return false;
  }
  return shim.includes("ADE_APPIMAGE_CLI=1") && !shim.includes(`'${appImage.replace(/'/g, "'\\''")}'`);
}

function readPackagedChannel(binDir: string): string {
  try {
    return fs.readFileSync(path.join(binDir, "..", "channel"), "utf8").trim().toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Before the fix, a Windows Alpha build ran `install-path.cmd` with no target,
 * which wrote the Stable `ade.cmd` and `daex.cmd` running the Alpha wrapper, so
 * a person's `ade` reached the Alpha brain. Stable repairs its own names: true
 * when the shim at `shimPath` runs another install's `ade-cli\bin` wrapper
 * whose packaged channel differs from this install's. A shim that runs a moved
 * or removed install of the same channel, or a file another tool wrote, is left
 * as it is.
 */
function windowsShimRunsAnotherChannel(shimPath: string, ownBinDir: string | null): boolean {
  if (process.platform !== "win32" || !ownBinDir) return false;
  let shim: string;
  try {
    if (fs.statSync(shimPath).size > 64 * 1024) return false;
    shim = fs.readFileSync(shimPath, "utf8");
  } catch {
    return false;
  }
  const target = /"([^"\r\n]*[\\/]ade-cli[\\/]bin[\\/][^"\\/\r\n]+)"/i.exec(shim)?.[1];
  if (!target) return false;
  const targetBinDir = path.dirname(target);
  if (pathsEqual(path.resolve(targetBinDir), path.resolve(ownBinDir))) return false;
  if (!fs.existsSync(targetBinDir)) return false;
  return readPackagedChannel(targetBinDir) !== readPackagedChannel(ownBinDir);
}

function isSameFile(first: string, second: string): boolean {
  try {
    return fs.realpathSync(first) === fs.realpathSync(second);
  } catch {
    return first === second;
  }
}

export async function runAdeCliAutoInstall(
  args: AdeCliAutoInstallArgs,
): Promise<AdeCliAutoInstallOutcome> {
  try {
    return await attemptAdeCliAutoInstall(args);
  } catch (error) {
    // Nothing here is allowed to reach startup. `installForUser` already
    // resolves its own failures, so a throw means something unexpected — say so
    // once, at warn, and leave the machine unsettled so an update can retry.
    args.logger.warn("ade_cli.auto_install_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return "failed";
  }
}

async function attemptAdeCliAutoInstall(
  args: AdeCliAutoInstallArgs,
): Promise<AdeCliAutoInstallOutcome> {
  const env = args.env ?? process.env;
  if (env.ADE_DISABLE_CLI_AUTO_INSTALL === "1") return "disabled";

  const repairRequested = args.repairRequestPath != null && fs.existsSync(args.repairRequestPath);
  const appImage = runningAppImagePath(env);
  let staleAppImageShim = false;
  let foreignChannelShim = false;
  if (appImage != null || process.platform === "win32") {
    const { terminalCommandPath, installTargetPath, bundledBinDir, installAvailable } = await args.adeCli.getStatus();
    if (appImage != null) {
      // Another `ade` first on PATH is the user's choice; installing would reorder it.
      staleAppImageShim = (terminalCommandPath == null || isSameFile(terminalCommandPath, installTargetPath))
        && appImageShimNamesAnotherFile(installTargetPath, appImage);
    }
    foreignChannelShim = installAvailable && windowsShimRunsAnotherChannel(installTargetPath, bundledBinDir);
    if (foreignChannelShim) {
      args.logger.info("ade_cli.foreign_channel_shim_repair", { installTargetPath });
    }
  }
  const repair = repairRequested || staleAppImageShim || foreignChannelShim;
  const state = args.readState();
  if (state.adeCliAutoInstall && !repair) {
    await ensureDaexAlias(args, state.adeCliAutoInstall);
    return "already-settled";
  }

  const settle = (marker: AdeCliAutoInstall): void => {
    // Re-read: the state file is shared with the rest of main, and this task is
    // deliberately deferred, so anything could have written it meanwhile.
    args.writeState({ ...args.readState(), adeCliAutoInstall: marker });
    if (repairRequested && args.repairRequestPath) {
      fs.rmSync(args.repairRequestPath, { force: true });
    }
  };
  const completedAt = (args.now ?? (() => new Date()))().toISOString();

  const status = await args.adeCli.getStatus();
  // A half-written shim still resolves on PATH, so a repair skips this check.
  if (status.terminalInstalled && !repair) {
    settle({ completedAt, outcome: "already-available", command: status.command });
    return "already-available";
  }
  if (!status.installAvailable) {
    args.logger.debug("ade_cli.auto_install_skipped", {
      command: status.command,
      reason: "installer_unavailable",
    });
    return "unavailable";
  }

  const result = await args.adeCli.installForUser();
  if (!result.ok) {
    args.logger.warn("ade_cli.auto_install_failed", {
      command: result.status.command,
      installTargetPath: result.status.installTargetPath,
      message: result.message,
    });
    return "failed";
  }
  // A fresh install writes `daex` beside `ade`. The next launch's `daex` step
  // marks it done, or leaves the re-run to the next app version.
  settle({ completedAt, outcome: "installed", command: result.status.command, daexAliasAttemptVersion: args.appVersion });
  args.logger.info("ade_cli.auto_install", {
    ok: true,
    command: result.status.command,
    installTargetPath: result.status.installTargetPath,
    message: result.message,
  });
  return "installed";
}

function pathEntryExists(filePath: string): boolean {
  try {
    fs.lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * True when the command at `filePath` is one this app's installer wrote (the
 * same test `ade-cli-install-path.sh|.cmd` makes before replacing a `daex`): a
 * link into an `ade-cli/bin` folder, an AppImage shim, or a Windows shim that
 * runs `ade-cli\bin\ade.cmd`. Homebrew's and install.sh's are neither.
 */
function isDaexOwnCommand(filePath: string): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    return false;
  }
  if (stat.isSymbolicLink()) {
    try {
      return fs.readlinkSync(filePath).replace(/\\/g, "/").includes("/ade-cli/bin/");
    } catch {
      return false;
    }
  }
  if (!stat.isFile() || stat.size > 64 * 1024) return false;
  try {
    const text = fs.readFileSync(filePath, "utf8");
    return text.includes("ADE_APPIMAGE_CLI") || /ade-cli[\\/]bin[\\/]ade/i.test(text);
  } catch {
    return false;
  }
}

/**
 * Add `daex` beside an `ade` this app installed before `daex` existed. Decided
 * from the files in the install folder, not from PATH. Marked done once the
 * `daex` file is there, or when there is nothing of ours to add it beside. It
 * never writes over an `ade` or a `daex` another install owns. The installer
 * runs at most once per app version (`daexAliasAttemptVersion`), so one that
 * fails or writes no `daex` waits for an update.
 */
async function ensureDaexAlias(args: AdeCliAutoInstallArgs, marker: AdeCliAutoInstall): Promise<void> {
  if (marker.daexAliasCheckedV2At) return;
  const checkedAt = (args.now ?? (() => new Date()))().toISOString();
  const updateMarker = (fields: Partial<AdeCliAutoInstall>): void => {
    const current = args.readState();
    if (!current.adeCliAutoInstall) return;
    args.writeState({ ...current, adeCliAutoInstall: { ...current.adeCliAutoInstall, ...fields } });
  };
  const markChecked = (): void => updateMarker({ daexAliasCheckedV2At: checkedAt });
  const status = await args.adeCli.getStatus();
  const aliasPath = status.aliasInstallTargetPath;
  if (!status.aliasCommand || !aliasPath) {
    markChecked();
    return;
  }
  // A `daex` is there already (ours, or another install's that stays as it is),
  // or the `ade` there is not ours (Homebrew and install.sh add `daex` themselves).
  if (pathEntryExists(aliasPath) || !isDaexOwnCommand(status.installTargetPath)) {
    markChecked();
    return;
  }
  // This build cannot install: an update retries.
  if (!status.installAvailable) return;
  if (marker.daexAliasAttemptVersion === args.appVersion) return;
  // Files only: a folder the person took off PATH, leaving its `ade`, stays off.
  const result = await args.adeCli.installForUser({ keepPath: true });
  if (result.ok && pathEntryExists(aliasPath)) {
    markChecked();
    args.logger.info("ade_cli.daex_alias_installed", {
      command: status.aliasCommand,
      aliasInstallTargetPath: aliasPath,
    });
    return;
  }
  updateMarker({ daexAliasAttemptVersion: args.appVersion });
  args.logger.warn("ade_cli.daex_alias_failed", {
    command: status.aliasCommand,
    aliasInstallTargetPath: aliasPath,
    appVersion: args.appVersion,
    message: result.ok ? "the installer ran but did not write the daex command" : result.message,
  });
}
