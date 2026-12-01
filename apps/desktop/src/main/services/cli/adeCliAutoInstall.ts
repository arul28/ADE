import fs from "node:fs";
import path from "node:path";
import type { Logger } from "../logging/logger";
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
 * `daex` once (`addDaexAliasOnce`), and only when the `ade` in the install
 * folder is one this app wrote and no `daex` sits beside it: the installer is
 * re-run, which rewrites `ade` as it was and adds `daex` beside it, so no
 * profile changes. Homebrew and install.sh add `daex` themselves.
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
  if (appImage != null) {
    const { terminalCommandPath, installTargetPath } = await args.adeCli.getStatus();
    // Another `ade` first on PATH is the user's choice; installing would reorder it.
    staleAppImageShim = (terminalCommandPath == null || isSameFile(terminalCommandPath, installTargetPath))
      && appImageShimNamesAnotherFile(installTargetPath, appImage);
  }
  const repair = repairRequested || staleAppImageShim;
  const state = args.readState();
  if (state.adeCliAutoInstall && !repair) {
    await addDaexAliasOnce(args, state.adeCliAutoInstall);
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
  // A fresh install writes `daex` beside `ade`; when it did, there is nothing
  // left to add. When it did not, the next launch checks again.
  const twinWritten = result.status.aliasCommand != null
    && pathEntryExists(daexTwinPath(result.status.installTargetPath, result.status.aliasCommand));
  const marker: AdeCliAutoInstall = {
    completedAt,
    outcome: "installed",
    command: result.status.command,
    ...(twinWritten || result.status.aliasCommand == null ? { daexAliasCheckedV2At: completedAt } : {}),
  };
  settle(marker);
  args.logger.info("ade_cli.auto_install", {
    ok: true,
    command: result.status.command,
    installTargetPath: result.status.installTargetPath,
    message: result.message,
  });
  return "installed";
}

/** Where the `daex` twin of the installed `ade` goes: the same folder. */
function daexTwinPath(installTargetPath: string, aliasCommand: string): string {
  return path.join(path.dirname(installTargetPath), process.platform === "win32" ? `${aliasCommand}.cmd` : aliasCommand);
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
 * never writes over an `ade` or a `daex` another install owns.
 */
async function addDaexAliasOnce(args: AdeCliAutoInstallArgs, marker: AdeCliAutoInstall): Promise<void> {
  if (marker.daexAliasCheckedV2At) return;
  const checkedAt = (args.now ?? (() => new Date()))().toISOString();
  const markChecked = (): void => {
    const current = args.readState();
    if (!current.adeCliAutoInstall) return;
    args.writeState({ ...current, adeCliAutoInstall: { ...current.adeCliAutoInstall, daexAliasCheckedV2At: checkedAt } });
  };
  const status = await args.adeCli.getStatus();
  if (!status.aliasCommand) {
    markChecked();
    return;
  }
  const twinPath = daexTwinPath(status.installTargetPath, status.aliasCommand);
  // A `daex` is there already (ours, or another install's that stays as it is),
  // or the `ade` there is not ours (Homebrew and install.sh add `daex` themselves).
  if (pathEntryExists(twinPath) || !isDaexOwnCommand(status.installTargetPath)) {
    markChecked();
    return;
  }
  // This build cannot install: an update retries.
  if (!status.installAvailable) return;
  const result = await args.adeCli.installForUser();
  if (result.ok && pathEntryExists(twinPath)) {
    markChecked();
    args.logger.info("ade_cli.daex_alias_installed", {
      command: status.aliasCommand,
      installTargetPath: twinPath,
    });
    return;
  }
  // Not marked: the next launch tries again.
  args.logger.warn("ade_cli.daex_alias_failed", {
    command: status.aliasCommand,
    installTargetPath: twinPath,
    message: result.ok ? "the installer ran but did not write the daex command" : result.message,
  });
}
