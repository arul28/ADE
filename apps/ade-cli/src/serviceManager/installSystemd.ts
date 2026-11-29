import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ADE_RUNTIME_SERVICE_NAME,
  type AdeServiceCommand,
  isPidAlive,
  processOutputRaw,
  readPidElapsedMs,
  renderCommand,
  resolveAdeServeCommand,
  RUNTIME_SERVICE_HANDOVER_TIMEOUT_MS,
  serviceManagerResultText,
  type ServiceManagerResult,
  type ServiceManagerSpawnSync,
  type ServiceManagerStatusResult,
} from "./common";
import {
  allowsSelfServiceMutation,
  refuseSelfServiceMutation,
  selfServiceMutationRefusal,
} from "./processAncestry";
import {
  awaitServiceHandover,
  awaitYoungBrainStart,
  defaultResponsivenessProbe,
  type HandoverWaitDeps,
  type PidElapsedMsLookup,
  type ResponsivenessProbe,
  serviceHandoverSleep,
} from "./serviceHandover";
import {
  getDetachedRuntimeServiceStatus,
  hasLiveDetachedSupervisor,
  installDetachedRuntimeService,
  uninstallDetachedRuntimeService,
} from "./detachedSupervisor";
import { restartEntrypointSupervisedBrain } from "./entrypointSupervisor";
import { BRAND } from "../../../desktop/src/shared/brand";
import { resolveDefaultAdeHome } from "../../../desktop/src/shared/adeDirNames";

type SystemdServiceManagerDeps = {
  command?: AdeServiceCommand;
  spawnSync?: ServiceManagerSpawnSync;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  /** Defaults on. Repair-only callers may skip the preflight RPC probe. */
  probeResponsiveness?: boolean;
  responsivenessProbe?: ResponsivenessProbe;
  handoverTimeoutMs?: number;
  handoverPollMs?: number;
  handoverPidAlive?: (pid: number) => boolean;
  /** Age of a live service pid; tests inject it, production asks `ps`. */
  pidElapsedMs?: PidElapsedMsLookup;
  /** Whether the brain has recorded a fresh streak of startup failures; tests inject it. */
  recentCrashLoop?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
};

/** See `launchAgentPath` for why `serviceName` is a parameter. */
export function servicePath(
  homeDir = os.homedir(),
  serviceName: string = ADE_RUNTIME_SERVICE_NAME,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const configured = env.XDG_CONFIG_HOME?.trim();
  const configHome = configured && path.isAbsolute(configured) ? configured : path.join(homeDir, ".config");
  return path.join(configHome, "systemd", "user", `${serviceName}.service`);
}

function serviceUnitName(): string {
  return path.basename(servicePath());
}

function escapeSystemdQuotedValue(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, "\\\"")
    .replace(/%/g, "%%");
}

export function renderSystemdEnvironment(key: string, value: string): string {
  return `Environment="${key}=${escapeSystemdQuotedValue(value)}"`;
}

/**
 * There is no Linux counterpart to the launchd `MaterializeDatalessFiles` key,
 * because there is nothing here for it to fix. The macOS failure it answers is
 * a VFS dataless placeholder: a file whose contents the kernel evicted and
 * refuses to download back for a process whose I/O policy forbids it, reported
 * as EDEADLK. Linux has no such VFS state. Cloud clients here either sync whole
 * files to local storage or expose them through a FUSE mount, and a FUSE mount
 * that cannot serve a read answers with EIO or ENOENT from the mount itself --
 * a failure the caller sees the same way whichever process reads it, so no
 * per-unit policy could change the outcome.
 */
export function renderSystemdUnit(command: AdeServiceCommand, options: { runtimeLogDir?: string } = {}): string {
  const envLines = Object.entries(command.env ?? {})
    .map(([key, value]) => renderSystemdEnvironment(key, value))
    .join("\n");
  // launchd parity: the brain's stdout and stderr also land in files, so an
  // error report can attach them without starting `journalctl`. systemd
  // older than 240 does not know `append:`, ignores the two lines with a
  // warning and keeps sending the output to the journal. systemd does not
  // create the folder (the install does) and expands `%` in the path.
  const logPath = (name: string) => path.join(options.runtimeLogDir ?? "", name).replace(/%/g, "%%");
  const outputLines = options.runtimeLogDir
    ? `\nStandardOutput=append:${logPath("systemd.out.log")}\nStandardError=append:${logPath("systemd.err.log")}`
    : "";
  return `[Unit]
Description=${BRAND.NAME} runtime service

[Service]
Type=simple
ExecStart=${renderCommand(command)}
Restart=always
RestartSec=2${outputLines}
${envLines}

[Install]
WantedBy=default.target
`;
}

export type SystemdUnitState = {
  active: boolean;
  mainPid: number | null;
  /** The unit's cgroup (`/user.slice/…/<unit>`), present only while it has one. */
  controlGroup?: string;
};

/**
 * Parses `systemctl show`'s `KEY=value` output. Values are taken verbatim after
 * the first `=`; systemd never wraps these two properties.
 */
export function parseSystemdShowOutput(output: string): Map<string, string> {
  const properties = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    properties.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
  }
  return properties;
}

/**
 * One `systemctl show` round trip for the properties the handover and the
 * self-mutation guard need.
 * `null` means the query itself failed (no systemd user bus, unit unknown to
 * this systemd) — distinct from "known and inactive", which is `active:false`.
 */
export function getSystemdUnitState(
  run: ServiceManagerSpawnSync,
  unitName = serviceUnitName(),
): SystemdUnitState | null {
  const show = run(
    "systemctl",
    ["--user", "show", unitName, "-p", "ActiveState", "-p", "MainPID", "-p", "ControlGroup"],
    { encoding: "utf8" },
  );
  if (show.status !== 0) return null;
  const properties = parseSystemdShowOutput(processOutputRaw(show));
  const activeState = properties.get("ActiveState");
  if (activeState == null) return null;
  const rawPid = Number(properties.get("MainPID") ?? "0");
  const mainPid = Number.isFinite(rawPid) && rawPid > 0 ? Math.floor(rawPid) : null;
  // `activating` is systemd's own "still coming up" and must not be read as
  // dead: restarting a unit in that state is exactly the booting-brain kill
  // this whole change exists to stop.
  const controlGroup = properties.get("ControlGroup");
  return {
    active: activeState === "active" || activeState === "activating",
    mainPid,
    ...(controlGroup ? { controlGroup } : {}),
  };
}

/**
 * Whether `systemctl --user` has a manager to talk to. Containers and cloud
 * boxes (tini or a vendor init as PID 1, gVisor) have no systemd at all, and
 * a root shell there has no user bus: every `systemctl --user` call fails, so
 * the unit could be written but never started. Asked only after a
 * `systemctl --user show` already failed, so a working systemd pays nothing.
 */
export function isSystemdUserManagerUsable(run: ServiceManagerSpawnSync = spawnSync): boolean {
  const probe = run("systemctl", ["--user", "show-environment"], { encoding: "utf8" });
  return probe.status === 0 && !probe.error;
}

/**
 * Whether this process sits in the unit's cgroup. systemd stops a unit by its
 * cgroup, not its process tree, so a command the brain started that has since
 * left the tree (`nohup … &` from a shell that exited) still dies with the
 * brain, partway through whatever it was doing.
 */
function isInsideUnitCgroup(unitGroup: string | undefined): boolean {
  if (!unitGroup || unitGroup === "/") return false;
  let own: string;
  try {
    own = fs.readFileSync("/proc/self/cgroup", "utf8");
  } catch {
    return false;
  }
  // `<id>:<controllers>:<path>` per hierarchy; cgroup v2 is the single `0::<path>`.
  return own.split("\n").some((line) => {
    const group = line.split(":").slice(2).join(":").trim();
    return group === unitGroup || group.startsWith(`${unitGroup}/`);
  });
}

/** The refusal for a restart or stop of the unit from inside its brain, by process tree or by cgroup. */
function systemdSelfMutationRefusal(args: {
  action: "install" | "uninstall";
  path: string;
  state: SystemdUnitState | null;
  env: NodeJS.ProcessEnv;
  run: ServiceManagerSpawnSync;
}): ServiceManagerResult | null {
  const byTree = refuseSelfServiceMutation({
    action: args.action,
    path: args.path,
    pids: [args.state?.mainPid],
    env: args.env,
    run: args.run,
    platform: "linux",
  });
  if (byTree || allowsSelfServiceMutation(args.env)) return byTree;
  // A failed `systemctl show` named neither the brain nor its cgroup, so
  // nothing cleared this command. An unknown unit still answers, as inactive.
  if (args.state === null) {
    return selfServiceMutationRefusal({ action: args.action, path: args.path, unconfirmed: true });
  }
  if (!isInsideUnitCgroup(args.state.controlGroup)) return null;
  return selfServiceMutationRefusal({ action: args.action, path: args.path, brainPid: args.state.mainPid });
}

function handoverFailure(
  targetPath: string,
  failureStep: NonNullable<ServiceManagerResult["failureStep"]>,
  message: string,
): ServiceManagerResult {
  return {
    ok: false,
    serviceName: ADE_RUNTIME_SERVICE_NAME,
    action: "install",
    path: targetPath,
    failureStep,
    message,
  };
}

/**
 * Linux parity with the launchd installer. Headless brains, `install.sh`
 * installs and remote runtimes all land here, and before this they got the
 * pre-#1102 behaviour: write the unit, `enable --now`, `restart`, report
 * success the instant systemd accepted the restart — no proof the replacement
 * ever answered, and no way to tell a caller "installed, still starting".
 * A remote bootstrap then dialled a socket that was not up yet and read a
 * healthy-but-slow brain as a broken one.
 */
export async function installSystemdService(
  deps: SystemdServiceManagerDeps = {},
): Promise<ServiceManagerResult> {
  const run = deps.spawnSync ?? spawnSync;
  const env = deps.env ?? process.env;
  const homeDir = deps.homeDir ?? os.homedir();
  const targetPath = servicePath(homeDir, ADE_RUNTIME_SERVICE_NAME, env);
  const command = deps.command ?? resolveAdeServeCommand();
  const adeHome = command.env?.ADE_HOME?.trim() || env.ADE_HOME?.trim() || resolveDefaultAdeHome(null, homeDir);
  const socketPath = path.join(adeHome, "sock", "ade.sock");
  const unitName = serviceUnitName();
  const probeResponsiveness = deps.responsivenessProbe ?? defaultResponsivenessProbe;
  const isAlive = deps.handoverPidAlive ?? isPidAlive;
  const sleep = deps.sleep ?? serviceHandoverSleep;
  const timeoutMs = Math.max(0, deps.handoverTimeoutMs ?? RUNTIME_SERVICE_HANDOVER_TIMEOUT_MS);
  const pollMs = Math.max(10, deps.handoverPollMs ?? 100);
  const pidElapsedMs = deps.pidElapsedMs ?? readPidElapsedMs;

  const runtimeLogDir = path.join(adeHome, "runtime");
  const unit = renderSystemdUnit(command, { runtimeLogDir });
  const existingUnit = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, "utf8") : null;
  const unitUnchanged = existingUnit === unit;
  const forceRestart = env.ADE_FORCE_RUNTIME_SERVICE_RESTART === "1";

  let state = getSystemdUnitState(run, unitName);
  if (state === null && !isSystemdUserManagerUsable(run)) {
    // A container whose entrypoint loop runs the brain (ADE's cloud
    // template): the loop is the supervisor, so a restart goes through it.
    const underEntrypoint = await restartEntrypointSupervisedBrain({
      command,
      env,
      homeDir,
      spawnSync: run,
      responsivenessProbe: deps.responsivenessProbe,
      handoverTimeoutMs: deps.handoverTimeoutMs,
      handoverPollMs: deps.handoverPollMs,
      sleep: deps.sleep,
    });
    if (underEntrypoint) return underEntrypoint;
    // No systemd to own the brain: ADE supervises it itself, with the same
    // command and environment (role included) the unit would carry.
    return installDetachedRuntimeService({
      command,
      homeDir,
      env,
      spawnSync: run,
      responsivenessProbe: deps.responsivenessProbe,
      handoverTimeoutMs: deps.handoverTimeoutMs,
      handoverPollMs: deps.handoverPollMs,
      sleep: deps.sleep,
      pidElapsedMs: deps.pidElapsedMs,
      recentCrashLoop: deps.recentCrashLoop,
    });
  }

  // The unit is current and systemd already has a live, answering child.
  // Restarting it would only interrupt a working brain.
  if (!forceRestart && unitUnchanged && state?.active === true) {
    if (
      deps.probeResponsiveness === false
      || probeResponsiveness({ socketPath, timeoutMs: 1_500, command })
    ) {
      return {
        ok: true,
        serviceName: ADE_RUNTIME_SERVICE_NAME,
        action: "install",
        path: targetPath,
        message: `${BRAND.NAME} service systemd user service is already installed and running.`,
      };
    }
  }

  const handoverWait: HandoverWaitDeps = {
    readSupervisedPid: () => {
      const replacement = getSystemdUnitState(run, unitName);
      return replacement?.active === true ? replacement.mainPid : null;
    },
    isAlive,
    probeResponsiveness,
    socketPath,
    command,
    sleep,
    pollMs,
  };

  const young = await awaitYoungBrainStart({
    definitionUnchanged: unitUnchanged,
    supervisedPid: state?.mainPid,
    running: state?.active === true,
    adeHome,
    recentCrashLoop: deps.recentCrashLoop,
    run,
    pidElapsedMs,
    timeoutMs,
    wait: handoverWait,
  });
  if (young.kind === "responsive") {
    return {
      ok: true,
      serviceName: ADE_RUNTIME_SERVICE_NAME,
      action: "install",
      path: targetPath,
      message: `${BRAND.NAME} service systemd user service is already installed; its background service finished starting.`,
    };
  }
  if (young.kind === "starting") {
    return {
      ok: true,
      starting: true,
      serviceName: ADE_RUNTIME_SERVICE_NAME,
      action: "install",
      path: targetPath,
      message: `${BRAND.NAME} service systemd user service is installed; the background service (pid ${young.pid}) is still starting.`,
    };
  }
  if (young.kind === "died") {
    // The young child died while we waited: fall through and (re)start it.
    state = getSystemdUnitState(run, unitName);
  }

  // From here the unit's brain is restarted. systemd stops its whole cgroup,
  // so a command running inside that brain would take itself down with it.
  const selfBlock = systemdSelfMutationRefusal({
    action: "install",
    path: targetPath,
    state,
    env,
    run,
  });
  if (selfBlock) return selfBlock;

  // A supervisor an earlier start ran while systemd was unavailable would
  // keep its own brain on the socket next to the unit's.
  if (hasLiveDetachedSupervisor({ env, homeDir })) {
    const detached = await uninstallDetachedRuntimeService({ env, homeDir, spawnSync: run });
    // Refused (a brain asked to stop itself): starting the unit anyway would
    // put two brains on one socket, so stop here as uninstall does.
    if (detached?.selfMutationBlocked) return detached;
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  // systemd fails the start (status 209/STDOUT) when the log folder is missing.
  fs.mkdirSync(runtimeLogDir, { recursive: true });
  fs.writeFileSync(targetPath, unit, "utf8");
  const reload = run("systemctl", ["--user", "daemon-reload"], { encoding: "utf8" });
  if (reload.status !== 0) {
    return {
      ok: false,
      serviceName: ADE_RUNTIME_SERVICE_NAME,
      action: "install",
      path: targetPath,
      message: serviceManagerResultText(reload) || "systemctl daemon-reload failed.",
    };
  }
  const enable = run("systemctl", ["--user", "enable", "--now", unitName], { encoding: "utf8" });
  if (enable.status !== 0) {
    return {
      ok: false,
      serviceName: ADE_RUNTIME_SERVICE_NAME,
      action: "install",
      path: targetPath,
      message: serviceManagerResultText(enable) || "systemctl enable --now failed.",
    };
  }
  const lingerNote = ensureLinger(run);
  const oldPid = state?.mainPid ?? null;
  const restart = run("systemctl", ["--user", "restart", unitName], { encoding: "utf8" });
  if (restart.status !== 0) {
    return {
      ok: false,
      serviceName: ADE_RUNTIME_SERVICE_NAME,
      action: "install",
      path: targetPath,
      message: serviceManagerResultText(restart) || "systemctl restart failed.",
    };
  }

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
      targetPath,
      "predecessor_exit",
      `${BRAND.NAME} service handover failed because predecessor pid ${oldPid} is still alive.`,
    );
  }
  if (replacementPid == null || replacementPid === oldPid) {
    return handoverFailure(
      targetPath,
      "replacement_pid",
      `${BRAND.NAME} service handover failed because systemd did not report a distinct replacement pid (old ${oldPid ?? "none"}, new ${replacementPid ?? "none"}).`,
    );
  }
  if (!replacementResponsive) {
    if (isAlive(replacementPid)) {
      // systemd owns a live replacement that has not answered yet. A slow
      // start, not a failed install: the supervisor keeps the child and the
      // caller keeps waiting for the endpoint.
      return {
        ok: true,
        starting: true,
        restarted: true,
        serviceName: ADE_RUNTIME_SERVICE_NAME,
        action: "install",
        path: targetPath,
        message: `${BRAND.NAME} service systemd user service installed; the background service (pid ${replacementPid}) is still starting after ${timeoutMs}ms.${lingerNote}`,
      };
    }
    return handoverFailure(
      targetPath,
      "replacement_responsive",
      `${BRAND.NAME} service handover failed because replacement pid ${replacementPid} did not initialize over ${socketPath} within ${timeoutMs}ms.`,
    );
  }
  return {
    ok: true,
    restarted: true,
    serviceName: ADE_RUNTIME_SERVICE_NAME,
    action: "install",
    path: targetPath,
    message: `${BRAND.NAME} service systemd user service installed.${lingerNote}`,
  };
}

/**
 * A systemd user service runs only while its user has a session, so on a
 * headless server the brain stops at logout and does not come back after a
 * reboot. Lingering keeps the user's manager running without a login. Best
 * effort: most distributions let a user set their own linger without a
 * password; where polkit refuses, the install still succeeds and says how.
 */
function ensureLinger(run: ServiceManagerSpawnSync): string {
  const user = process.env.USER?.trim() || process.env.LOGNAME?.trim() || "";
  const show = run("loginctl", ["show-user", ...(user ? [user] : []), "--property=Linger"], { encoding: "utf8" });
  if (show.status === 0 && /Linger=yes/.test(serviceManagerResultText(show))) return "";
  const enable = run("loginctl", ["enable-linger", ...(user ? [user] : [])], { encoding: "utf8" });
  if (enable.status === 0) return "";
  return ` To keep ${BRAND.NAME} running after logout and reboot, run once: sudo loginctl enable-linger ${user || "$USER"}`;
}

/**
 * The ADE home the installed systemd unit serves. Null when no unit can be
 * read, so an unreadable or absent unit stays removable. A unit with no
 * `ADE_HOME` was installed from the machine's default home.
 */
export function readSystemdServiceHome(homeDir = os.homedir()): string | null {
  let unit: string;
  try {
    unit = fs.readFileSync(servicePath(homeDir), "utf8");
  } catch {
    return null;
  }
  const match = /^Environment="ADE_HOME=((?:[^"\\]|\\.)*)"$/m.exec(unit);
  if (!match) return resolveDefaultAdeHome(null, homeDir);
  const value = match[1]!.replace(/%%/g, "%").replace(/\\(.)/g, "$1").trim();
  return value || resolveDefaultAdeHome(null, homeDir);
}

export async function uninstallSystemdService(
  deps: Pick<SystemdServiceManagerDeps, "spawnSync" | "env" | "homeDir"> = {},
): Promise<ServiceManagerResult> {
  const run = deps.spawnSync ?? spawnSync;
  const env = deps.env ?? process.env;
  const homeDir = deps.homeDir ?? os.homedir();
  if (!isSystemdUserManagerUsable(run)) {
    // `stopUnsupervised` always yields a result.
    return (await uninstallDetachedRuntimeService({ env, homeDir, spawnSync: run, stopUnsupervised: true }))!;
  }
  const targetPath = servicePath(homeDir, ADE_RUNTIME_SERVICE_NAME, env);
  const unitName = serviceUnitName();
  // `disable --now` stops the unit's whole cgroup, this command included when it runs inside that brain.
  const selfBlock = systemdSelfMutationRefusal({
    action: "uninstall",
    path: targetPath,
    state: getSystemdUnitState(run, unitName),
    env,
    run,
  });
  if (selfBlock) return selfBlock;
  // A supervisor left from a time systemd was unavailable.
  const detached = await uninstallDetachedRuntimeService({ env, homeDir, spawnSync: run });
  if (detached?.selfMutationBlocked) return detached;
  run("systemctl", ["--user", "disable", "--now", unitName], { stdio: "ignore" });
  try { fs.unlinkSync(targetPath); } catch {}
  run("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
  return {
    ok: true,
    serviceName: ADE_RUNTIME_SERVICE_NAME,
    action: "uninstall",
    path: targetPath,
    message: `${BRAND.NAME} service systemd user service removed.`,
  };
}

export function getSystemdServiceStatus(): ServiceManagerStatusResult {
  const targetPath = servicePath();
  const unitName = serviceUnitName();
  const enabled = spawnSync("systemctl", ["--user", "is-enabled", unitName], { encoding: "utf8" });
  const active = spawnSync("systemctl", ["--user", "is-active", unitName], { encoding: "utf8" });
  // Without a usable systemd the unit file (if an older start wrote one) says
  // nothing about the brain; the supervisor ADE runs instead does.
  if (active.status !== 0 && !isSystemdUserManagerUsable()) {
    return getDetachedRuntimeServiceStatus();
  }
  const installed = fs.existsSync(targetPath) || enabled.status === 0;
  if (!installed) {
    return {
      ok: true,
      serviceName: ADE_RUNTIME_SERVICE_NAME,
      action: "status",
      installed: false,
      running: false,
      path: targetPath,
      message: `${BRAND.NAME} service systemd user service is not installed.`,
    };
  }

  const running = active.status === 0;
  return {
    ok: true,
    serviceName: ADE_RUNTIME_SERVICE_NAME,
    action: "status",
    installed: true,
    running,
    path: targetPath,
    message: running
      ? `${BRAND.NAME} service systemd user service is running.`
      : serviceManagerResultText(active) || `${BRAND.NAME} service systemd user service is installed but not running.`,
  };
}
