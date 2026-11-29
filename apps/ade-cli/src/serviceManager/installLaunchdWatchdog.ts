import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ADE_RUNTIME_SERVICE_NAME,
  currentUid,
  resolveAssociatedAppBundleId,
  type AdeServiceCommand,
  loadLaunchAgent,
  MATERIALIZE_DATALESS_FILES_KEY,
  type ServiceManagerSpawnSync,
} from "./common";
import { BRAND } from "../../../desktop/src/shared/brand";
import { resolveDefaultAdeHome } from "../../../desktop/src/shared/adeDirNames";

/**
 * A second, tiny launch agent whose only job is to notice a wedged brain.
 *
 * The brain's own service (`com.ade.runtime`) has `KeepAlive=true`, which only
 * reacts to an exit. A brain that hangs while staying alive is therefore
 * invisible to launchd -- the 2026-08-05 incident. This agent runs every
 * `StartInterval` seconds, reads the brain's heartbeat file, and SIGKILLs a
 * brain that has stopped beating. KeepAlive then does the restart. The check
 * also runs `launchctl kickstart` on the brain's own job after a kill, because
 * a domain in on-demand-only mode ignores KeepAlive; that asks launchd to start
 * the job it owns, so the watchdog still cannot become a competing supervisor.
 *
 * It is a separate agent rather than a thread inside the brain because the
 * whole point is to survive the brain being wedged.
 */

export const ADE_WATCHDOG_START_INTERVAL_SECONDS = 60;

/**
 * `com.ade.runtime` -> `com.ade.watchdog`, `com.ade.runtime.beta` ->
 * `com.ade.watchdog.beta`. Channels must not share a watchdog: each has its own
 * ADE home, heartbeat file, and brain.
 */
export function resolveWatchdogServiceName(
  runtimeServiceName: string = ADE_RUNTIME_SERVICE_NAME,
): string {
  const trimmed = runtimeServiceName.trim() || "com.ade.runtime";
  return trimmed.includes("runtime")
    ? trimmed.replace("runtime", "watchdog")
    : `${trimmed}.watchdog`;
}

export function watchdogLaunchAgentPath(
  homeDir = os.homedir(),
  runtimeServiceName: string = ADE_RUNTIME_SERVICE_NAME,
): string {
  return path.join(
    homeDir,
    "Library",
    "LaunchAgents",
    `${resolveWatchdogServiceName(runtimeServiceName)}.plist`,
  );
}

/** The small check entry the CLI build writes next to `cli.cjs` (`src/watchdogCheckEntry.ts`). */
export const WATCHDOG_CHECK_ENTRY_FILE = "watchdogCheck.cjs";

/**
 * The brain's own command, run as the watchdog check, so the watchdog always
 * runs the exact binary and build the brain was installed from. When the
 * small check entry sits next to the brain's `cli.cjs` (every packaged and
 * built CLI), it runs that in place of the CLI: launchd starts the check every
 * minute, and the full CLI costs about 0.3 s of CPU and 235 MB per start.
 * Otherwise (a source run) `serve` becomes `runtime watchdog-check`.
 */
export function watchdogCommand(
  command: AdeServiceCommand,
  fileExists: (filePath: string) => boolean = fs.existsSync,
): AdeServiceCommand {
  const args = [...command.args];
  const cliIndex = args.findIndex((arg) => path.basename(arg) === "cli.cjs");
  const checkEntry = cliIndex >= 0 ? path.join(path.dirname(args[cliIndex]!), WATCHDOG_CHECK_ENTRY_FILE) : null;
  if (checkEntry && fileExists(checkEntry)) {
    // The entry takes no arguments: whatever followed `cli.cjs` was for `serve`.
    args.splice(cliIndex, args.length - cliIndex, checkEntry);
  } else {
    const serveIndex = args.lastIndexOf("serve");
    if (serveIndex >= 0) {
      args.splice(serveIndex, 1, "runtime", "watchdog-check");
    } else {
      args.push("runtime", "watchdog-check");
    }
  }
  return {
    command: command.command,
    args,
    env: {
      ...(command.env ?? {}),
      // The check must never install or reload the service. Its authority is
      // "kill a pid that stopped beating" and then kickstart launchd's own job.
      ADE_DISABLE_RUNTIME_SERVICE_INSTALL: "1",
    },
  };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * `MaterializeDatalessFiles` matters more here than anywhere else in ADE, and
 * for a reason that is not obvious.
 *
 * The check reads the brain's heartbeat file under the ADE home. If that home
 * sits in a folder a cloud provider evicts, the read fails with EDEADLK the
 * moment the file is a dataless placeholder. That does not cause a wrong kill:
 * an unreadable heartbeat degrades to the `absent` verdict, which kills
 * nothing. It causes the opposite, and the quieter failure -- the agent can
 * never reach a verdict at all, so it is permanently blind and a genuinely
 * wedged brain is never caught. Blindness that presents as silence is worse
 * than blindness that presents as noise, because nothing reports it.
 *
 * Grant the same materialization policy the brain gets, so `absent` keeps
 * meaning "the brain wrote nothing" instead of also meaning "this agent was not
 * allowed to look".
 *
 * No `ProcessType`: unlike the brain, this is a one-shot check that nothing
 * waits on, so launchd's default resource limits are the honest classification
 * for it. Materialization and process type are independent keys, and only the
 * first one describes a correctness requirement.
 */
export function renderWatchdogLaunchdPlist(args: {
  command: AdeServiceCommand;
  homeDir?: string;
  runtimeServiceName?: string;
  startIntervalSeconds?: number;
}): string {
  const homeDir = args.homeDir ?? os.homedir();
  const label = resolveWatchdogServiceName(args.runtimeServiceName ?? ADE_RUNTIME_SERVICE_NAME);
  const command = watchdogCommand(args.command);
  const adeHome =
    command.env?.ADE_HOME?.trim()
    || process.env.ADE_HOME?.trim()
    || resolveDefaultAdeHome(null, homeDir);
  const runtimeLogDir = path.join(adeHome, "runtime");
  const startInterval = Math.max(
    15,
    Math.floor(args.startIntervalSeconds ?? ADE_WATCHDOG_START_INTERVAL_SECONDS),
  );
  const programArguments = [command.command, ...command.args]
    .map((value) => `    <string>${escapeXml(value)}</string>`)
    .join("\n");
  const envEntries = Object.entries(command.env ?? {});
  const envBlock = envEntries.length
    ? [
        "  <key>EnvironmentVariables</key>",
        "  <dict>",
        ...envEntries.flatMap(([key, value]) => [
          `    <key>${escapeXml(key)}</key>`,
          `    <string>${escapeXml(value)}</string>`,
        ]),
        "  </dict>",
      ].join("\n")
    : "";
  return [
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(label)}</string>
  <key>AssociatedBundleIdentifiers</key>
  <array>
    <string>${escapeXml(resolveAssociatedAppBundleId({ ...process.env, ...command.env }))}</string>
  </array>
  <key>ProgramArguments</key>
  <array>
${programArguments}
  </array>
  <key>StartInterval</key>
  <integer>${startInterval}</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>${MATERIALIZE_DATALESS_FILES_KEY}</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escapeXml(path.join(runtimeLogDir, "watchdog.out.log"))}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(path.join(runtimeLogDir, "watchdog.err.log"))}</string>`,
    envBlock,
    `</dict>
</plist>
`,
  ]
    .filter(Boolean)
    .join("\n");
}

export type WatchdogInstallOutcome = {
  installed: boolean;
  path: string;
  message: string;
};

/**
 * Best effort by design: the watchdog is a safety net around the brain, so
 * failing to install it must never fail the brain's own install. The caller
 * logs the outcome and moves on.
 */
export function installLaunchdWatchdogAgent(deps: {
  command: AdeServiceCommand;
  homeDir?: string;
  spawnSync?: ServiceManagerSpawnSync;
  runtimeServiceName?: string;
  startIntervalSeconds?: number;
}): WatchdogInstallOutcome {
  const run = deps.spawnSync ?? spawnSync;
  const homeDir = deps.homeDir ?? os.homedir();
  const runtimeServiceName = deps.runtimeServiceName ?? ADE_RUNTIME_SERVICE_NAME;
  const servicePath = watchdogLaunchAgentPath(homeDir, runtimeServiceName);
  const plist = renderWatchdogLaunchdPlist({
    command: deps.command,
    homeDir,
    runtimeServiceName,
    startIntervalSeconds: deps.startIntervalSeconds,
  });
  try {
    fs.mkdirSync(path.dirname(servicePath), { recursive: true });
    const existing = fs.existsSync(servicePath) ? fs.readFileSync(servicePath, "utf8") : null;
    if (existing !== plist) {
      fs.writeFileSync(servicePath, plist, "utf8");
    }
    // Reload unconditionally: an unchanged plist can still be unloaded (after a
    // logout, a manual `launchctl unload`, or a failed previous install).
    run("launchctl", ["unload", servicePath], { stdio: "ignore" });
    const load = loadLaunchAgent(servicePath, resolveWatchdogServiceName(runtimeServiceName), run);
    if (!load.ok) {
      return {
        installed: false,
        path: servicePath,
        message: `The ${BRAND.NAME} watchdog agent could not be loaded. ${load.detail}`,
      };
    }
    return {
      installed: true,
      path: servicePath,
      message: `${BRAND.NAME} watchdog agent installed.`,
    };
  } catch (error) {
    return {
      installed: false,
      path: servicePath,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

export function uninstallLaunchdWatchdogAgent(deps: {
  homeDir?: string;
  spawnSync?: ServiceManagerSpawnSync;
  runtimeServiceName?: string;
} = {}): WatchdogInstallOutcome {
  const run = deps.spawnSync ?? spawnSync;
  const homeDir = deps.homeDir ?? os.homedir();
  const runtimeServiceName = deps.runtimeServiceName ?? ADE_RUNTIME_SERVICE_NAME;
  const servicePath = watchdogLaunchAgentPath(homeDir, runtimeServiceName);
  const label = resolveWatchdogServiceName(runtimeServiceName);
  const uid = currentUid();
  run("launchctl", ["bootout", `gui/${uid}/${label}`], { stdio: "ignore" });
  run("launchctl", ["unload", servicePath], { stdio: "ignore" });
  try {
    fs.unlinkSync(servicePath);
  } catch {
    // Already absent, which is the desired end state.
  }
  return {
    installed: false,
    path: servicePath,
    message: `${BRAND.NAME} watchdog agent removed.`,
  };
}
