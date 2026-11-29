import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveTrustedWindowsTool } from "../../lib/trustedWindowsTools";
import { readWindowsProcessFacts, type WindowsProcessFacts } from "../../serviceManager/common";
import {
  buildWindowsListeningPortHolderQueryArgs,
  parseWindowsPortHolders,
} from "./windowsPortHolders";
import { readProcessStartTimeMs } from "../../../../desktop/src/main/services/processes/processStartTime";
import { execFileOffThread, offThreadSpawnEnabled } from "../../../../desktop/src/main/services/shared/offThreadSpawn";
import { DEFAULT_SYNC_HOST_PORT, SYNC_HOST_MAX_PORT } from "./syncProtocol";
import { adeHomeForChannel, liveChannelFromEnv } from "../projects/machineLayout";
import { commandLineIsDevTestMachine, isDevTestMachineProcess } from "./devTestMachine";
import { markExpected } from "../../../../desktop/src/shared/expectedError";
import { BRAND } from "../../../../desktop/src/shared/brand";
import { ADE_CLI_COMMAND_NAMES, ADE_CLI_NAME_SOURCE } from "../../../../desktop/src/shared/cliCommandNames";
import { PRODUCT_NAME_PATTERN } from "../../../../desktop/src/shared/brandNames";
import { ADE_ALPHA_HOME_NAME, ADE_DIR_NAME, LEGACY_ADE_ALPHA_HOME_NAME, LEGACY_ADE_DIR_NAME } from "../../../../desktop/src/shared/adeDirNames";
const LOCK_VERSION = 1;

export type SyncHostSingletonOwner = {
  id: string;
  pid: number;
  port: number | null;
  appName: string | null;
  packageChannel: string | null;
  adeHome: string | null;
  serviceName: string | null;
  socketPath: string | null;
  projectRoot: string | null;
  commandLine: string | null;
  /** Stable-enough birth identity used with pid/executable to reject PID reuse. */
  processStartedAt?: string | null;
  quitCommand: string;
  createdAt: string;
  updatedAt: string;
};

type SyncHostSingletonLockFile = {
  version: number;
  owner: SyncHostSingletonOwner;
};

export type SyncHostSingletonConflict = {
  owner: SyncHostSingletonOwner;
  reason: "lock" | "listener";
};

export type SyncHostSingletonLease = {
  owner: SyncHostSingletonOwner;
  updatePort: (port: number) => void;
  dispose: () => void;
};

export type SyncHostSingletonDeps = {
  lockPath?: string;
  pidAlive?: (pid: number) => boolean;
  processMatchesOwner?: (owner: SyncHostSingletonOwner) => boolean | null;
  scanListeners?: () => SyncHostSingletonOwner[];
  platform?: NodeJS.Platform;
  /** Injectable process runner for the native listener scan (lsof / PowerShell). */
  scanListenersReadText?: (command: string, args: string[]) => string;
  /**
   * Answer from the lock file alone and skip the native listener scan.
   *
   * The scan is the fallback for a brain that was hard-killed and left its lock
   * behind, so it only pays off in the rare case -- but it costs a process spawn
   * in EVERY case, because the lock check short-circuits only when it already
   * found a conflict. On Windows that spawn is a full-machine
   * `Get-NetTCPConnection` + `Get-CimInstance` query, which is far too expensive
   * for a caller sitting in front of first paint. See the desktop launch gate.
   */
  skipListenerScan?: boolean;
  /** Injectable birth-time probe for THIS process; `null` means "unknown". */
  readOwnProcessStartTimeMs?: () => number | null;
};

// Which leases THIS process currently holds. The lock file answers "who owns
// mobile sync on this machine"; this answers "is it me", which is the question
// every other machine-exclusive subsystem (relay tunnel, account-directory
// publisher) actually needs. Without it those subsystems gated on merely
// HAVING a listener, so a secondary brain with an ephemeral fallback listener
// happily dialed the relay and evicted the real host in a ~4s loop.
const heldLeaseIds = new Set<string>();
/**
 * Every lease this process holds, by owner id, with its lock file. A process
 * can hold two for a moment (the brain's machine-level lease beside a project
 * scope's own); the lock file names one of them.
 */
const heldLeases = new Map<string, { owner: SyncHostSingletonOwner; lockPath: string; platform?: NodeJS.Platform }>();
const authorityHandlers = new Set<(held: boolean) => void>();
const acquiredHandlers = new Set<(ownerId: string) => void>();

function notifyAuthorityChanged(held: boolean): void {
  for (const handler of [...authorityHandlers]) {
    try {
      handler(held);
    } catch {
      // A subscriber must never break lease bookkeeping.
    }
  }
}

/**
 * Subscribe to every lease this process takes, by its owner id. Called after
 * the lease is recorded, on a later microtask, so a handler may dispose
 * another lease without re-entering the acquire.
 */
export function onSyncHostSingletonLeaseAcquired(handler: (ownerId: string) => void): () => void {
  acquiredHandlers.add(handler);
  return () => {
    acquiredHandlers.delete(handler);
  };
}

/** Whether the lease with this owner id is still held by this process. */
export function isSyncHostLeaseHeld(ownerId: string): boolean {
  return heldLeaseIds.has(ownerId);
}

/** True when this process holds the machine-wide sync host lease. */
export function holdsSyncHostSingleton(): boolean {
  return heldLeaseIds.size > 0;
}

/**
 * Subscribe to authority transitions (not every acquire/release — only
 * none-held → held and held → none-held). Returns an unsubscribe function.
 */
export function onSyncHostSingletonAuthorityChanged(
  handler: (held: boolean) => void,
): () => void {
  authorityHandlers.add(handler);
  return () => {
    authorityHandlers.delete(handler);
  };
}

export class SyncHostSingletonConflictError extends Error {
  readonly conflict: SyncHostSingletonConflict;

  constructor(conflict: SyncHostSingletonConflict) {
    super(formatSyncHostSingletonConflictMessage(conflict));
    this.name = "SyncHostSingletonConflictError";
    this.conflict = conflict;
    // Another ADE brain on this computer holds mobile sync, and the message
    // names it and how to quit it: the machine's state, not a defect here.
    markExpected(this, "environment");
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function windowsPidStopCommand(pid: number): string {
  return `Stop-Process -Id ${Math.floor(pid)} -Force -ErrorAction SilentlyContinue`;
}

function withPidKillFallback(
  command: string,
  pid: number,
  platform: NodeJS.Platform = process.platform,
): string {
  if (!Number.isFinite(pid) || pid <= 0) return command;
  const normalizedPid = Math.floor(pid);
  if (platform === "win32") {
    if (command.includes(`Stop-Process -Id ${normalizedPid}`)) return command;
    // Windows releases before the native port could persist POSIX recovery
    // commands. Replace those instead of copying another unusable command.
    return windowsPidStopCommand(normalizedPid);
  }
  if (command.includes(`/bin/kill ${normalizedPid}`)) return command;
  return `${command}; /bin/kill ${normalizedPid} 2>/dev/null || true`;
}

function userId(): string {
  try {
    return String(typeof process.getuid === "function" ? process.getuid() : os.userInfo().uid);
  } catch {
    return "user";
  }
}

export function syncHostSingletonLockPath(): string {
  const override = process.env.ADE_SYNC_HOST_LOCK_PATH?.trim();
  if (override) return path.resolve(override);
  return path.join(os.tmpdir(), `ade-sync-host-${userId()}.json`);
}

function isTestProcess(): boolean {
  return Boolean(process.env.VITEST || process.env.VITEST_WORKER_ID || process.env.NODE_ENV === "test");
}

function defaultPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Own start time from the SAME clock `defaultProcessMatchesOwner` reads back.
 *
 * `readProcessStartTimeMs` is POSIX-only by design (Windows has no `ps`), but
 * the win32 reader below asks `Get-Process` for a real `StartTime` and then
 * rejects a 2s mismatch outright. Writing Node bootstrap time on Windows and
 * reading OS exec time back therefore unlinks a LIVE brain's lock as PID reuse
 * and makes one-tap recovery refuse every stop. One PowerShell spawn per lock
 * acquisition is the honest price; this is brain startup, not a hot path.
 *
 * `null` is a real answer ("the OS would not tell us"), never a cue to derive a
 * time from another clock: the caller records no birth identity at all instead.
 */
function readOwnProcessStartTimeMs(
  platform: NodeJS.Platform = process.platform,
): number | null {
  if (platform !== "win32") return readProcessStartTimeMs(process.pid, platform);
  try {
    return ownStartTimeFromOutput(execFileSync(
      resolveTrustedWindowsTool("powershell"),
      windowsOwnStartTimeArgs(),
      { encoding: "utf8", timeout: WINDOWS_OWN_START_TIME_TIMEOUT_MS, maxBuffer: 16 * 1024, windowsHide: true },
    ));
  } catch {
    return null;
  }
}

// Starting the PowerShell runtime alone routinely outlasts the 2s POSIX budget
// on a cold or Defender-contended box (see `defaultScanText`). Timing out here
// costs the machine its recovery identity for the whole life of the lock, and
// this runs once per acquisition, so buy the time.
const WINDOWS_OWN_START_TIME_TIMEOUT_MS = 10_000;
const WINDOWS_OWNER_MATCH_TIMEOUT_MS = 2_000;

function windowsOwnStartTimeArgs(): string[] {
  const script = [
    `$target = Get-Process -Id ${Math.floor(process.pid)} -ErrorAction SilentlyContinue`,
    "if ($null -eq $target) { exit 3 }",
    "[Console]::Out.Write($target.StartTime.ToUniversalTime().ToString('o'))",
  ].join("; ");
  return ["-NoProfile", "-NonInteractive", "-Command", script];
}

function ownStartTimeFromOutput(raw: string): number | null {
  const startedAtMs = Date.parse(raw.trim());
  return Number.isFinite(startedAtMs) ? startedAtMs : null;
}

function windowsOwnerMatchArgs(owner: SyncHostSingletonOwner): string[] {
  const script = [
    `$target = Get-Process -Id ${Math.floor(owner.pid)} -ErrorAction SilentlyContinue`,
    "if ($null -eq $target) { exit 3 }",
    "$executablePath = $null",
    "$startedAt = $null",
    "try { $executablePath = $target.Path } catch {}",
    "try { $startedAt = $target.StartTime.ToUniversalTime().ToString('o') } catch {}",
    "[Console]::Out.Write((@{ executablePath = $executablePath; startedAt = $startedAt } | ConvertTo-Json -Compress))",
  ].join("; ");
  return ["-NoProfile", "-NonInteractive", "-Command", script];
}

/**
 * Whether a live win32 process, read in one PowerShell call, is the lock owner
 * that was recorded: the same executable and the same birth time within the
 * owner tolerance. The verified-kill path decides on these facts, so the decision
 * and the kill see the same process.
 */
export function ownerMatchesWindowsProcess(
  owner: SyncHostSingletonOwner,
  facts: WindowsProcessFacts,
): boolean {
  return windowsOwnerMatchFromOutput(
    owner,
    JSON.stringify({ executablePath: facts.executablePath, startedAt: facts.startTime }),
  ) === true;
}

/**
 * `defaultProcessMatchesOwner` for a caller on the event loop. On win32 the
 * PowerShell identity read is asynchronous, so the probe does not stall the brain.
 */
export async function processMatchesOwnerAsync(
  owner: SyncHostSingletonOwner,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean | null> {
  if (platform !== "win32") return defaultProcessMatchesOwner(owner, platform);
  const read = await readWindowsProcessFacts(owner.pid);
  return read.state === "found" ? ownerMatchesWindowsProcess(owner, read.facts) : null;
}

function executableFromCommandLine(commandLine: string | null): string | null {
  const match = commandLine?.trim().match(/^(?:"([^"]+)"|(.+?\.exe))(?=\s|$)/i);
  const executable = match?.[1] ?? match?.[2] ?? null;
  return executable ? path.win32.basename(executable).toLowerCase() : null;
}

export function defaultProcessMatchesOwner(
  owner: SyncHostSingletonOwner,
  platform: NodeJS.Platform = process.platform,
): boolean | null {
  const expectedStartedAtMs = owner.processStartedAt
    ? Date.parse(owner.processStartedAt)
    : Number.NaN;
  if (platform !== "win32") {
    if (!Number.isFinite(expectedStartedAtMs)) return null;
    const actualStartedAtMs = readProcessStartTimeMs(owner.pid, platform);
    if (actualStartedAtMs === null || !Number.isFinite(actualStartedAtMs)) return null;
    return Math.abs(actualStartedAtMs - expectedStartedAtMs) <= 2_000;
  }
  let raw = "";
  try {
    raw = execFileSync(
      resolveTrustedWindowsTool("powershell"),
      windowsOwnerMatchArgs(owner),
      {
        encoding: "utf8",
        timeout: WINDOWS_OWNER_MATCH_TIMEOUT_MS,
        maxBuffer: 64 * 1024,
        windowsHide: true,
      },
    );
  } catch {
    // If process inspection is unavailable, remain conservative and preserve
    // the lock rather than risking two live sync hosts.
    return null;
  }
  return windowsOwnerMatchFromOutput(owner, raw);
}

/** The win32 verdict of `defaultProcessMatchesOwner` from its PowerShell output. */
function windowsOwnerMatchFromOutput(owner: SyncHostSingletonOwner, raw: string): boolean | null {
  const expectedStartedAtMs = owner.processStartedAt
    ? Date.parse(owner.processStartedAt)
    : Number.NaN;
  try {
    const parsed = JSON.parse(raw) as {
      executablePath?: unknown;
      startedAt?: unknown;
    };
    const expectedExecutable = executableFromCommandLine(owner.commandLine);
    const actualExecutable = typeof parsed.executablePath === "string" && parsed.executablePath.trim()
      ? path.win32.basename(parsed.executablePath.trim()).toLowerCase()
      : null;
    if (expectedExecutable && actualExecutable && expectedExecutable !== actualExecutable) {
      return false;
    }
    const actualStartedAtMs = typeof parsed.startedAt === "string"
      ? Date.parse(parsed.startedAt)
      : Number.NaN;
    if (!Number.isFinite(expectedStartedAtMs) || !Number.isFinite(actualStartedAtMs)) return null;
    return Math.abs(expectedStartedAtMs - actualStartedAtMs) <= 2_000;
  } catch {
    return null;
  }
}

function safeReadLock(
  lockPath: string,
  platform: NodeJS.Platform = process.platform,
): SyncHostSingletonLockFile | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const owner = record.owner;
    if (record.version !== LOCK_VERSION || !owner || typeof owner !== "object" || Array.isArray(owner)) {
      return null;
    }
    const row = owner as Record<string, unknown>;
    const pid = typeof row.pid === "number" ? row.pid : Number(row.pid);
    if (!Number.isFinite(pid) || pid <= 0) return null;
    const rawQuitCommand = typeof row.quitCommand === "string" && row.quitCommand.trim()
      ? row.quitCommand
      : buildQuitCommand({ pid, commandLine: null, appName: null, packageChannel: null, adeHome: null });
    return {
      version: LOCK_VERSION,
      owner: {
        id: typeof row.id === "string" && row.id.trim() ? row.id : "unknown",
        pid,
        port: typeof row.port === "number" && Number.isFinite(row.port) ? row.port : null,
        appName: typeof row.appName === "string" && row.appName.trim() ? row.appName : null,
        packageChannel: typeof row.packageChannel === "string" && row.packageChannel.trim() ? row.packageChannel : null,
        adeHome: typeof row.adeHome === "string" && row.adeHome.trim() ? row.adeHome : null,
        serviceName: typeof row.serviceName === "string" && row.serviceName.trim() ? row.serviceName : null,
        socketPath: typeof row.socketPath === "string" && row.socketPath.trim() ? row.socketPath : null,
        projectRoot: typeof row.projectRoot === "string" && row.projectRoot.trim() ? row.projectRoot : null,
        commandLine: typeof row.commandLine === "string" && row.commandLine.trim() ? row.commandLine : null,
        processStartedAt:
          typeof row.processStartedAt === "string" && Number.isFinite(Date.parse(row.processStartedAt))
            ? row.processStartedAt
            : null,
        quitCommand: withPidKillFallback(rawQuitCommand, pid, platform),
        createdAt: typeof row.createdAt === "string" && row.createdAt.trim() ? row.createdAt : new Date().toISOString(),
        updatedAt: typeof row.updatedAt === "string" && row.updatedAt.trim() ? row.updatedAt : new Date().toISOString(),
      },
    };
  } catch {
    return null;
  }
}

function writeLock(lockPath: string, owner: SyncHostSingletonOwner, flag: "wx" | "w"): void {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const contents = `${JSON.stringify({ version: LOCK_VERSION, owner }, null, 2)}\n`;
  if (flag === "wx") {
    fs.writeFileSync(lockPath, contents, { encoding: "utf8", flag, mode: 0o600 });
    return;
  }
  // Replacing a live lock: a truncating write leaves it empty for a moment,
  // and another brain that reads it then sees no owner and takes sync. Write
  // a sibling and rename it over the lock instead.
  const temp = `${lockPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temp, contents, { encoding: "utf8", flag: "w", mode: 0o600 });
    fs.renameSync(temp, lockPath);
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // Best effort: no reader trusts the temp file's name.
    }
    // Windows refuses a rename over a file another process has open: the
    // plain write is the fallback there.
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY") throw error;
    fs.writeFileSync(lockPath, contents, { encoding: "utf8", flag: "w", mode: 0o600 });
  }
}

function unlinkLock(lockPath: string): void {
  try {
    fs.rmSync(lockPath, { force: true });
  } catch {
    // best effort
  }
}

function normalizePort(port: number | null | undefined): number | null {
  if (!Number.isFinite(port)) return null;
  const parsed = Math.floor(Number(port));
  return parsed >= 1 && parsed <= 65_535 ? parsed : null;
}

function normalizedChannel(value: string | null | undefined): string | null {
  const normalized = value?.trim().toLowerCase() ?? "";
  return normalized || null;
}

/**
 * Channels recognized from a process command line. `beta` is the removed
 * local Beta package channel: an old install may still run, so it is
 * recognized for identification only, never mistaken for Stable, and its quit
 * command stops its own service, not Stable's.
 */
const COMMAND_LINE_CHANNELS = [
  { channel: "beta", pattern: /ADE Beta\.app|ade-beta|\bADE Beta\b/i, appName: BRAND.BETA_NAME, adeHome: () => path.join(os.homedir(), ".ade-beta") },
  { channel: "alpha", pattern: /ADE Alpha\.app|ade-alpha|\bADE Alpha\b/i, appName: `${BRAND.NAME} Alpha`, adeHome: () => adeHomeForChannel("alpha") },
] as const;

function commandLineChannel(commandLine: string | null | undefined): (typeof COMMAND_LINE_CHANNELS)[number] | null {
  if (!commandLine) return null;
  return COMMAND_LINE_CHANNELS.find((entry) => entry.pattern.test(commandLine)) ?? null;
}

function defaultAppName(channel: string | null): string {
  const known = COMMAND_LINE_CHANNELS.find((entry) => entry.channel === channel);
  if (known) return known.appName;
  return BRAND.NAME;
}

function commandLineText(): string {
  const args = process.argv.filter((value) => value && value.trim());
  return [process.execPath, ...args.slice(1)].join(" ");
}

export function buildQuitCommand(args: {
  pid: number;
  commandLine: string | null;
  appName: string | null;
  packageChannel: string | null;
  adeHome: string | null;
  serviceName?: string | null;
  platform?: NodeJS.Platform;
}): string {
  if ((args.platform ?? process.platform) === "win32") {
    return Number.isFinite(args.pid) && args.pid > 0
      ? windowsPidStopCommand(args.pid)
      : "";
  }
  const commandLine = args.commandLine ?? "";
  const channel = normalizedChannel(args.packageChannel) ?? commandLineChannel(commandLine)?.channel ?? null;
  // The sync-host brain runs as a launchd LaunchAgent (com.ade.runtime[.channel])
  // in the persistent/headless runtime-service mode, with KeepAlive — so a plain
  // `kill` just respawns it. Stop it the right way: `launchctl bootout` the
  // service. This works no matter where the app actually lives (/Applications, a
  // dev worktree, anywhere) — unlike the old hardcoded `/Applications/<App>.app`
  // CLI path, which broke for non-standard installs. Fall back to killing the pid
  // for a child-process (non-launchd) brain.
  const label = args.serviceName && args.serviceName.trim()
    ? args.serviceName.trim()
    : `com.ade.runtime${channel ? `.${channel}` : ""}`;
  const parts = [`launchctl bootout gui/$(id -u)/${label} 2>/dev/null || true`];
  if (Number.isFinite(args.pid) && args.pid > 0) {
    parts.push(`/bin/kill ${args.pid} 2>/dev/null || true`);
  }
  return parts.join("; ");
}

function currentOwner(
  args: {
    port?: number | null;
    projectRoot?: string | null;
  },
  readOwnStartTimeMs: () => number | null = readOwnProcessStartTimeMs,
): SyncHostSingletonOwner {
  const now = new Date().toISOString();
  const channel = liveChannelFromEnv(process.env.ADE_PACKAGE_CHANNEL);
  const appName = process.env.ADE_DESKTOP_APP_NAME?.trim() || defaultAppName(channel);
  const commandLine = commandLineText();
  const serviceName = process.env.ADE_RUNTIME_SERVICE_NAME?.trim() || null;
  // Same clock the reader uses, on every platform, or none at all. There is no
  // safe second clock here: `Date.now() - uptime()` is Node bootstrap time
  // while the reader asks the OS for exec time, and the gap is real (dyld and
  // code-signing on macOS, Defender's on-access scan on Windows) — a live owner
  // written from it fails its own matcher and gets its lock unlinked as PID
  // reuse. A failed probe therefore records NO birth identity: `sameOwner`,
  // `hasStableProcessIdentity`, and `defaultProcessMatchesOwner` all treat that
  // as "unknown", which costs this machine one-tap recovery but never a lock.
  const processStartedAtMs = readOwnStartTimeMs();
  const processStartedAt = processStartedAtMs !== null && Number.isFinite(processStartedAtMs)
    ? new Date(processStartedAtMs).toISOString()
    : null;
  return {
    id: randomUUID(),
    pid: process.pid,
    port: normalizePort(args.port),
    appName,
    packageChannel: channel,
    adeHome: process.env.ADE_HOME?.trim() || null,
    serviceName,
    socketPath: process.env.ADE_RUNTIME_SOCKET_PATH?.trim() || process.env.ADE_RPC_SOCKET_PATH?.trim() || null,
    projectRoot: args.projectRoot ? path.resolve(args.projectRoot) : null,
    commandLine,
    processStartedAt,
    quitCommand: buildQuitCommand({
      pid: process.pid,
      commandLine,
      appName,
      packageChannel: channel,
      adeHome: process.env.ADE_HOME?.trim() || null,
      serviceName,
    }),
    createdAt: now,
    updatedAt: now,
  };
}

function parseLsofListeners(output: string): Array<{ pid: number; port: number; processName: string }> {
  const listeners: Array<{ pid: number; port: number; processName: string }> = [];
  for (const line of output.split(/\r?\n/)) {
    // lsof's COMMAND column can hold a space: the brain runs as `DAEX Brain`
    // (`brainExecutable.ts`), so the name is everything before the PID.
    const match = line.match(/^(.+?)\s+(\d+)\s+.*\bTCP\s+\S+:(\d+)\s+\(LISTEN\)/);
    if (!match) continue;
    const pid = Number(match[2]);
    const port = Number(match[3]);
    if (
      Number.isFinite(pid) &&
      Number.isFinite(port) &&
      port >= DEFAULT_SYNC_HOST_PORT &&
      port <= SYNC_HOST_MAX_PORT
    ) {
      listeners.push({ pid, port, processName: match[1] });
    }
  }
  return listeners;
}

/** The `ps` arguments for the command lines of `pids`, or null when there are none. */
function psCommandLineArgs(pids: number[]): string[] | null {
  const unique = Array.from(new Set(pids.filter((pid) => pid > 0)));
  return unique.length === 0 ? null : ["-p", unique.join(","), "-o", "pid=,command="];
}

function parsePsCommandLines(output: string): Map<number, string> {
  const commands = new Map<number, string>();
  for (const line of output.split(/\r?\n/)) {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    if (!match) continue;
    commands.set(Number(match[1]), match[2]);
  }
  return commands;
}

function psCommandLines(pids: number[]): Map<number, string> {
  const args = psCommandLineArgs(pids);
  if (!args) return new Map();
  try {
    return parsePsCommandLines(execFileSync("ps", args, {
      encoding: "utf8",
      timeout: 2_000,
      windowsHide: true,
    }));
  } catch {
    return new Map();
  }
}

const MAC_APP_BINARY_PATH = new RegExp(String.raw`ADE(?: Beta| Alpha)?\.app\/Contents\/MacOS\/${PRODUCT_NAME_PATTERN}`, "i");

function looksLikeAdeSyncHostProcess(commandLine: string): boolean {
  // A dev test machine is another machine with its own lease; never a conflict.
  if (commandLineIsDevTestMachine(commandLine)) return false;
  // The app's executable and its brain copy (`ADE`, `DAEX Brain`, older `ADE Brain`).
  return MAC_APP_BINARY_PATH.test(commandLine)
    || /ade-cli\/cli\.cjs\s+serve\b/i.test(commandLine)
    || CLI_SERVE_COMMAND.test(commandLine);
}

/** The CLI serving, by either name (`daex`, alias `ade`), any channel. */
const CLI_SERVE_COMMAND = new RegExp(String.raw`\b${ADE_CLI_NAME_SOURCE}(?:-beta|-alpha)?\b.*\bserve\b`, "i");

/**
 * Every name the app's processes run under, any channel: the app (`ADE`), the
 * brain copy (`DAEX Brain`, `DAEX Alpha Brain`; `ADE Brain` before the rename,
 * `brainExecutable.ts` mode `brain-copy`), the helper (`ADE Helper`, mode
 * `helper`) and the CLI. Without them the lockless scan cannot see the service
 * that holds the sync port.
 */
const ADE_PROCESS_NAMES = ["ADE", "DAEX"].flatMap((product) => ["", " Beta", " Alpha"].flatMap((channel) => (
  ["", " Brain", " Helper"].map((role) => `${product}${channel}${role}`.toLowerCase())
))).concat(ADE_CLI_COMMAND_NAMES.flatMap((cli) => ["", "-beta", "-alpha"].map((channel) => `${cli}${channel}`.toLowerCase())));
/** lsof prints at most this many characters of a process name, with a space as `\x20`. */
const LSOF_COMMAND_WIDTH = 9;

function looksLikeAdeProcessName(processName: string): boolean {
  const name = processName.replace(/\\x20/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  if (!name) return false;
  if (ADE_PROCESS_NAMES.includes(name)) return true;
  // A cut-off name: `DAEX Brai` (or `DAEX\x20Br`) is `DAEX Brain`.
  return processName.length === LSOF_COMMAND_WIDTH && ADE_PROCESS_NAMES.some((known) => known.startsWith(name));
}

function legacyOwner(
  pid: number,
  port: number,
  commandLine: string | null,
  // The scan that produced this row already knows which platform it scanned.
  // Defaulting to `process.platform` here would hand a macOS `launchctl bootout`
  // recovery command to a caller that scanned Windows listeners (and vice versa)
  // whenever the scanned platform is injected rather than the host's.
  platform: NodeJS.Platform = process.platform,
): SyncHostSingletonOwner {
  const known = commandLineChannel(commandLine);
  const channel = known?.channel ?? null;
  const appName = known?.appName ?? BRAND.NAME;
  const adeHome = known ? known.adeHome() : adeHomeForChannel(null);
  const now = new Date().toISOString();
  return {
    id: `legacy-${pid}-${port}`,
    pid,
    port,
    appName,
    packageChannel: channel,
    adeHome,
    serviceName: channel ? `com.ade.runtime.${channel}` : "com.ade.runtime",
    socketPath: null,
    projectRoot: null,
    commandLine,
    processStartedAt: null,
    quitCommand: buildQuitCommand({ pid, commandLine, appName, packageChannel: channel, adeHome, platform }),
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Windows spelling of `looksLikeAdeSyncHostProcess`.
 *
 * The POSIX matchers above require forward slashes and whitespace-delimited
 * tokens; a Windows command line has neither, because every spawned argument is
 * quoted (`... "…\ade-cli\cli.cjs" "serve"`). Applying them to a real Windows
 * command line matches nothing at all.
 */
export function looksLikeAdeWindowsSyncHostProcess(commandLine: string): boolean {
  if (commandLineIsDevTestMachine(commandLine)) return false;
  const normalized = commandLine.replace(/"/g, " ").replace(/\//g, "\\");
  // A bare `serve` verb somewhere in the arguments...
  if (!/(?:^|[\s\\])serve(?:\s|$)/i.test(normalized)) return false;
  // ...launched by something that is recognisably an ADE entry point.
  return /[\\\s](?:cli\.cjs|(?:daex|ade)(?:-beta|-alpha)?\.exe|ADE Beta\.exe|ADE Alpha\.exe)(?=\s)/i
    .test(normalized);
}

type SyncHostListenerScanDeps = {
  platform?: NodeJS.Platform;
  /** Injectable process runner so both branches are testable off their host. */
  readText?: (command: string, args: string[]) => string;
};

const WINDOWS_LISTENER_SCAN_TIMEOUT_MS = 15_000;

function defaultScanText(command: string, args: string[]): string {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      // PowerShell needs to start a runtime and load Get-NetTCPConnection plus
      // CIM before it answers; the 2s POSIX budget kills it every time.
      timeout: command.toLowerCase().endsWith("powershell.exe") ? WINDOWS_LISTENER_SCAN_TIMEOUT_MS : 2_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (error) {
    return typeof (error as { stdout?: unknown }).stdout === "string"
      ? (error as { stdout: string }).stdout
      : "";
  }
}

/**
 * Windows listener scan: `Get-NetTCPConnection -State Listen` over the sync-host
 * port band, joined to `Win32_Process` for the command line, reusing the exact
 * query `sharedSyncListener` already builds for a single port.
 *
 * Before this existed, `detectSyncHostSingletonConflict` had NO listener-scan
 * fallback on Windows -- the darwin guard returned an empty array that read as
 * "no other sync host is running" -- so only the lock file protected the
 * singleton, and a hard-killed brain is exactly the case that leaves that lock
 * behind unreleased.
 */
function scanWindowsSyncHostListeners(
  readText: (command: string, args: string[]) => string,
): SyncHostSingletonOwner[] {
  const scan = windowsListenerScanCommand();
  return scan ? windowsSyncHostOwnersFromScan(readText(scan.command, scan.args)) : [];
}

/** The PowerShell command line of the listener scan; null when PowerShell cannot be resolved. */
function windowsListenerScanCommand(): { command: string; args: string[] } | null {
  try {
    return {
      command: resolveTrustedWindowsTool("powershell"),
      args: buildWindowsListeningPortHolderQueryArgs(DEFAULT_SYNC_HOST_PORT, SYNC_HOST_MAX_PORT),
    };
  } catch {
    return null;
  }
}

function windowsSyncHostOwnersFromScan(output: string): SyncHostSingletonOwner[] {
  const holders = parseWindowsPortHolders(output);
  const owners: SyncHostSingletonOwner[] = [];
  for (const holder of holders) {
    if (holder.pid === process.pid) continue;
    // A holder owned by another user has no readable command line without
    // elevation, and an unidentifiable listener must never be reported as an
    // ADE sync host: the caller would tell the user to quit a stranger.
    if (!holder.command || !looksLikeAdeWindowsSyncHostProcess(holder.command)) continue;
    owners.push(legacyOwner(holder.pid, holder.port ?? DEFAULT_SYNC_HOST_PORT, holder.command, "win32"));
  }
  return owners;
}

function scanNativeSyncHostListeners(
  deps: SyncHostListenerScanDeps = {},
): SyncHostSingletonOwner[] {
  const platform = deps.platform ?? process.platform;
  if (platform !== "darwin" && platform !== "win32") return [];
  if (isTestProcess() && process.env.ADE_SYNC_HOST_LEGACY_SCAN !== "1") return [];
  const readText = deps.readText ?? defaultScanText;
  if (platform === "win32") return scanWindowsSyncHostListeners(readText);
  const listeners = darwinListenersFromLsof(readText("lsof", DARWIN_LISTENER_LSOF_ARGS));
  return darwinSyncHostOwners(listeners, psCommandLines(listeners.map((listener) => listener.pid)));
}

const DARWIN_LISTENER_LSOF_ARGS = [
  "-nP",
  `-iTCP:${DEFAULT_SYNC_HOST_PORT}-${SYNC_HOST_MAX_PORT}`,
  "-sTCP:LISTEN",
];

function darwinListenersFromLsof(output: string): Array<{ pid: number; port: number; processName: string }> {
  return parseLsofListeners(output).filter((listener) => listener.pid !== process.pid);
}

function darwinSyncHostOwners(
  listeners: Array<{ pid: number; port: number; processName: string }>,
  commands: Map<number, string>,
): SyncHostSingletonOwner[] {
  return listeners
    .map((listener) => legacyOwner(
      listener.pid,
      listener.port,
      commands.get(listener.pid) ?? null,
      "darwin",
    ))
    .filter((owner, index) => {
      if (owner.commandLine != null) return looksLikeAdeSyncHostProcess(owner.commandLine);
      return looksLikeAdeProcessName(listeners[index]?.processName ?? "");
    });
}

/**
 * `scanNativeSyncHostListeners` on macOS with `lsof` and `ps` run through
 * `runProbe`, so neither holds the caller's thread. A failed or timed-out
 * probe reads its partial output, as `defaultScanText` does.
 */
async function scanDarwinSyncHostListenersAsync(runProbe: SyncHostProbeRunner): Promise<SyncHostSingletonOwner[]> {
  const lsof = await runProbe("lsof", DARWIN_LISTENER_LSOF_ARGS, 2_000, 4 * 1024 * 1024).catch(() => ({ stdout: "", failed: true }));
  const listeners = darwinListenersFromLsof(lsof.stdout);
  const psArgs = psCommandLineArgs(listeners.map((listener) => listener.pid));
  const ps = psArgs
    ? await runProbe("ps", psArgs, 2_000, 4 * 1024 * 1024).catch(() => ({ stdout: "", failed: true }))
    : null;
  return darwinSyncHostOwners(listeners, ps ? parsePsCommandLines(ps.stdout) : new Map());
}

function activeLockConflict(
  lockPath: string,
  pidAlive: (pid: number) => boolean,
  processMatchesOwner: (owner: SyncHostSingletonOwner) => boolean | null,
  platform: NodeJS.Platform = process.platform,
): SyncHostSingletonConflict | null {
  const lock = safeReadLock(lockPath, platform);
  if (!lock) return null;
  if (lock.owner.pid === process.pid) return null;
  if (!pidAlive(lock.owner.pid)) {
    unlinkLock(lockPath);
    return null;
  }
  if (processMatchesOwner(lock.owner) === false) {
    // Windows can reuse a dead brain's PID after a reboot or crash. A live PID
    // is not proof that it is still the process recorded in this lock.
    unlinkLock(lockPath);
    return null;
  }
  return { reason: "lock", owner: lock.owner };
}

export function detectSyncHostSingletonConflict(
  deps: SyncHostSingletonDeps = {},
): SyncHostSingletonConflict | null {
  const hasExplicitDeps = Boolean(
    deps.lockPath
    || deps.pidAlive
    || deps.processMatchesOwner
    || deps.scanListeners
    || deps.scanListenersReadText
    || deps.platform,
  );
  if (
    isTestProcess() &&
    process.env.ADE_SYNC_HOST_SINGLETON_TEST_MODE !== "1" &&
    !hasExplicitDeps
  ) {
    return null;
  }
  const lockPath = deps.lockPath ?? syncHostSingletonLockPath();
  const pidAlive = deps.pidAlive ?? defaultPidAlive;
  const processMatchesOwner = deps.processMatchesOwner
    ?? ((owner) => defaultProcessMatchesOwner(owner, deps.platform));
  const lockConflict = activeLockConflict(
    lockPath,
    pidAlive,
    processMatchesOwner,
    deps.platform,
  );
  if (lockConflict) return lockConflict;
  // A dev test machine's lease is the lock file in its own home; the sync
  // listeners on this computer belong to other machines.
  if (deps.skipListenerScan || isDevTestMachineProcess()) return null;
  const listener = (deps.scanListeners
    ?? (() => scanNativeSyncHostListeners({
      platform: deps.platform,
      readText: deps.scanListenersReadText,
    })))()
    .find((owner) => owner.pid !== process.pid && pidAlive(owner.pid));
  return listener ? { reason: "listener", owner: listener } : null;
}

/** Runs one short Windows probe and reports whether it finished cleanly. */
export type SyncHostProbeRunner = (
  command: string,
  args: string[],
  timeoutMs: number,
  maxBuffer: number,
) => Promise<{ stdout: string; failed: boolean }>;

/**
 * `detectSyncHostSingletonConflict` for a caller that must not block its event
 * loop: the brain (diagnosis, one-tap recovery, the readiness status) and the
 * packaged desktop launch gate, which runs before first paint.
 *
 * On Windows each probe is a PowerShell start: the live lock owner's identity,
 * which rejects a reused PID (killed at 2 s), and unless `skipListenerScan` the
 * machine-wide listener scan (up to 15 s; 8.4 s seen in the field). Run with
 * `execFileSync` they held the brain for the whole wait. Here they run through
 * `runProbe`, in parallel, and their answers feed the same synchronous lock
 * logic, so the verdict does not change. An owner that `ignoreOwner` accepts
 * (lock-only mode) gets no wait: the verdict is no conflict at once, and its
 * identity is checked in the background, which unlinks a stale lock as the
 * synchronous check did. Everywhere else, and when the caller injects its own
 * probes, this is `detectSyncHostSingletonConflict`.
 */
export async function detectSyncHostSingletonConflictAsync(
  deps: SyncHostSingletonDeps = {},
  options: {
    runProbe?: SyncHostProbeRunner;
    ignoreOwner?: (owner: SyncHostSingletonOwner) => boolean;
  } = {},
): Promise<SyncHostSingletonConflict | null> {
  const platform = deps.platform ?? process.platform;
  const injected = Boolean(deps.processMatchesOwner || deps.scanListeners || deps.scanListenersReadText);
  // Same test-mode gate as `detectSyncHostSingletonConflict`: a test that opts in runs this path.
  const testRun = isTestProcess() && process.env.ADE_SYNC_HOST_SINGLETON_TEST_MODE !== "1";
  if (platform === "darwin" && !injected && !testRun && !deps.skipListenerScan && !isDevTestMachineProcess()) {
    // macOS: the lock decides first, as in the synchronous detector; the
    // listener scan's `lsof` and `ps` then run without holding the thread (the
    // packaged launch waited ~19 ms on them before its window).
    const lockConflict = detectSyncHostSingletonConflict({ ...deps, skipListenerScan: true });
    if (lockConflict) return lockConflict;
    const listeners = await scanDarwinSyncHostListenersAsync(options.runProbe ?? execFileText);
    return detectSyncHostSingletonConflict({ ...deps, scanListeners: () => listeners });
  }
  if (platform !== "win32" || injected || testRun) {
    return detectSyncHostSingletonConflict(deps);
  }
  const lockPath = deps.lockPath ?? syncHostSingletonLockPath();
  const pidAlive = deps.pidAlive ?? defaultPidAlive;
  const lockOwner = safeReadLock(lockPath, platform)?.owner ?? null;
  const checkOwner = lockOwner && lockOwner.pid !== process.pid && pidAlive(lockOwner.pid) ? lockOwner : null;
  // The same conditions `scanNativeSyncHostListeners` and the detector apply
  // before they would spawn anything.
  const scanWanted = !deps.skipListenerScan
    && !isDevTestMachineProcess()
    && !(isTestProcess() && process.env.ADE_SYNC_HOST_LEGACY_SCAN !== "1");
  if (!checkOwner && !scanWanted) return detectSyncHostSingletonConflict(deps);
  const runProbe = options.runProbe ?? execFileText;
  if (checkOwner && deps.skipListenerScan && options.ignoreOwner?.(checkOwner)) {
    // Detached on purpose: the launch answers now, and recheckIgnoredOwner never rejects.
    void recheckIgnoredOwner(lockPath, checkOwner, platform, runProbe);
    return null;
  }
  // Both start now; the scan is awaited only when the lock does not already
  // settle it, as the synchronous detector returns at a lock conflict.
  const scan = scanWanted ? scanWindowsSyncHostListenersAsync(runProbe) : null;
  const ownerVerdict = checkOwner ? await probeWindowsOwnerIdentity(checkOwner, runProbe) : null;
  const lockStands = checkOwner !== null && ownerVerdict !== false;
  const listeners = scan && !lockStands ? await scan : null;
  return detectSyncHostSingletonConflict({
    ...deps,
    // The lock may have changed hands while the probe ran; any other owner gets
    // the synchronous check, as before.
    processMatchesOwner: (owner) => checkOwner && owner.id === checkOwner.id && owner.pid === checkOwner.pid
      ? ownerVerdict
      : defaultProcessMatchesOwner(owner, platform),
    ...(listeners ? { scanListeners: () => listeners } : {}),
  });
}

/**
 * `scanWindowsSyncHostListeners` with its PowerShell run through `runProbe`.
 * A failed or timed-out scan reads its partial output, as `defaultScanText` does.
 */
async function scanWindowsSyncHostListenersAsync(
  runProbe: SyncHostProbeRunner,
): Promise<SyncHostSingletonOwner[]> {
  const scan = windowsListenerScanCommand();
  if (!scan) return [];
  const output = await runProbe(scan.command, scan.args, WINDOWS_LISTENER_SCAN_TIMEOUT_MS, 4 * 1024 * 1024)
    .then((result) => result.stdout)
    .catch(() => "");
  return windowsSyncHostOwnersFromScan(output);
}

/** The owner's identity from one PowerShell probe; `null` when unknown. Never throws. */
async function probeWindowsOwnerIdentity(
  owner: SyncHostSingletonOwner,
  runProbe: SyncHostProbeRunner,
): Promise<boolean | null> {
  try {
    const probe = await runProbe(
      resolveTrustedWindowsTool("powershell"),
      windowsOwnerMatchArgs(owner),
      WINDOWS_OWNER_MATCH_TIMEOUT_MS,
      64 * 1024,
    );
    return probe.failed ? null : windowsOwnerMatchFromOutput(owner, probe.stdout);
  } catch {
    // Same as `defaultProcessMatchesOwner`: no inspection is "unknown", which keeps the lock.
    return null;
  }
}

/**
 * The background check for an owner the caller ignores. Only a definite identity
 * mismatch (a reused PID) unlinks the lock, and only while the lock still names
 * that owner, so a newer owner's lock is never removed. Never rejects.
 */
async function recheckIgnoredOwner(
  lockPath: string,
  owner: SyncHostSingletonOwner,
  platform: NodeJS.Platform,
  runProbe: SyncHostProbeRunner,
): Promise<void> {
  const ownerVerdict = await probeWindowsOwnerIdentity(owner, runProbe);
  if (ownerVerdict !== false) return;
  const current = safeReadLock(lockPath, platform)?.owner;
  if (current?.id === owner.id && current.pid === owner.pid) unlinkLock(lockPath);
}

export function assertNoSyncHostSingletonConflict(deps: SyncHostSingletonDeps = {}): void {
  const conflict = detectSyncHostSingletonConflict(deps);
  if (conflict) throw new SyncHostSingletonConflictError(conflict);
}


// The mobile sync singleton is machine-wide across channels, so a stable
// brain hosting sync must never be reaped by a beta install (and vice
// versa). Same-channel owners are stale siblings of the brain being
// (re)started and are safe to replace.
/**
 * Windows and macOS resolve paths case-insensitively; Linux does not. A plain
 * `path.resolve(a) === path.resolve(b)` therefore calls two spellings of one
 * ADE_HOME different machines — and this comparison decides whether the phone
 * may stop a runtime, so a false "different channel" hides the Fix button.
 * Never lowercase unconditionally: that would make two real Linux homes equal.
 */
function adeHomeComparisonKey(value: string, platform: NodeJS.Platform = process.platform): string {
  const resolved = path.resolve(value);
  // DAEX-WINDOW: `~/.daex` and `~/.ade` (its link, or the home before it
  // moved) are one home, so an owner recorded under either name is this
  // channel's. Alpha stays apart. Drop the fold when the window ends.
  const base = path.basename(resolved);
  const folded = base === ADE_DIR_NAME
    ? path.join(path.dirname(resolved), LEGACY_ADE_DIR_NAME)
    : base === ADE_ALPHA_HOME_NAME
      ? path.join(path.dirname(resolved), LEGACY_ADE_ALPHA_HOME_NAME)
      : resolved;
  return platform === "win32" || platform === "darwin" ? folded.toLowerCase() : folded;
}

export function isSameChannelSyncHostOwner(
  owner: SyncHostSingletonOwner,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  // As currentOwner() records it: a leftover "beta" is Stable.
  const currentChannel = liveChannelFromEnv(env.ADE_PACKAGE_CHANNEL);
  const currentAdeHome = env.ADE_HOME?.trim() || adeHomeForChannel(currentChannel);
  if (owner.adeHome) {
    return adeHomeComparisonKey(owner.adeHome) === adeHomeComparisonKey(currentAdeHome);
  }
  const currentServiceName = env.ADE_RUNTIME_SERVICE_NAME?.trim()
    || (currentChannel ? `com.ade.runtime.${currentChannel}` : "com.ade.runtime");
  if (owner.serviceName) {
    return owner.serviceName === currentServiceName;
  }
  return normalizedChannel(owner.packageChannel) === currentChannel;
}

export function acquireSyncHostSingleton(
  args: { port?: number | null; projectRoot?: string | null },
  deps: SyncHostSingletonDeps = {},
): SyncHostSingletonLease {
  assertNoSyncHostSingletonConflict(deps);
  const lockPath = deps.lockPath ?? syncHostSingletonLockPath();
  const owner = currentOwner(
    args,
    deps.readOwnProcessStartTimeMs ?? (() => readOwnProcessStartTimeMs(deps.platform)),
  );
  const processMatchesOwner = deps.processMatchesOwner
    ?? ((candidate) => defaultProcessMatchesOwner(candidate, deps.platform));
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeLock(lockPath, owner, "wx");
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null | undefined)?.code !== "EEXIST") throw error;
      const conflict = activeLockConflict(
        lockPath,
        deps.pidAlive ?? defaultPidAlive,
        processMatchesOwner,
        deps.platform,
      );
      if (conflict) throw new SyncHostSingletonConflictError(conflict);
      unlinkLock(lockPath);
      if (attempt === 1) writeLock(lockPath, owner, "wx");
    }
  }
  const hadAuthority = holdsSyncHostSingleton();
  heldLeaseIds.add(owner.id);
  heldLeases.set(owner.id, { owner, lockPath, platform: deps.platform });
  if (!hadAuthority) notifyAuthorityChanged(true);
  if (acquiredHandlers.size > 0) {
    queueMicrotask(() => {
      for (const handler of [...acquiredHandlers]) {
        try {
          handler(owner.id);
        } catch {
          // A subscriber must never break lease bookkeeping.
        }
      }
    });
  }
  return {
    owner,
    updatePort(port: number) {
      const next = {
        ...owner,
        port: normalizePort(port),
        updatedAt: new Date().toISOString(),
      };
      Object.assign(owner, next);
      const lock = safeReadLock(lockPath, deps.platform);
      if (lock?.owner.id === owner.id && lock.owner.pid === process.pid) {
        writeLock(lockPath, owner, "w");
      }
    },
    dispose() {
      heldLeases.delete(owner.id);
      try {
        const lock = safeReadLock(lockPath, deps.platform);
        if (lock?.owner.id === owner.id && lock.owner.pid === process.pid) {
          // Another lease of this process still holds sync: the file names it
          // instead of disappearing, so other brains still see an owner.
          const remaining = [...heldLeases.values()].find((held) => held.lockPath === lockPath);
          if (remaining) writeLock(lockPath, remaining.owner, "w");
          else unlinkLock(lockPath);
        }
      } finally {
        // The lease is gone whatever happened to the file.
        if (heldLeaseIds.delete(owner.id) && !holdsSyncHostSingleton()) {
          notifyAuthorityChanged(false);
        }
      }
    },
  };
}

function execFileText(
  command: string,
  args: string[],
  timeout: number,
  maxBuffer: number,
): Promise<{ stdout: string; failed: boolean }> {
  // The child processes no longer block on their answers, but starting them
  // still did: on Windows CreateProcess runs on the calling thread, and the
  // three PowerShell starts held the brain ~60 ms while a project opened.
  if (offThreadSpawnEnabled()) {
    return execFileOffThread(command, args, { timeoutMs: timeout, maxBuffer })
      .then((result) => ({ stdout: result.stdout, failed: Boolean(result.error) || result.exitCode !== 0 }));
  }
  return new Promise((resolve) => {
    execFile(command, args, { encoding: "utf8", timeout, maxBuffer, windowsHide: true }, (error, stdout) => {
      resolve({ stdout: typeof stdout === "string" ? stdout : "", failed: Boolean(error) });
    });
  });
}

/**
 * `acquireSyncHostSingleton` for the brain's event loop.
 *
 * On Windows each probe the acquire needs is a PowerShell start: the owner
 * check of a live lock holder (killed at 2 s), the machine-wide listener scan
 * (about 1 s warm, longer cold) and this process's own start time. Run
 * synchronously they froze the brain for 2-5 s around every start. Here they
 * run as child processes the event loop does not wait on, with the same
 * command lines and budgets, and their answers feed the same synchronous lock
 * logic, so the verdicts do not change. Elsewhere, and whenever a caller
 * injects its own probes, this is `acquireSyncHostSingleton`.
 */
export async function acquireSyncHostSingletonAsync(
  args: { port?: number | null; projectRoot?: string | null },
  deps: SyncHostSingletonDeps = {},
): Promise<SyncHostSingletonLease> {
  const platform = deps.platform ?? process.platform;
  const injected = Boolean(
    deps.processMatchesOwner || deps.scanListeners || deps.scanListenersReadText || deps.readOwnProcessStartTimeMs,
  );
  if (platform !== "win32" || injected || isTestProcess()) return acquireSyncHostSingleton(args, deps);
  let powershell: string;
  try {
    powershell = resolveTrustedWindowsTool("powershell");
  } catch {
    return acquireSyncHostSingleton(args, deps);
  }
  const lockPath = deps.lockPath ?? syncHostSingletonLockPath();
  const pidAlive = deps.pidAlive ?? defaultPidAlive;
  const lockOwner = safeReadLock(lockPath, platform)?.owner ?? null;
  const checkOwner = lockOwner && lockOwner.pid !== process.pid && pidAlive(lockOwner.pid) ? lockOwner : null;
  const [ownerOutput, scanOutput, startOutput] = await Promise.all([
    checkOwner
      ? execFileText(powershell, windowsOwnerMatchArgs(checkOwner), WINDOWS_OWNER_MATCH_TIMEOUT_MS, 64 * 1024)
      : null,
    deps.skipListenerScan || isDevTestMachineProcess()
      ? null
      : execFileText(
        powershell,
        buildWindowsListeningPortHolderQueryArgs(DEFAULT_SYNC_HOST_PORT, SYNC_HOST_MAX_PORT),
        WINDOWS_LISTENER_SCAN_TIMEOUT_MS,
        4 * 1024 * 1024,
      ),
    execFileText(powershell, windowsOwnStartTimeArgs(), WINDOWS_OWN_START_TIME_TIMEOUT_MS, 16 * 1024),
  ]);
  const ownerVerdict = checkOwner && ownerOutput && !ownerOutput.failed
    ? windowsOwnerMatchFromOutput(checkOwner, ownerOutput.stdout)
    : null;
  const startedAtMs = startOutput.failed ? null : ownStartTimeFromOutput(startOutput.stdout);
  return acquireSyncHostSingleton(args, {
    ...deps,
    // The lock may have changed hands while the probes ran; any other owner
    // gets the synchronous check, as before.
    processMatchesOwner: (owner) => checkOwner && owner.id === checkOwner.id && owner.pid === checkOwner.pid
      ? ownerVerdict
      : defaultProcessMatchesOwner(owner, platform),
    ...(scanOutput ? { scanListeners: () => windowsSyncHostOwnersFromScan(scanOutput.stdout) } : {}),
    readOwnProcessStartTimeMs: () => startedAtMs,
  });
}

export function formatSyncHostSingletonConflictMessage(
  conflict: SyncHostSingletonConflict,
): string {
  const owner = conflict.owner;
  const name = owner.appName ?? BRAND.NAME;
  const portText = owner.port != null ? ` on port ${owner.port}` : "";
  const pidText = Number.isFinite(owner.pid) && owner.pid > 0 ? `pid ${owner.pid}` : "unknown pid";
  return [
    `Another ${BRAND.NAME} brain is already hosting mobile sync${portText}.`,
    `Running instance: ${name} (${pidText}).`,
    `Quit that brain before starting this ${BRAND.NAME} brain:`,
    `  ${owner.quitCommand}`,
  ].join("\n");
}
