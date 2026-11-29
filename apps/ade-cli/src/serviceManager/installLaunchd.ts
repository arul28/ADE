import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ADE_RUNTIME_SERVICE_NAME,
  type AdeServiceCommand,
  resolveAssociatedAppBundleId,
  BACKGROUND_ITEM_BLOCKED_MESSAGE,
  currentUid,
  type BackgroundItemStatus,
  launchAgentDisabledListArgs,
  loadLaunchAgent,
  MATERIALIZE_DATALESS_FILES_KEY,
  listStaleChannelServePids,
  parseLaunchAgentDisabled,
  readPidElapsedMs,
  resolveAdeServeCliScriptPath,
  resolveAdeServeCommand,
  RUNTIME_SERVICE_HANDOVER_TIMEOUT_MS,
  runServiceCommandAsync,
  serviceManagerResultText,
  sleepSync,
  type ServiceManagerProcessResult,
  type ServiceManagerResult,
  type ServiceManagerSpawnSync,
  type ServiceManagerStatusResult,
  terminatePidGracefully,
  terminatePidGracefullyAsync,
  type TerminatePidDeps,
} from "./common";
import { refuseSelfServiceMutation, withoutOwnAncestors } from "./processAncestry";
import {
  installLaunchdWatchdogAgent,
  uninstallLaunchdWatchdogAgent,
} from "./installLaunchdWatchdog";
import {
  awaitServiceHandover,
  awaitYoungBrainStart,
  defaultResponsivenessProbe,
  type HandoverWaitDeps,
  serviceHandoverSleep,
} from "./serviceHandover";
import { ENTRYPOINT_SUPERVISOR_ENV, restartEntrypointSupervisedBrain } from "./entrypointSupervisor";
import {
  detectSyncHostSingletonConflict,
  formatSyncHostSingletonConflictMessage,
  isSameChannelSyncHostOwner,
  type SyncHostSingletonDeps,
} from "../services/sync/syncHostSingleton";
import { BRAND } from "../../../desktop/src/shared/brand";
import { resolveDefaultAdeHome } from "../../../desktop/src/shared/adeDirNames";

type LaunchdServiceManagerDeps = {
  command?: AdeServiceCommand;
  spawnSync?: ServiceManagerSpawnSync;
  homeDir?: string;
  syncHostSingletonDeps?: SyncHostSingletonDeps;
  terminateDeps?: TerminatePidDeps;
  env?: NodeJS.ProcessEnv;
  currentPid?: number;
  parentPid?: (pid: number) => number | null;
  /** Defaults on. Repair-only callers may skip the preflight RPC probe. */
  probeResponsiveness?: boolean;
  responsivenessProbe?: (args: {
    socketPath: string;
    timeoutMs: number;
    command: AdeServiceCommand;
  }) => boolean;
  handoverTimeoutMs?: number;
  handoverPollMs?: number;
  handoverPidAlive?: (pid: number) => boolean;
  /** Age of a live service pid; tests inject it, production asks `ps`. */
  pidElapsedMs?: (pid: number, run: ServiceManagerSpawnSync) => number | null;
  /** Whether the brain has recorded a fresh streak of startup failures; tests inject it. */
  recentCrashLoop?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
};

type LaunchdServiceUninstallDeps = {
  spawnSync?: ServiceManagerSpawnSync;
  homeDir?: string;
  terminateDeps?: TerminatePidDeps;
  env?: NodeJS.ProcessEnv;
  currentPid?: number;
  parentPid?: (pid: number) => number | null;
};

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function plistArray(values: string[]): string {
  return [
    "<array>",
    ...values.map((value) => `  <string>${escapeXml(value)}</string>`),
    "</array>",
  ].join("\n");
}

function launchdPrintOutputText(result: ReturnType<ServiceManagerSpawnSync>): string {
  if (typeof result.stdout === "string") return result.stdout;
  if (Buffer.isBuffer(result.stdout)) return result.stdout.toString("utf8");
  return "";
}

/**
 * `serviceName` is a parameter rather than only the module constant because
 * `ADE_RUNTIME_SERVICE_NAME` is frozen from `process.env` at import time.
 * Callers that resolve a channel from an environment they were handed — the
 * diagnostic collector, and every test that points ADE at a temp home — would
 * otherwise silently read the stable channel's plist.
 */
export function launchAgentPath(
  homeDir = os.homedir(),
  serviceName: string = ADE_RUNTIME_SERVICE_NAME,
): string {
  return path.join(homeDir, "Library", "LaunchAgents", `${serviceName}.plist`);
}

/**
 * Asks macOS Background Task Management about a launch agent plist.
 *
 * `osascript`'s Objective-C bridge reaches `+[SMAppService
 * statusForLegacyURL:]` (Swift: `statusForLegacyPlist(at:)`, macOS 13+)
 * without shipping a native helper, and needs no admin rights — unlike
 * `sfltool dumpbtm`, which prompts for a password. The raw values are
 * `SMAppService.Status`: 0 notRegistered, 1 enabled, 2 requiresApproval,
 * 3 notFound. Anything else, including an older macOS without the class, is
 * `unknown`; callers must treat that as "no evidence", never as blocked.
 */
const BACKGROUND_ITEM_STATUS_SCRIPT = [
  "ObjC.import('ServiceManagement');",
  "function run(argv) {",
  "  var service = $.SMAppService;",
  "  if (!service || typeof service.statusForLegacyURL !== 'function') return -1;",
  "  return service.statusForLegacyURL($.NSURL.fileURLWithPath(argv[0]));",
  "}",
].join("\n");

export function parseBackgroundItemStatus(output: string): BackgroundItemStatus {
  switch (output.trim()) {
    case "0": return "not_registered";
    case "1": return "enabled";
    case "2": return "requires_approval";
    case "3": return "not_found";
    default: return "unknown";
  }
}

/** The one command that reads a launch agent's Background Items status. */
export function backgroundItemStatusCommand(plistPath: string): { command: string; args: string[] } {
  return {
    command: "/usr/bin/osascript",
    args: ["-l", "JavaScript", "-e", BACKGROUND_ITEM_STATUS_SCRIPT, plistPath],
  };
}

export function readLaunchdBackgroundItemStatus(
  plistPath: string,
  run: ServiceManagerSpawnSync = spawnSync,
): BackgroundItemStatus {
  if (process.platform !== "darwin") return "unknown";
  try {
    const { command, args } = backgroundItemStatusCommand(plistPath);
    const result = run(command, args, { encoding: "utf8", timeout: 5_000 });
    if (result.status !== 0) return "unknown";
    return parseBackgroundItemStatus(launchdPrintOutputText(result));
  } catch {
    return "unknown";
  }
}

/**
 * The desktop asks for service status every couple of seconds while the brain
 * is down, on its main thread; an `osascript` per poll would stall the UI. The
 * answer only changes when a person flips a switch in System Settings, so a
 * few seconds of staleness costs nothing.
 */
const BACKGROUND_ITEM_CACHE_MS = 5_000;
const backgroundItemCache = new Map<string, { status: BackgroundItemStatus; at: number }>();

function* cachedBackgroundItemStatusSteps(plistPath: string): LaunchdStatusSteps<BackgroundItemStatus> {
  const cached = backgroundItemCache.get(plistPath);
  if (cached && Date.now() - cached.at < BACKGROUND_ITEM_CACHE_MS) return cached.status;
  let status: BackgroundItemStatus = "unknown";
  if (process.platform === "darwin") {
    const { command, args } = backgroundItemStatusCommand(plistPath);
    const result = yield { command, args, timeoutMs: 5_000 };
    if (result.status === 0) status = parseBackgroundItemStatus(launchdPrintOutputText(result));
  }
  backgroundItemCache.set(plistPath, { status, at: Date.now() });
  return status;
}

export function isLaunchdPrintRunning(output: string): boolean {
  return /\bstate\s*=\s*running\b/i.test(output);
}

export function parseLaunchdPrintPid(output: string): number | null {
  const match = output.match(/\bpid\s*=\s*(\d+)\b/i);
  if (!match) return null;
  const pid = Number(match[1]);
  return Number.isFinite(pid) && pid > 0 ? Math.floor(pid) : null;
}

/**
 * `ThrottleInterval` is stated explicitly rather than left to launchd's default
 * (which is also 10s) because this service's crash-loop window is a real,
 * observed failure: while `/Applications/ADE.app` is being swapped the brain can
 * be restarted onto half-written files and die instantly -- the
 * `Cannot find module '/serve'` loop. The floor is what turns that into a slow,
 * self-healing retry instead of a hot spin, so it should not silently inherit
 * whatever a future launchd decides the default is.
 *
 * `MaterializeDatalessFiles` is why a brain can read a user's project at all
 * when that project lives in iCloud Drive, Dropbox, or any other provider that
 * evicts file contents. `read(2)` returns EDEADLK -- which libuv has no name for
 * and reports as "Unknown system error -11" -- when the file is a dataless
 * placeholder and the reading process's I/O policy disallows on-demand
 * materialization (read(2) and setiopolicy_np(3)). The per-process switch is
 * `setiopolicy_np(IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, ...)`, which Node
 * and Electron do not expose; launchd.plist(5) exposes the same switch as this
 * key, so the launch agent can grant it without any native code. Set it on the
 * job and every read the brain makes downloads what it needs, exactly as the
 * desktop app's own reads do.
 *
 * `ProcessType` is `Interactive` because launchd otherwise "applies light
 * resource limits to the job, throttling its CPU usage and I/O bandwidth".
 * The brain is not a background chore: every action the user takes in the
 * desktop app is a blocking RPC to this process. launchd.plist(5) reserves
 * `Interactive` for jobs whose responsiveness the app depends on and that
 * cannot be made `Adaptive` -- `Adaptive` tracks activity over XPC connections,
 * which a Node process does not open. Both conditions describe this job.
 *
 * `LowPriorityIO` is stated for the same reason as `ThrottleInterval`: the
 * failure being fixed here is a filesystem-I/O failure, so the job says out
 * loud that its reads are not low priority instead of inheriting a default.
 *
 * All three are optional keys that describe policy, not structure: a macOS old
 * enough not to know one of them still has a complete, loadable job definition
 * without it, and falls back to exactly today's behaviour.
 */
export function renderLaunchdPlist(command: AdeServiceCommand, homeDir = os.homedir()): string {
  const envEntries = Object.entries(command.env ?? {});
  const adeHome = command.env?.ADE_HOME?.trim() || process.env.ADE_HOME?.trim() || resolveDefaultAdeHome(null, homeDir);
  const runtimeLogDir = path.join(adeHome, "runtime");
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
  const sections = [
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${ADE_RUNTIME_SERVICE_NAME}</string>
  <key>AssociatedBundleIdentifiers</key>
  <array>
    <string>${escapeXml(resolveAssociatedAppBundleId({ ...process.env, ...command.env }))}</string>
  </array>
  <key>ProgramArguments</key>
${plistArray([command.command, ...command.args]).split("\n").map((line) => `  ${line}`).join("\n")}
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>${MATERIALIZE_DATALESS_FILES_KEY}</key>
  <true/>
  <key>LowPriorityIO</key>
  <false/>
  <key>StandardOutPath</key>
  <string>${escapeXml(path.join(runtimeLogDir, "launchd.out.log"))}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(path.join(runtimeLogDir, "launchd.err.log"))}</string>`,
    envBlock,
    `</dict>
</plist>
`,
  ].filter(Boolean);
  return sections.join("\n");
}

function getLoadedLaunchdState(
  run: ServiceManagerSpawnSync,
): { running: boolean; pid: number | null } | null {
  const uid = currentUid();
  let print = run("launchctl", ["print", `gui/${uid}/${ADE_RUNTIME_SERVICE_NAME}`], { encoding: "utf8" });
  if (print.status !== 0) {
    const userPrint = run("launchctl", ["print", `user/${uid}/${ADE_RUNTIME_SERVICE_NAME}`], { encoding: "utf8" });
    if (userPrint.status === 0) {
      print = userPrint;
    }
  }
  if (print.status !== 0) return null;
  const output = launchdPrintOutputText(print);
  return {
    running: isLaunchdPrintRunning(output),
    pid: parseLaunchdPrintPid(output),
  };
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * `terminatePidGracefully*` now dispatches on platform, because Windows has no
 * catchable SIGTERM and needs a cooperative RPC shutdown instead. This file is
 * the launchd manager: everything it terminates is a macOS process, so pin the
 * POSIX branch rather than letting `process.platform` decide -- otherwise the
 * cross-platform unit tests for this module take the win32 path when they run
 * on a Windows host.
 */
/** The stopped brain is this home's: its socket names the `runtime` folder its start record is in. */
function launchdTerminateDeps(deps: TerminatePidDeps | undefined, runtimeSocketPath: string): TerminatePidDeps {
  return { ...deps, platform: deps?.platform ?? "darwin", runtimeSocketPath: deps?.runtimeSocketPath ?? runtimeSocketPath };
}

const LAUNCHD_REGISTER_RETRY_MS = 1_000;

function handoverFailure(
  servicePath: string,
  failureStep: NonNullable<ServiceManagerResult["failureStep"]>,
  message: string,
): ServiceManagerResult {
  return {
    ok: false,
    serviceName: ADE_RUNTIME_SERVICE_NAME,
    action: "install",
    path: servicePath,
    failureStep,
    message,
  };
}

/**
 * Asks launchd to start the service now. `kickstart` without `-k` is a no-op
 * for a job that is already running, so this only ever starts a stopped one.
 *
 * Needed because a launchd domain can sit in "on-demand-only mode": launchd
 * then ignores `RunAtLoad` and `KeepAlive`, logs `pending spawn, domain in
 * on-demand-only mode: com.ade.runtime`, and `launchctl print` shows the job
 * with `runs = 0` and `pended nondemand spawn = speculative`. Only an explicit
 * request starts it. A real Mac sat in that mode for days: every Repair,
 * reinstall and machine reset ended in a `replacement_pid` failure, and a
 * manual `launchctl kickstart` fixed it each time.
 *
 * Returns launchctl's own error when the kickstart fails, so a failure names
 * launchd's reason instead of only "no replacement pid".
 */
export function kickstartLaunchdService(run: ServiceManagerSpawnSync = spawnSync): string | null {
  const uid = currentUid();
  // The job lands in the gui domain from a desktop session and in the user
  // domain from ssh; `getLoadedLaunchdState` reads the same pair. The gui
  // error is the one worth reporting when both fail.
  let firstError: string | null = null;
  for (const domain of [`gui/${uid}`, `user/${uid}`]) {
    const result = run("launchctl", ["kickstart", `${domain}/${ADE_RUNTIME_SERVICE_NAME}`], { encoding: "utf8" });
    if (result.status === 0) return null;
    firstError ??= serviceManagerResultText(result) || `launchctl kickstart exited with status ${result.status ?? "unknown"}.`;
  }
  return firstError;
}

/**
 * The watchdog's restart after it kills a wedged brain. Waits (briefly) for the
 * killed pid to be gone first: a kickstart while launchd still counts the job
 * as running is a no-op, and on a domain that ignores KeepAlive nothing else
 * would start the replacement.
 */
export function kickstartLaunchdServiceAfterExit(
  killedPid: number,
  deps: { run?: ServiceManagerSpawnSync; pidAlive?: (pid: number) => boolean; waitMs?: number } = {},
): string | null {
  const alive = deps.pidAlive ?? pidAlive;
  const deadline = Date.now() + (deps.waitMs ?? 3_000);
  while (alive(killedPid) && Date.now() < deadline) sleepSync(50);
  return kickstartLaunchdService(deps.run ?? spawnSync);
}

/**
 * launchd's own words for a job it loaded and has not started:
 * `pended nondemand spawn = speculative` with `runs = 0`. Null when the job has
 * run, or when the print says nothing about a pending spawn.
 */
export function parseLaunchdPendingSpawn(output: string): string | null {
  const pended = output.match(/\bpended nondemand spawn\s*=\s*([^\n]+)/i);
  if (!pended) return null;
  const runs = output.match(/\bruns\s*=\s*(\d+)\b/i);
  if (runs && Number(runs[1]) > 0) return null;
  return pended[1].trim();
}

export function getLaunchdServiceMainPid(
  run: ServiceManagerSpawnSync = spawnSync,
): number | null {
  return getLoadedLaunchdState(run)?.pid ?? null;
}

export async function installLaunchdService(
  deps: LaunchdServiceManagerDeps = {},
): Promise<ServiceManagerResult> {
  const run = deps.spawnSync ?? spawnSync;
  const env = deps.env ?? process.env;
  const homeDir = deps.homeDir ?? os.homedir();
  const servicePath = launchAgentPath(homeDir);
  const command = deps.command ?? resolveAdeServeCommand();
  const adeHome = command.env?.ADE_HOME?.trim() || env.ADE_HOME?.trim() || resolveDefaultAdeHome(null, homeDir);
  const socketPath = path.join(adeHome, "sock", "ade.sock");
  const probeResponsiveness = deps.responsivenessProbe ?? defaultResponsivenessProbe;
  // A DAEX Cloud Mac's drive loop runs the brain (a NoMac service): a restart goes through it, and launchd's
  // service is never installed beside it to fight it for the socket.
  if (env[ENTRYPOINT_SUPERVISOR_ENV]?.trim() === "entrypoint") {
    const underEntrypoint = await restartEntrypointSupervisedBrain({
      command,
      env,
      homeDir,
      spawnSync: run,
      responsivenessProbe: deps.responsivenessProbe,
      handoverTimeoutMs: deps.handoverTimeoutMs,
      handoverPollMs: deps.handoverPollMs,
      sleep: deps.sleep,
      platform: "darwin",
    });
    if (underEntrypoint) return underEntrypoint;
  }
  fs.mkdirSync(path.dirname(servicePath), { recursive: true });
  const plist = renderLaunchdPlist(command, homeDir);
  fs.mkdirSync(path.join(adeHome, "runtime"), { recursive: true });
  const existingPlist = fs.existsSync(servicePath)
    ? fs.readFileSync(servicePath, "utf8")
    : null;
  const plistUnchanged = existingPlist === plist;
  const forceRestart = env.ADE_FORCE_RUNTIME_SERVICE_RESTART === "1";
  let loaded = getLoadedLaunchdState(run);
  if (!forceRestart && plistUnchanged && loaded?.running === true) {
    if (
      deps.probeResponsiveness === false
      || probeResponsiveness({ socketPath, timeoutMs: 1_500, command })
    ) {
      // Arm the watchdog even on the no-op path. Otherwise every machine that
      // was already running when this shipped -- which is all of them -- would
      // keep taking the early return and never get one.
      installLaunchdWatchdogAgent({ command, homeDir, spawnSync: run });
      return {
        ok: true,
        serviceName: ADE_RUNTIME_SERVICE_NAME,
        action: "install",
        path: servicePath,
        message: `${BRAND.NAME} service launchd service is already installed and running.`,
      };
    }
  }
  const isAlive = deps.handoverPidAlive ?? deps.terminateDeps?.pidAlive ?? pidAlive;
  const sleep = deps.sleep ?? serviceHandoverSleep;
  const timeoutMs = Math.max(0, deps.handoverTimeoutMs ?? RUNTIME_SERVICE_HANDOVER_TIMEOUT_MS);
  const pollMs = Math.max(10, deps.handoverPollMs ?? 100);
  const pidElapsedMs = deps.pidElapsedMs ?? readPidElapsedMs;

  const handoverWait: HandoverWaitDeps = {
    readSupervisedPid: () => {
      const replacement = getLoadedLaunchdState(run);
      return replacement?.running === true ? replacement.pid : null;
    },
    isAlive,
    probeResponsiveness,
    socketPath,
    command,
    sleep,
    pollMs,
  };

  const young = await awaitYoungBrainStart({
    definitionUnchanged: plistUnchanged,
    supervisedPid: loaded?.pid,
    running: loaded?.running === true,
    adeHome,
    recentCrashLoop: deps.recentCrashLoop,
    run,
    pidElapsedMs,
    timeoutMs,
    wait: handoverWait,
  });
  if (young.kind === "responsive") {
    installLaunchdWatchdogAgent({ command, homeDir, spawnSync: run });
    return {
      ok: true,
      serviceName: ADE_RUNTIME_SERVICE_NAME,
      action: "install",
      path: servicePath,
      message: `${BRAND.NAME} service launchd service is already installed; its background service finished starting.`,
    };
  }
  if (young.kind === "starting") {
    installLaunchdWatchdogAgent({ command, homeDir, spawnSync: run });
    return {
      ok: true,
      starting: true,
      serviceName: ADE_RUNTIME_SERVICE_NAME,
      action: "install",
      path: servicePath,
      message: `${BRAND.NAME} service launchd service is installed; the background service (pid ${young.pid}) is still starting.`,
    };
  }
  if (young.kind === "died") {
    // The young child died while we waited: fall through and (re)start it.
    loaded = getLoadedLaunchdState(run);
  }
  // Every brain this install may stop, read before anything is stopped: the
  // loaded child, stale same-channel serve processes (reaped below), and a
  // same-channel brain holding the mobile-sync singleton.
  const staleMatch = {
    cliScriptPath: resolveAdeServeCliScriptPath(command),
    primarySocketPath: socketPath,
    excludePids: loaded?.pid ? [loaded.pid] : [],
  };
  const staleBeforeStop = listStaleChannelServePids(run, staleMatch, "darwin");
  // From here on the service is being (re)started, so this install is the
  // channel's lifecycle authority. Same-channel brains holding the mobile
  // sync singleton are stale siblings of the service being installed and are
  // reaped; a brain from another channel keeps sync ownership and fails the
  // install so a beta update can never tear down the stable host.
  const conflict = detectSyncHostSingletonConflict(deps.syncHostSingletonDeps);
  const ownEnv = command.env ? { ...env, ...command.env } : env;
  const conflictIsOwnChannel = conflict ? isSameChannelSyncHostOwner(conflict.owner, ownEnv) : false;
  const selfBlock = refuseSelfServiceMutation({
    action: "install",
    path: servicePath,
    pids: [
      loaded?.pid,
      ...(staleBeforeStop.ok ? staleBeforeStop.pids : []),
      conflictIsOwnChannel ? conflict?.owner.pid : null,
    ],
    env,
    run,
    platform: "darwin",
    currentPid: deps.currentPid,
    parentPid: deps.parentPid,
  });
  if (selfBlock) return selfBlock;
  if (conflict) {
    if (!conflictIsOwnChannel) {
      // Keep the channel-owned launch-agent definition current even while a
      // different channel owns the machine-wide mobile-sync singleton. Older
      // Beta builds could leave com.ade.runtime.beta pointing into ADE.app;
      // refusing before writing preserved that mismatch forever and made the
      // desktop attach to an app-owned no-sync brain on every launch.
      if (!plistUnchanged) {
        fs.writeFileSync(servicePath, plist, "utf8");
        if (loaded?.running === true) {
          run("launchctl", ["unload", servicePath], { stdio: "ignore" });
          await terminatePidGracefullyAsync(loaded.pid, launchdTerminateDeps(deps.terminateDeps, socketPath));
        }
      }
      return {
        ok: false,
        serviceName: ADE_RUNTIME_SERVICE_NAME,
        action: "install",
        path: servicePath,
        message: `${formatSyncHostSingletonConflictMessage(conflict)} The ${ADE_RUNTIME_SERVICE_NAME} launch agent was updated for this ${BRAND.NAME} channel and will start when mobile sync is available.`,
      };
    }
    await terminatePidGracefullyAsync(conflict.owner.pid, launchdTerminateDeps(deps.terminateDeps, socketPath));
  }

  if (!plistUnchanged) {
    fs.writeFileSync(servicePath, plist, "utf8");
  }
  run("launchctl", ["unload", servicePath], { stdio: "ignore" });
  // launchctl unload does not reliably terminate a wedged child, and an
  // orphaned brain keeps the channel socket and sync lock hostage. Reap the
  // previous service child plus any stale same-channel serve processes
  // before loading the replacement.
  await terminatePidGracefullyAsync(loaded?.pid ?? null, launchdTerminateDeps(deps.terminateDeps, socketPath));
  // Scanned again rather than reusing the list above: a POSIX kill has no
  // identity check, and a pid from before the stops may name another process
  // by now. A failed scan is not "nothing to reap"; on macOS `ps` is part of
  // the base system, so a failure here means the host is broken in a way this
  // install cannot repair. Reaping nothing preserves the pre-existing behaviour.
  // This scan ran after the refusal, so a brain it finds that the refusal did
  // not see (the first scan failed, or the brain started since) is checked here.
  const staleScan = listStaleChannelServePids(run, staleMatch, "darwin");
  const reapable = withoutOwnAncestors(staleScan.ok ? staleScan.pids : [], {
    env,
    run,
    platform: "darwin",
    currentPid: deps.currentPid,
    parentPid: deps.parentPid,
  });
  for (const pid of reapable) {
    await terminatePidGracefullyAsync(pid, launchdTerminateDeps(deps.terminateDeps, socketPath));
  }
  let load = loadLaunchAgent(servicePath, ADE_RUNTIME_SERVICE_NAME, run);
  if (!load.ok) {
    // A bootout launchd has not finished tearing down refuses the same label
    // for a moment; one retry covers it without hiding a job that never loads.
    await sleep(LAUNCHD_REGISTER_RETRY_MS);
    load = loadLaunchAgent(servicePath, ADE_RUNTIME_SERVICE_NAME, run);
  }
  if (!load.ok) {
    return handoverFailure(
      servicePath,
      "launchd_register",
      `launchd did not register the ${BRAND.NAME} background service. ${load.detail}`,
    );
  }
  const kickstartError = kickstartLaunchdService(run);
  const oldPid = loaded?.pid ?? null;
  // A fresh full budget: the young-brain wait above may have spent all of its
  // own, and the real handover is the one whose outcome decides whether this
  // install reports `starting` or a failure.
  const { predecessorGone, replacementPid, replacementResponsive } = await awaitServiceHandover(
    handoverWait,
    oldPid,
    timeoutMs,
  );

  if (!predecessorGone) {
    return handoverFailure(
      servicePath,
      "predecessor_exit",
      `${BRAND.NAME} service handover failed because predecessor pid ${oldPid} is still alive.`,
    );
  }
  if (replacementPid == null || replacementPid === oldPid) {
    // launchd loaded the job and never started it. The usual reason on a
    // healthy Mac is the "Allow in the Background" switch, and it is worth
    // naming: every restart after this one would fail the same way.
    if (replacementPid == null && readLaunchdBackgroundItemStatus(servicePath, run) === "requires_approval") {
      return handoverFailure(servicePath, "background_item_blocked", BACKGROUND_ITEM_BLOCKED_MESSAGE);
    }
    return handoverFailure(
      servicePath,
      "replacement_pid",
      `${BRAND.NAME} service handover failed because launchd did not report a distinct replacement pid (old ${oldPid ?? "none"}, new ${replacementPid ?? "none"}).`
        + (kickstartError ? ` launchctl kickstart failed: ${kickstartError}` : ""),
    );
  }
  if (!replacementResponsive) {
    // `replacementPid != null` first: `isAlive` is injectable, and a test (or
    // a future caller) that answers `true` unconditionally must not turn "no
    // replacement at all" into a `starting` result the caller waits on.
    if (replacementPid != null && isAlive(replacementPid)) {
      // launchd owns a live replacement that has not answered yet. That is a
      // slow start, not a failed install; the supervisor keeps the child and
      // the caller keeps waiting for the endpoint. Reporting this as a failure
      // was what made every slow machine read as a broken one.
      installLaunchdWatchdogAgent({ command, homeDir, spawnSync: run });
      return {
        ok: true,
        starting: true,
        restarted: true,
        serviceName: ADE_RUNTIME_SERVICE_NAME,
        action: "install",
        path: servicePath,
        message: `${BRAND.NAME} service launchd service installed; the background service (pid ${replacementPid}) is still starting after ${timeoutMs}ms.`,
      };
    }
    return handoverFailure(
      servicePath,
      "replacement_responsive",
      `${BRAND.NAME} service handover failed because replacement pid ${replacementPid} did not initialize over ${socketPath} within ${timeoutMs}ms.`,
    );
  }
  // Best effort, and deliberately after the brain is proven healthy: the
  // watchdog is a safety net around a working brain, never a precondition for
  // one. A machine that cannot install it still gets a brain.
  const watchdog = installLaunchdWatchdogAgent({
    command,
    homeDir,
    spawnSync: run,
  });
  return {
    ok: true,
    restarted: true,
    serviceName: ADE_RUNTIME_SERVICE_NAME,
    action: "install",
    path: servicePath,
    message: watchdog.installed
      ? `${BRAND.NAME} service launchd service installed.`
      : `${BRAND.NAME} service launchd service installed. ${watchdog.message}`,
  };
}

/**
 * The ADE home the installed LaunchAgent serves. Null when no plist can be
 * read, so an unreadable or absent unit stays removable. A plist with no
 * `ADE_HOME` was installed from the machine's default home.
 */
export function readLaunchdServiceHome(homeDir = os.homedir()): string | null {
  let plist: string;
  try {
    plist = fs.readFileSync(launchAgentPath(homeDir), "utf8");
  } catch {
    return null;
  }
  const match = /<key>ADE_HOME<\/key>\s*<string>([^<]*)<\/string>/.exec(plist);
  if (!match) return resolveDefaultAdeHome(null, homeDir);
  return match[1]!
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim() || resolveDefaultAdeHome(null, homeDir);
}

export function uninstallLaunchdService(deps: LaunchdServiceUninstallDeps = {}): ServiceManagerResult {
  const run = deps.spawnSync ?? spawnSync;
  const env = deps.env ?? process.env;
  const servicePath = launchAgentPath(deps.homeDir);
  const loaded = getLoadedLaunchdState(run);
  const selfBlock = refuseSelfServiceMutation({
    action: "uninstall",
    path: servicePath,
    pids: [loaded?.pid],
    env,
    run,
    platform: "darwin",
    currentPid: deps.currentPid,
    parentPid: deps.parentPid,
  });
  if (selfBlock) return selfBlock;
  const uid = currentUid();
  run("launchctl", ["bootout", `gui/${uid}/${ADE_RUNTIME_SERVICE_NAME}`], { stdio: "ignore" });
  run("launchctl", ["bootout", `user/${uid}/${ADE_RUNTIME_SERVICE_NAME}`], { stdio: "ignore" });
  run("launchctl", ["unload", servicePath], { stdio: "ignore" });
  const uninstallHome = env.ADE_HOME?.trim() || resolveDefaultAdeHome(null, deps.homeDir ?? os.homedir());
  terminatePidGracefully(loaded?.pid ?? null, launchdTerminateDeps(deps.terminateDeps, path.join(uninstallHome, "sock", "ade.sock")));
  // Remove the watchdog with the brain it guards. Left behind, it would keep
  // waking every minute to read a heartbeat file nobody writes.
  uninstallLaunchdWatchdogAgent({ homeDir: deps.homeDir, spawnSync: run });
  try { fs.unlinkSync(servicePath); } catch {}
  return {
    ok: true,
    serviceName: ADE_RUNTIME_SERVICE_NAME,
    action: "uninstall",
    path: servicePath,
    message: `${BRAND.NAME} service launchd service removed.`,
  };
}

/** One command a launchd status read needs answered. */
type LaunchdStatusStep = { command: string; args: string[]; timeoutMs?: number };
/**
 * A status read written once as the commands it asks for, so the same steps
 * run with `spawnSync` (the CLI and every sync caller) or with `execFile`
 * (the desktop's main thread, which must not block on `launchctl`).
 */
type LaunchdStatusSteps<T> = Generator<LaunchdStatusStep, T, ServiceManagerProcessResult>;

/** A command with no timeout of its own in the async read gets this long. */
const LAUNCHD_STATUS_ASYNC_COMMAND_TIMEOUT_MS = 10_000;

function* launchdServiceStatusSteps(): LaunchdStatusSteps<ServiceManagerStatusResult> {
  const servicePath = launchAgentPath();
  if (!fs.existsSync(servicePath)) {
    return {
      ok: true,
      serviceName: ADE_RUNTIME_SERVICE_NAME,
      action: "status",
      installed: false,
      running: false,
      path: servicePath,
      message: `${BRAND.NAME} service launchd service is not installed.`,
    };
  }

  const uid = currentUid();
  let print = yield { command: "launchctl", args: ["print", `gui/${uid}/${ADE_RUNTIME_SERVICE_NAME}`] };
  if (print.status !== 0) {
    const userPrint = yield { command: "launchctl", args: ["print", `user/${uid}/${ADE_RUNTIME_SERVICE_NAME}`] };
    if (userPrint.status === 0) {
      print = userPrint;
    }
  }
  if (print.status !== 0) {
    const disabled = parseLaunchAgentDisabled(
      yield { command: "launchctl", args: launchAgentDisabledListArgs() },
      ADE_RUNTIME_SERVICE_NAME,
    );
    return {
      ok: true,
      serviceName: ADE_RUNTIME_SERVICE_NAME,
      action: "status",
      installed: true,
      running: false,
      path: servicePath,
      message: disabled
        ? `${BRAND.NAME} service launchd service is installed but on launchd's disabled list, so macOS will not load it. Repair re-enables it.`
        : serviceManagerResultText(print) || `${BRAND.NAME} service launchd service is installed but not loaded.`,
    };
  }

  const printText = launchdPrintOutputText(print);
  const running = isLaunchdPrintRunning(printText);
  if (running) {
    return {
      ok: true,
      serviceName: ADE_RUNTIME_SERVICE_NAME,
      action: "status",
      installed: true,
      running,
      path: servicePath,
      message: `${BRAND.NAME} service launchd service is running.`,
    };
  }
  const backgroundItem = yield* cachedBackgroundItemStatusSteps(servicePath);
  const pendingSpawn = parseLaunchdPendingSpawn(printText);
  return {
    ok: true,
    serviceName: ADE_RUNTIME_SERVICE_NAME,
    action: "status",
    installed: true,
    running,
    path: servicePath,
    backgroundItem,
    message: backgroundItem === "requires_approval"
      ? BACKGROUND_ITEM_BLOCKED_MESSAGE
      : pendingSpawn
        ? `${BRAND.NAME} service launchd service is loaded but launchd has never started it (pended nondemand spawn = ${pendingSpawn}); launchctl kickstart starts it.`
        : `${BRAND.NAME} service launchd service is loaded but not running.`,
  };
}

export function getLaunchdServiceStatus(): ServiceManagerStatusResult {
  const steps = launchdServiceStatusSteps();
  let next = steps.next();
  while (!next.done) {
    const { command, args, timeoutMs } = next.value;
    next = steps.next(spawnSync(command, args, { encoding: "utf8", ...(timeoutMs ? { timeout: timeoutMs } : {}) }));
  }
  return next.value;
}

/** `getLaunchdServiceStatus` without blocking the caller's thread. */
export async function getLaunchdServiceStatusAsync(): Promise<ServiceManagerStatusResult> {
  const steps = launchdServiceStatusSteps();
  let next = steps.next();
  while (!next.done) {
    const { command, args, timeoutMs } = next.value;
    next = steps.next(await runServiceCommandAsync(command, args, timeoutMs ?? LAUNCHD_STATUS_ASYNC_COMMAND_TIMEOUT_MS));
  }
  return next.value;
}
