import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  parseRuntimeLastWedge,
  parseRuntimePublishHealth,
  type RuntimePublishHealth,
} from "../../../desktop/src/shared/adeRuntimeProtocol";
import { isBrainAccountSessionFailure } from "../../../desktop/src/shared/types/sync";
import {
  BETA_FEED_MANIFEST_URL,
  parseReleaseManifest,
  updateTrackOfVersion,
} from "../../../desktop/src/shared/updateTrack";
import { compareUpdateVersions } from "../../../desktop/src/shared/updateVersions";
import { standaloneAdeCliPath } from "../lib/brainVersionSkew";
import { fetchReleaseManifestJson } from "../lib/releaseAssets";
import type {
  SyncAccountDirectoryHealth,
  SyncRouteHealth,
} from "../../../desktop/src/shared/types/sync";
import type {
  BrainLoopWatchdogBreadcrumb,
} from "../services/runtime/brainLoopWatchdog";
import { readBrainLoopWatchdogLastWedge } from "../services/runtime/brainLoopWatchdog";
import { BRAIN_WATCHDOG_KILL_COMMAND } from "../services/runtime/brainWatchdogCheck";
import {
  inspectCredentialStoreHealth,
  type CredentialStoreHealth,
} from "../services/credentials/credentialStore";
import {
  readAutoDiagnosticsState,
  resolveAutoDiagnosticsStateFile,
} from "../../../desktop/src/main/services/diagnostics/autoDiagnosticsStore";
import {
  isCloudStorageLocation,
  type StorageEnvironment,
} from "../services/diagnostics/storageEnvironmentProbe";
import {
  resolveMachineAdeLayout,
  type MachineAdeLayout,
} from "../services/projects/machineLayout";
import { readBrainStartupState } from "../services/runtime/brainStartupState";
import { isAdeCloudComputer } from "../../../desktop/src/main/services/adeCloud/cloudComputerRules";
import { DEFAULT_SYNC_HOST_PORT } from "../services/sync/syncProtocol";
import {
  describeThisMachineRefusal,
  readThisMachineRefusalFromWire,
} from "../services/account/thisMachineRefusalText";
import type {
  SyncListenerPortDiagnosis,
} from "../services/sync/sharedSyncListener";
import { powerShellSingleQuotedLiteral, resolveRuntimeServiceName } from "../serviceManager/common";
import {
  installedDesktopAppNames,
  readInstalledDesktopApp,
} from "../../../desktop/src/main/services/native/nativeHelperPaths";
import { windowsPowerShellCommand } from "../serviceManager/windowsSupervisor";
import {
  resolveWindowsServiceLauncherPath,
  windowsRunValuePrefix,
} from "../serviceManager/installWindows";
import { BRAND } from "../../../desktop/src/shared/brand";

export type DoctorRowStatus = "ok" | "warn" | "fail";

export type DoctorRow = {
  key:
    | "app"
    | "brain"
    | "standalone_cli"
    | "wedge"
    | "sync_port"
    | "publish"
    | "relay"
    | "account"
    | "credentials"
    | "storage"
    | "diagnostics"
    | "windows_child_sessions"
    | "windows_remote_desktop"
    | "windows_saved_password"
    | "windows_brain_session"
    | "windows_single_supervisor";
  label: string;
  status: DoctorRowStatus;
  detail: string;
};

export type DoctorBrainInput = {
  running: boolean;
  /**
   * The brain is not answering, but its service is registered and the brain
   * process behind it is alive and young — it is still coming up. Reported as
   * a warning, not a failure: this is the CLI's read of the desktop's
   * `brain_starting` recovery state, and repairing here would only restart a
   * booting brain. See `services/runtime/brainStartupState`.
   */
  starting?: boolean;
  /** Age of the starting brain in ms when known, for the row's wording. */
  startingAgeMs?: number | null;
  version: string | null;
  buildHash: string | null;
  pid: number | null;
  uptimeMs: number | null;
  mismatchReason: string | null;
  error: string | null;
};

export type DoctorPublishHealth = Pick<
  SyncAccountDirectoryHealth,
  "state" | "failingSinceMs" | "lastLegDurations"
> & Partial<Pick<
  SyncAccountDirectoryHealth,
  // The last four name a directory refusal of this computer and its date.
  "lastSuccessAt" | "skipReason" | "lastHttpStatus" | "lastHttpReason" | "revokedAt" | "recoveryGaveUpAt"
>>;

export type DoctorInput = {
  nowMs: number;
  app: {
    installedVersion: string | null;
    latestKnownVersion: string | null;
    path: string | null;
    online: boolean;
    headlessCloud?: boolean;
  };
  brain: DoctorBrainInput;
  wedge: BrainLoopWatchdogBreadcrumb | null;
  syncPort: number | null;
  portDiagnoses: SyncListenerPortDiagnosis[];
  publishHealth: DoctorPublishHealth | null;
  relayHealth: (SyncRouteHealth["relay"] & {
    relayEndToEndVerifiedAt?: string | null;
    relayEndToEndFailure?: string | null;
  }) | null;
  account: {
    signedIn: boolean | null;
    source: string | null;
    error: string | null;
  };
  /**
   * Read straight off disk rather than through the brain. The failure this row
   * exists for is a brain that cannot start, so a credential check that needs a
   * running brain to answer would be silent in exactly the case it is for.
   */
  credentials: CredentialStoreHealth | null;
  /**
   * Where this machine's ADE data lives, and whether its bytes are on the disk.
   *
   * Read from disk for the same reason the credential row is: the failure it
   * exists for stops the brain from starting, so a check that asked the brain
   * would be silent exactly when it is needed. It is the same section `ade
   * report-issue` prints, reduced to the one row a person can act on.
   *
   * OPTIONAL, like {@link DoctorInput.diagnostics}: a caller that does not
   * supply it gets a truthful "not checked" row rather than a fabricated one.
   */
  storage?: StorageEnvironment | null;
  /**
   * Automatic diagnostics sharing: the consent flag and today's spend, read off
   * the same ledger both senders account against.
   *
   * OPTIONAL on purpose. This is an additive input, and a caller that does not
   * supply it gets a truthful "not checked" row rather than a fabricated one.
   */
  diagnostics?: DoctorDiagnosticsSharing | null;
  /**
   * Windows Desktop prerequisites, read on win32 only. The Mac Desktop
   * counterpart has none of these machine-level prerequisites.
   *
   * OPTIONAL, like the other additive inputs: an absent probe (non-Windows
   * host, or a host that cannot run PowerShell) produces no Windows rows rather
   * than fabricated ones.
   */
  windowsDesktop?: WindowsDesktopDoctorProbe | null;
  /**
   * The standalone `ade` in the ADE home (`~/.ade/bin/ade`), when there is
   * one. ADE.app updates itself without it, and a build before v1.2.126 never
   * says that it differs from the brain, so this row is where it shows.
   * OPTIONAL, like the other additive inputs: absent, no row.
   */
  standaloneCli?: DoctorStandaloneCli | null;
};

export type DoctorStandaloneCli = { path: string; version: string | null };

/**
 * What the shared auto-diagnostics ledger says about AUTOMATIC sharing.
 *
 * Narrowed to the three fields this row reads rather than the ledger's whole
 * view: the ledger also reports the separate manual-send budget, and `ade
 * doctor` is a health check for what the machine does on its own — a report a
 * person deliberately asked for is not a diagnostic about the machine.
 */
export type DoctorDiagnosticsSharing = Pick<
  ReturnType<typeof readAutoDiagnosticsState>,
  "enabled" | "sendsInWindow" | "limit"
>;

export type DoctorCommandOptions = {
  role: "cto" | "agent" | "external" | "evaluator";
  socketPath: string | null;
};

export type DoctorMachineRuntimeInfo = {
  version: string | null;
  buildHash: string | null;
  defaultRole: string | null;
  packageChannel: string | null;
  projectRoot: string | null;
  pid: number | null;
  uptimeMs: number | null;
};

type DoctorRpcClient = {
  request(method: string, params?: unknown): Promise<unknown>;
  destroy(): void;
};

export type DoctorCommandDependencies<
  Options extends DoctorCommandOptions = DoctorCommandOptions,
> = {
  resolveMachineRuntimeSocketPath(
    socketPathOverride?: string | null,
  ): Promise<string>;
  connectRuntime(
    socketPath: string,
    timeoutMs: number,
    label?: string,
  ): Promise<DoctorRpcClient>;
  buildInitializeParams(
    options: Options,
    clientName: string,
  ): Record<string, unknown>;
  readMachineRuntimeInfo(value: unknown): DoctorMachineRuntimeInfo;
  resolveExpectedMachineRuntimeBuildHash(): Promise<string | null>;
  machineRuntimeMismatchReason(
    runtimeInfo: DoctorMachineRuntimeInfo,
    expectedBuildHash: string | null,
    expectedDefaultRole: Options["role"],
  ): string | null;
  unwrapActionEnvelope(value: unknown): unknown;
};

export type DoctorCommandResult = {
  ok: boolean;
  checkedAt: string;
  online: boolean;
  rows: DoctorRow[];
  app: DoctorInput["app"];
  brain: DoctorInput["brain"];
  wedge: DoctorInput["wedge"];
  syncPort: number | null;
  portDiagnoses: DoctorInput["portDiagnoses"];
  publishHealth: DoctorInput["publishHealth"];
  relayHealth: DoctorInput["relayHealth"];
  account: DoctorInput["account"];
  credentials: DoctorInput["credentials"];
  storage: DoctorInput["storage"];
  diagnostics: DoctorInput["diagnostics"];
  /** Present only on a Windows host that could answer the Windows Desktop probe. */
  windowsDesktop?: WindowsDesktopDoctorProbe | null;
  /** The standalone `ade` in the ADE home; null when there is none. */
  standaloneCli?: DoctorStandaloneCli | null;
};

type DoctorBrainProbe = {
  brain: DoctorInput["brain"];
  syncStatus: Record<string, unknown> | null;
  account: DoctorInput["account"];
  runtimeSyncPort: number | null;
  runtimePublishHealth: DoctorInput["publishHealth"];
  runtimeLastWedge: DoctorInput["wedge"];
};

const DOCTOR_BRAIN_DEADLINE_MS = 2_000;
const DOCTOR_ONLINE_DEADLINE_MS = 1_200;
const DAY_MS = 24 * 60 * 60 * 1_000;
const RECENT_PUBLISH_MS = 2 * 60 * 1_000;
/**
 * Tighter bounds than the diagnostic report's, because the two commands are
 * asked for different things. A report is read once by a person who is already
 * stuck, so it may spend a second per root. `ade doctor` runs in scripts and in
 * agent sessions, and one row is not worth a visible pause: a sample this size
 * still finds an evicted project, and a project with no evicted file in its
 * first hundred is not the machine this row is for.
 */
const DOCTOR_STORAGE_MAX_FILES = 120;
const DOCTOR_STORAGE_MAX_DIRECTORIES = 24;
const DOCTOR_STORAGE_TIME_BUDGET_MS = 250;
/** Rewrites the launch agent, which is how the missing policy key is granted. */
const INSTALL_SERVICE_COMMAND = "daex runtime install-service";
const PUBLISH_FAILURE_RED_MS = 2 * 60 * 1_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function doctorTimeout<T>(
  promise: Promise<T>,
  deadlineMs: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out.`)), Math.max(1, deadlineMs));
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function toDoctorPublishHealth(
  health: RuntimePublishHealth | null,
): DoctorInput["publishHealth"] {
  return health
    ? {
        ...health,
        state: health.state.trim() as NonNullable<DoctorInput["publishHealth"]>["state"],
      }
    : null;
}

export function doctorRuntimeStatusFromInitialize(value: unknown): {
  syncPort: number | null;
  publishHealth: DoctorInput["publishHealth"];
  lastWedge: DoctorInput["wedge"];
} {
  const runtimeInfo = isRecord(value) && isRecord(value.runtimeInfo)
    ? value.runtimeInfo
    : {};
  const syncPort = typeof runtimeInfo.syncPort === "number"
    && Number.isInteger(runtimeInfo.syncPort)
    && runtimeInfo.syncPort > 0
    && runtimeInfo.syncPort <= 65_535
    ? runtimeInfo.syncPort
    : null;
  return {
    syncPort,
    publishHealth: toDoctorPublishHealth(
      parseRuntimePublishHealth(runtimeInfo.publishHealth),
    ),
    lastWedge: parseRuntimeLastWedge(runtimeInfo.lastWedge),
  };
}

export async function probeDoctorBrain<Options extends DoctorCommandOptions>(
  options: Options,
  dependencies: DoctorCommandDependencies<Options>,
): Promise<DoctorBrainProbe> {
  const startedAt = Date.now();
  const deadlineAt = startedAt + DOCTOR_BRAIN_DEADLINE_MS;
  const socketPath = await dependencies.resolveMachineRuntimeSocketPath(options.socketPath);
  let client: DoctorRpcClient | null = null;
  try {
    const remaining = () => Math.max(1, deadlineAt - Date.now());
    client = await doctorTimeout(
      dependencies.connectRuntime(socketPath, remaining(), `${BRAND.NAME} brain`),
      remaining(),
      `${BRAND.NAME} brain connection`,
    );
    const initializeResult = await doctorTimeout(
      client.request(
        "ade/initialize",
        dependencies.buildInitializeParams(options, "ade-doctor"),
      ),
      remaining(),
      `${BRAND.NAME} brain initialize`,
    );
    const runtimeInfo = dependencies.readMachineRuntimeInfo(initializeResult);
    const runtimeStatus = doctorRuntimeStatusFromInitialize(initializeResult);
    const expectedBuildHash = await doctorTimeout(
      dependencies.resolveExpectedMachineRuntimeBuildHash(),
      remaining(),
      `${BRAND.NAME} runtime build identity`,
    ).catch(() => null);
    const mismatchReason = dependencies.machineRuntimeMismatchReason(
      runtimeInfo,
      expectedBuildHash,
      options.role,
    );
    const [syncResult, accountResult] = await doctorTimeout(
      Promise.allSettled([
        client.request("sync.getStatus", { includeTransferReadiness: false }),
        client.request("account.call", { action: "status", args: {} }),
      ]),
      remaining(),
      `${BRAND.NAME} brain health reads`,
    ).catch((error): [
      PromiseRejectedResult,
      PromiseRejectedResult,
    ] => {
      const reason = error instanceof Error ? error : new Error(String(error));
      return [
        { status: "rejected", reason },
        { status: "rejected", reason },
      ];
    });
    const syncStatus = syncResult.status === "fulfilled" && isRecord(syncResult.value)
      ? syncResult.value
      : null;
    const accountValue = accountResult.status === "fulfilled"
      ? dependencies.unwrapActionEnvelope(accountResult.value)
      : null;
    const accountStatus = isRecord(accountValue) ? accountValue : null;
    return {
      brain: {
        running: true,
        version: runtimeInfo.version,
        buildHash: runtimeInfo.buildHash,
        pid: runtimeInfo.pid,
        uptimeMs: runtimeInfo.uptimeMs,
        mismatchReason,
        error: null,
      },
      syncStatus,
      account: {
        signedIn: typeof accountStatus?.signedIn === "boolean" ? accountStatus.signedIn : null,
        source: asString(accountStatus?.source),
        error: accountResult.status === "rejected"
          ? accountResult.reason instanceof Error
            ? accountResult.reason.message
            : String(accountResult.reason)
          : accountStatus
            ? null
            : "Account status unavailable.",
      },
      runtimeSyncPort: runtimeStatus.syncPort,
      runtimePublishHealth: runtimeStatus.publishHealth,
      runtimeLastWedge: runtimeStatus.lastWedge,
    };
  } catch (error) {
    return {
      brain: {
        running: false,
        version: null,
        buildHash: null,
        pid: null,
        uptimeMs: null,
        mismatchReason: null,
        error: error instanceof Error ? error.message : String(error),
      },
      syncStatus: null,
      account: {
        signedIn: null,
        source: null,
        error: "Brain unavailable.",
      },
      runtimeSyncPort: null,
      runtimePublishHealth: null,
      runtimeLastWedge: null,
    };
  } finally {
    try {
      client?.destroy();
    } catch {}
  }
}

/**
 * The standalone `ade` in the ADE home and the version it prints, or null when
 * there is none. Runs `ade --version`, which reads nothing and connects to
 * nothing; a binary that does not answer in time reports a null version.
 */
export function readStandaloneCliForDoctor(
  adeDir: string,
  platform: NodeJS.Platform = process.platform,
): DoctorStandaloneCli | null {
  const file = standaloneAdeCliPath(adeDir, platform);
  try {
    if (!fs.statSync(file).isFile()) return null;
  } catch {
    return null;
  }
  try {
    const result = spawnSync(file, ["--version"], { encoding: "utf8", timeout: 5_000, windowsHide: true });
    const match = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?/.exec(String(result.stdout ?? ""));
    return { path: file, version: result.status === 0 && match ? match[0] : null };
  } catch {
    return { path: file, version: null };
  }
}

/** The app name this ADE home's channel installs as: `ADE` or `ADE Alpha`. */
export function resolveDefaultDesktopAppName(env: NodeJS.ProcessEnv = process.env): string {
  return installedDesktopAppNames(env)[0] ?? "ADE";
}

/**
 * The installed ADE app's version and location (the `.app` on macOS, the
 * `.exe` on Windows), as the brain reports it (`readInstalledDesktopApp`).
 */
export function readInstalledDesktopVersion(): { version: string | null; path: string | null } {
  const app = readInstalledDesktopApp();
  return { version: app?.version ?? null, path: app?.path ?? null };
}

/**
 * The Windows Desktop prerequisites, in one probe.
 *
 * Each field can be `null` on its own: wtsapi32 may not answer, the policy key
 * may be absent, the brain pid may be unknown. `null` is never read as "fine"
 * by the row builder.
 */
export type WindowsDesktopDoctorProbe = {
  childSessionsEnabled: boolean | null;
  remoteDesktopAllowed: boolean | null;
  savedPasswordExists: boolean | null;
  brainSessionId: number | null;
  consoleSessionId: number | null;
  supervisorCount: number | null;
  runValueCount: number | null;
};

/** `WTSGetActiveConsoleSessionId` reports this when no session is attached. */
const WINDOWS_CONSOLE_SESSION_UNKNOWN = 0xffffffff;

/**
 * The doctor's Windows Desktop probes in ONE PowerShell invocation. A row per
 * probe would mean five powershell.exe cold starts on a check that must stay
 * quick, so every probe runs in one program and answers as one JSON object.
 *
 * Read through the same hardened System32 powershell the service manager uses;
 * an unresolvable tool, or a host that is not Windows, degrades to `null` so
 * the Windows rows are simply absent.
 */
export function readWindowsDesktopDoctorProbe(args: {
  env?: NodeJS.ProcessEnv;
  brainPid?: number | null;
  run?: typeof spawnSync;
} = {}): WindowsDesktopDoctorProbe | null {
  if (process.platform !== "win32") return null;
  const env = args.env ?? process.env;
  const run = args.run ?? spawnSync;
  let powerShell: string;
  try {
    powerShell = windowsPowerShellCommand();
  } catch {
    return null;
  }
  const serviceName = resolveRuntimeServiceName(env);
  const launcherPath = resolveWindowsServiceLauncherPath({ env, serviceName });
  const runPrefix = windowsRunValuePrefix(serviceName);
  const brainPid = args.brainPid != null && Number.isInteger(args.brainPid) && args.brainPid > 0
    ? args.brainPid
    : null;
  const wtsMember = powerShellSingleQuotedLiteral(
    '[DllImport("wtsapi32.dll")] public static extern bool WTSIsChildSessionsEnabled(out bool enabled);',
  );
  const sessionMember = powerShellSingleQuotedLiteral(
    '[DllImport("kernel32.dll")] public static extern uint WTSGetActiveConsoleSessionId();',
  );
  let credentialHash = 14695981039346656037n;
  const credentialHome = resolveMachineAdeLayout(env).adeDir.toLowerCase();
  for (let index = 0; index < credentialHome.length; index += 1) {
    credentialHash = BigInt.asUintN(64, (credentialHash ^ BigInt(credentialHome.charCodeAt(index))) * 1099511628211n);
  }
  const credentialMember = powerShellSingleQuotedLiteral(
    '[DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool CredRead(string target, uint type, uint flags, out IntPtr credential); [DllImport("advapi32.dll")] public static extern void CredFree(IntPtr credential);',
  );
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$child = $null",
    "try {",
    `  Add-Type -Namespace AdeDoctor -Name WtsApi -MemberDefinition ${wtsMember}`,
    "  $enabled = $false",
    "  if ([AdeDoctor.WtsApi]::WTSIsChildSessionsEnabled([ref]$enabled)) { $child = $enabled }",
    "} catch { }",
    "$rdp = $null",
    "try { $rdp = ((Get-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Terminal Server' -Name fDenyTSConnections -ErrorAction Stop).fDenyTSConnections -eq 0) } catch { }",
    "$pw = $null",
    "try {",
    `  Add-Type -Namespace AdeDoctor -Name CredentialApi -MemberDefinition ${credentialMember}`,
    "  $credential = [IntPtr]::Zero",
    "  $pw = [AdeDoctor.CredentialApi]::CredRead($env:ADE_DOCTOR_CREDENTIAL_TARGET, 1, 0, [ref]$credential)",
    "  if ($pw) { [AdeDoctor.CredentialApi]::CredFree($credential) } elseif ([Runtime.InteropServices.Marshal]::GetLastWin32Error() -ne 1168) { $pw = $null }",
    "} catch { }",
    "$console = $null",
    "try {",
    `  Add-Type -Namespace AdeDoctor -Name SessionApi -MemberDefinition ${sessionMember}`,
    "  $console = [long][AdeDoctor.SessionApi]::WTSGetActiveConsoleSessionId()",
    "} catch { }",
    "$brainSession = $null",
    "if (-not [string]::IsNullOrEmpty($env:ADE_DOCTOR_BRAIN_PID)) {",
    "  try { $brainSession = [int](Get-Process -Id ([int]$env:ADE_DOCTOR_BRAIN_PID) -ErrorAction Stop).SessionId } catch { }",
    "}",
    "$sup = $null",
    "if (-not [string]::IsNullOrEmpty($env:ADE_DOCTOR_LAUNCHER_PATH)) {",
    "  try {",
    "    $sup = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.Name -match '^powershell(?:\\.exe)?$' -and $_.CommandLine.IndexOf($env:ADE_DOCTOR_LAUNCHER_PATH, [StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count",
    "  } catch { }",
    "}",
    "$runCount = $null",
    "if (-not [string]::IsNullOrEmpty($env:ADE_DOCTOR_RUN_PREFIX)) {",
    "  try {",
    "    $runKey = Get-Item 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction Stop",
    "    $runCount = @($runKey.GetValueNames() | Where-Object { $_.StartsWith($env:ADE_DOCTOR_RUN_PREFIX) }).Count",
    "  } catch { }",
    "}",
    "[Console]::Out.Write((@{ childSessions = $child; remoteDesktop = $rdp; savedPassword = $pw; brainSessionId = $brainSession; consoleSessionId = $console; supervisorCount = $sup; runValueCount = $runCount } | ConvertTo-Json -Compress))",
  ].join("\n");
  let result: ReturnType<typeof spawnSync>;
  try {
    result = run(powerShell, ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      timeout: 6_000,
      windowsHide: true,
      env: {
        ...env,
        ADE_DOCTOR_BRAIN_PID: brainPid == null ? "" : String(brainPid),
        ADE_DOCTOR_LAUNCHER_PATH: launcherPath,
        ADE_DOCTOR_RUN_PREFIX: runPrefix,
        ADE_DOCTOR_CREDENTIAL_TARGET: `ADE/WindowsDesktop/${credentialHash}`,
      },
    });
  } catch {
    return null;
  }
  if (result.status !== 0) return null;
  return parseWindowsDesktopDoctorProbe(result.stdout);
}

export function parseWindowsDesktopDoctorProbe(
  output: string | Buffer | null | undefined,
): WindowsDesktopDoctorProbe | null {
  const text = Buffer.isBuffer(output) ? output.toString("utf8").trim() : String(output ?? "").trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const asBool = (value: unknown): boolean | null =>
      typeof value === "boolean" ? value : null;
    const asCount = (value: unknown): number | null =>
      typeof value === "number" && Number.isFinite(value) && value >= 0
        ? Math.floor(value)
        : null;
    const asSession = (value: unknown): number | null =>
      typeof value === "number"
        && Number.isInteger(value)
        && value >= 0
        && value !== WINDOWS_CONSOLE_SESSION_UNKNOWN
        ? value
        : null;
    return {
      childSessionsEnabled: asBool(parsed.childSessions),
      remoteDesktopAllowed: asBool(parsed.remoteDesktop),
      savedPasswordExists: asBool(parsed.savedPassword),
      brainSessionId: asSession(parsed.brainSessionId),
      consoleSessionId: asSession(parsed.consoleSessionId),
      supervisorCount: asCount(parsed.supervisorCount),
      runValueCount: asCount(parsed.runValueCount),
    };
  } catch {
    return null;
  }
}

/**
 * The Windows Desktop rows. Only present on Windows, where the feature has
 * machine-level prerequisites the Mac Desktop counterpart does not.
 *
 * Every row is `ok` or `warn`, never `fail`: none of these stops the brain or
 * the product from working, they stop the *private screen* from being
 * available, and a `fail` here would turn `ade doctor` red on a machine that is
 * merely not set up for it yet.
 */
function windowsDesktopRows(
  probe: WindowsDesktopDoctorProbe | null | undefined,
): DoctorRow[] {
  if (!probe) return [];
  const setupFix = `Open Windows Desktop in ${BRAND.NAME} and run its setup.`;
  const rows: DoctorRow[] = [
    {
      key: "windows_child_sessions",
      label: "Windows Desktop: private screens",
      status: probe.childSessionsEnabled === true ? "ok" : "warn",
      detail: probe.childSessionsEnabled === true
        ? "child sessions are on"
        : probe.childSessionsEnabled === false
          ? `child sessions are off · ${setupFix}`
          : `child sessions could not be checked · ${setupFix}`,
    },
    {
      key: "windows_remote_desktop",
      label: "Windows Desktop: local Remote Desktop",
      status: probe.remoteDesktopAllowed === true ? "ok" : "warn",
      detail: probe.remoteDesktopAllowed === true
        ? "allowed"
        : probe.remoteDesktopAllowed === false
          ? `Remote Desktop connections are off · ${setupFix}`
          : `could not be checked · ${setupFix}`,
    },
    {
      key: "windows_saved_password",
      label: "Windows Desktop: sign-in",
      status: probe.savedPasswordExists == null ? "warn" : "ok",
      detail: probe.savedPasswordExists === true
        ? "saved on this PC in Windows Credential Manager"
        : probe.savedPasswordExists === false
          ? "Not saved · choose Save Windows password in the Windows Desktop pane to avoid repeated sign-in."
          : "The saved Windows password could not be checked.",
    },
  ];
  // Skipped, not guessed, when the brain's session could not be read: a row
  // claiming the brain is in the console session without proof is worse than no
  // row at all.
  if (probe.brainSessionId != null && probe.consoleSessionId != null) {
    const inConsole = probe.brainSessionId === probe.consoleSessionId;
    rows.push({
      key: "windows_brain_session",
      label: "Windows Desktop: brain session",
      status: inConsole ? "ok" : "warn",
      detail: inConsole
        ? `console session ${probe.brainSessionId}`
        : `session ${probe.brainSessionId}, console is ${probe.consoleSessionId} · The brain stops if that session signs out, and private screens need the console. Sign in at this PC to bring the session to the console.`,
    });
  }
  const oneSupervisor = probe.supervisorCount === 1 && probe.runValueCount === 1;
  rows.push({
    key: "windows_single_supervisor",
    label: "Windows Desktop: one supervisor",
    status: oneSupervisor ? "ok" : "warn",
    detail: oneSupervisor
      ? "one supervisor and one startup entry"
      : `${probe.supervisorCount ?? "?"} supervisor${probe.supervisorCount === 1 ? "" : "s"}`
        + ` · ${probe.runValueCount ?? "?"} startup ${probe.runValueCount === 1 ? "entry" : "entries"}`
        + (probe.supervisorCount == null || probe.runValueCount == null
          ? " · Supervisor or startup entry could not be checked."
          : probe.supervisorCount > 1 || probe.runValueCount > 1
            ? " · Run `daex brain restart` to remove the duplicate."
            : " · Run `daex brain restart` to restore the missing supervisor or startup entry."),
  });
  return rows;
}

/**
 * The newest build on the installed app's track: the Beta feed for a Beta
 * build, the latest release otherwise. Stable is never "latest" for a Beta.
 */
async function readLatestDesktopVersionOnline(installedVersion: string | null): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOCTOR_ONLINE_DEADLINE_MS);
  try {
    if (updateTrackOfVersion(installedVersion) === "beta") {
      const manifest = parseReleaseManifest(await doctorTimeout(
        fetchReleaseManifestJson(BETA_FEED_MANIFEST_URL, { signal: controller.signal }),
        DOCTOR_ONLINE_DEADLINE_MS,
        "Latest Beta check",
      ));
      return manifest?.track === "beta" ? manifest.version : null;
    }
    const { fetchAdeLatestRelease } = await import(
      "../../../desktop/src/main/services/github/adeReleaseFeed"
    );
    const release = await doctorTimeout(
      fetchAdeLatestRelease({
        fetchImpl: ((input: string, init?: RequestInit) =>
          fetch(input, { ...init, signal: controller.signal })) as never,
      }),
      DOCTOR_ONLINE_DEADLINE_MS,
      "Latest release check",
    );
    return release?.version ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `update-status.json` records the last `ade brain update`, not the newest
 * release: once the app updates past it, it is only history. So it counts as
 * "latest" only while it is newer than the installed app and on its track.
 */
function readLatestKnownDesktopVersionFromDisk(runtimeDir: string, installedVersion: string | null): string | null {
  let version: string | null;
  try {
    const parsed = JSON.parse(
      fs.readFileSync(path.join(runtimeDir, "update-status.json"), "utf8"),
    ) as Record<string, unknown>;
    version = asString(parsed.version);
  } catch {
    return null;
  }
  if (!version) return null;
  if (!installedVersion) return version;
  if (updateTrackOfVersion(version) !== updateTrackOfVersion(installedVersion)) return null;
  const comparison = compareDoctorVersions(version, installedVersion);
  return comparison != null && comparison > 0 ? version : null;
}

const DOCTOR_VERSION_PATTERN = /^v?\d+(?:\.\d+){0,3}/;

export function compareDoctorVersions(left: string, right: string): number | null {
  if (!DOCTOR_VERSION_PATTERN.test(left.trim()) || !DOCTOR_VERSION_PATTERN.test(right.trim())) return null;
  // The shared comparator, so `1.2.127-beta.2` is newer than `-beta.1`.
  return Math.sign(compareUpdateVersions(left, right));
}

function compactDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1_000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function formatUptime(ms: number | null): string {
  return ms == null ? "" : ` · uptime ${compactDuration(ms)}`;
}

function slowestPublishLeg(
  health: DoctorPublishHealth,
): { leg: keyof DoctorPublishHealth["lastLegDurations"]; durationMs: number } | null {
  let slowest: ReturnType<typeof slowestPublishLeg> = null;
  for (const [leg, rawDuration] of Object.entries(health.lastLegDurations) as Array<
    [keyof DoctorPublishHealth["lastLegDurations"], number | null]
  >) {
    if (rawDuration == null || (slowest && rawDuration <= slowest.durationMs)) continue;
    slowest = { leg, durationMs: rawDuration };
  }
  return slowest;
}

function publishLegDetail(health: DoctorPublishHealth): string {
  const slowest = slowestPublishLeg(health);
  return slowest
    ? ` · slow leg: ${slowest.leg} (${(slowest.durationMs / 1_000).toFixed(1)}s)`
    : "";
}

/**
 * Whether this is a headless DAEX Cloud computer (Linux or Mac) with no
 * desktop app on disk, as an agent's shell sees it.
 *
 * `ADE_CLOUD_INSTANCE_ID`, `ADE_HOST_INSTANCE_ID` and `ADE_CLOUD_MAC_SESSION`
 * are set only in the brain's own boot env: a Cloud Mac's `~/drive/.daex/env.sh`
 * does not export them, so `daex doctor` run from a chat's shell there read
 * "desktop was not found on disk". `ADE_BRAIN_SUPERVISOR=entrypoint`
 * (`ENTRYPOINT_SUPERVISOR_ENV`) is exported by `env.sh` on every Cloud Mac and
 * by the Linux template's entrypoint, so every command there carries it.
 */
export function isHeadlessCloudBrain(env: NodeJS.ProcessEnv = process.env): boolean {
  if (isAdeCloudComputer(env)) return true;
  if (env.ADE_HOST_INSTANCE_ID?.trim() || env.ADE_CLOUD_MAC_SESSION?.trim()) return true;
  return env.ADE_BRAIN_SUPERVISOR?.trim() === "entrypoint";
}

function appRow(input: DoctorInput["app"]): DoctorRow {
  if (!input.installedVersion) {
    if (input.path) {
      return {
        key: "app",
        label: "App",
        status: "warn",
        detail: `${BRAND.NAME} desktop found at ${input.path}, but its version is unknown. Start the app to record its version.`,
      };
    }
    if (input.headlessCloud) {
      return {
        key: "app",
        label: "App",
        status: "ok",
        detail: "headless cloud brain (desktop app not installed here)",
      };
    }
    return {
      key: "app",
      label: "App",
      status: "warn",
      detail: `${BRAND.NAME} desktop was not found on disk.`,
    };
  }
  if (!input.latestKnownVersion) {
    return {
      key: "app",
      label: "App",
      status: "ok",
      detail: `installed ${input.installedVersion} · latest not checked${input.online ? " (unavailable)" : " (use --online)"}`,
    };
  }
  const comparison = compareDoctorVersions(input.installedVersion, input.latestKnownVersion);
  return {
    key: "app",
    label: "App",
    status: comparison != null && comparison < 0 ? "warn" : "ok",
    detail: `installed ${input.installedVersion} · latest ${input.latestKnownVersion}`,
  };
}

/**
 * The standalone `ade` against the brain it talks to. Empty when there is no
 * standalone `ade`.
 */
function standaloneCliRows(cli: DoctorStandaloneCli | null | undefined, brain: DoctorBrainInput): DoctorRow[] {
  if (!cli) return [];
  const label = "Standalone ade";
  if (!cli.version) {
    return [{ key: "standalone_cli", label, status: "warn", detail: `${cli.path} did not report its version · run \`daex brain update\` to replace it, or delete it` }];
  }
  const brainVersion = brain.running ? brain.version : null;
  const comparison = brainVersion ? compareDoctorVersions(cli.version, brainVersion) : null;
  if (comparison === 0 || comparison == null) {
    return [{ key: "standalone_cli", label, status: "ok", detail: `${cli.path} · version ${cli.version}` }];
  }
  return [{
    key: "standalone_cli",
    label,
    status: "warn",
    // The table cuts long details, so the fix comes first. ADE.app updates
    // without this file, and an `ade` before 1.2.126 never warns that it differs.
    detail: `run \`daex brain update\` (or delete it) · ${cli.path} is ${cli.version}, the brain ${brainVersion}`,
  }];
}

function brainRow(input: DoctorBrainInput): DoctorRow {
  if (!input.running) {
    // A registered, alive, young brain that has not bound its socket yet is
    // starting, not broken. Calling that a failure is what sent people into a
    // Repair that killed the booting brain and started the race over.
    if (input.starting) {
      const age = input.startingAgeMs != null ? ` (${compactDuration(input.startingAgeMs)} so far)` : "";
      return {
        key: "brain",
        label: "Brain",
        status: "warn",
        detail: `starting · the background service is up and its brain is coming up${age}; nothing to repair`,
      };
    }
    return {
      key: "brain",
      label: "Brain",
      status: "fail",
      detail: input.error ? `not responding · ${input.error}` : "not responding",
    };
  }
  const identity = [
    input.version ? `version ${input.version}` : "version unknown",
    input.pid ? `pid ${input.pid}` : "pid unknown",
  ].join(" · ");
  return {
    key: "brain",
    label: "Brain",
    status: input.mismatchReason ? "fail" : "ok",
    detail: input.mismatchReason
      ? `${identity} · ${input.mismatchReason}${formatUptime(input.uptimeMs)}`
      : `${identity}${formatUptime(input.uptimeMs)}`,
  };
}

function wedgeRow(
  wedge: BrainLoopWatchdogBreadcrumb | null,
  nowMs: number,
): DoctorRow {
  if (!wedge) {
    return {
      key: "wedge",
      label: "Wedge history",
      status: "ok",
      detail: "no recovered wedge recorded",
    };
  }
  const timestampMs = Date.parse(wedge.ts);
  const ageMs = Number.isFinite(timestampMs) ? Math.max(0, nowMs - timestampMs) : null;
  const when = ageMs == null ? wedge.ts : `${compactDuration(ageMs)} ago`;
  // The external watchdog leaves the same breadcrumb the in-process loop
  // watchdog does, so this row already covers a watchdog kill — but its
  // "lastCommand" is the watchdog itself, not a blocking call, and reading
  // "external-watchdog blocked 4m" suggests the watchdog was the thing stuck.
  const detail = wedge.lastCommand === BRAIN_WATCHDOG_KILL_COMMAND
    ? `stopped by the watchdog after ${compactDuration(wedge.blockedMs)} with no heartbeat · ${when}`
    : `${wedge.lastCommand} blocked ${compactDuration(wedge.blockedMs)} · ${when}`;
  return {
    key: "wedge",
    label: "Wedge history",
    status: ageMs != null && ageMs <= DAY_MS ? "warn" : "ok",
    detail,
  };
}

function syncPortRow(input: DoctorInput): DoctorRow {
  if (input.syncPort == null) {
    return {
      key: "sync_port",
      label: "Sync port",
      status: input.brain.running ? "fail" : "warn",
      detail: input.brain.running ? "brain did not report a bound sync port" : "unavailable while brain is down",
    };
  }
  if (input.syncPort === 8787) {
    return {
      key: "sync_port",
      label: "Sync port",
      status: "ok",
      detail: "bound on 8787",
    };
  }
  const holders = input.portDiagnoses.flatMap((diagnosis) =>
    diagnosis.holders.map((holder) =>
      `${diagnosis.port}: pid ${holder.pid}${holder.command ? ` ${holder.command}` : ""}`,
    ),
  );
  return {
    key: "sync_port",
    label: "Sync port",
    status: "warn",
    // Sticky lastPort used to keep a replacement brain on 8788 forever.
    // Bind order now retries 8787 first, and a live listener migrates back
    // when 8787 frees. `ade brain restart` is still the explicit hammer.
    detail: [
      `bound on ${input.syncPort} instead of 8787`,
      holders.length
        ? `base holders: ${holders.join("; ")}`
        // "No visible holders" reads as "the ports are free", which is exactly
        // the wrong conclusion: the holder is usually tailscaled, and it runs
        // as root so this probe cannot see it. Point at the check that can.
        : "no holders visible to this user (a root-owned holder such as"
          + " tailscaled is invisible here — check `tailscale serve status`"
          + " and `netstat -an -p tcp`)",
      `${BRAND.NAME} retries 8787 first and migrates back when it is free;`
        + " `daex brain restart` also returns it to 8787",
    ].join(" · "),
  };
}

function publishRow(
  health: DoctorPublishHealth | null,
  nowMs: number,
): DoctorRow {
  if (!health) {
    return {
      key: "publish",
      label: "Publish health",
      status: "warn",
      detail: "account-directory health unavailable",
    };
  }
  const failingForMs = health.failingSinceMs == null
    ? null
    : Math.max(0, nowMs - health.failingSinceMs);
  // The Connections panel offers a "Repair" (brain restart) button for exactly
  // the states `isBrainAccountSessionFailure` covers, because a replacement
  // brain re-reads the account session from scratch. `ade brain restart` is the
  // CLI's equivalent, so name it here rather than leaving an agent holding a
  // bare `token_unreadable` with no next step.
  const remedy = isBrainAccountSessionFailure(health.state)
    ? " · run `daex brain restart` so the brain re-reads the account session"
    : "";
  // The refusals the directory answers with — a removed machine, a pairing that
  // needs a fresh sign-in — all arrive as `state: "http_error"`, and the
  // sentence the user can act on lives ONLY in `skipReason`. It used to be
  // dropped from exactly the branch a refusal ends up in (a refusal is terminal,
  // so `failingSince` is always set by the time anyone runs this), leaving the
  // row saying "failing for 6m · http_error" about a machine whose repair is one
  // sign-in away.
  //
  // A named refusal gets the CLI's own sentence instead: it carries the removal
  // date and `ade machines reconnect`, which the brain's sentence does not.
  const refusal = readThisMachineRefusalFromWire(health);
  const reasonText = refusal ? describeThisMachineRefusal(refusal) : health.skipReason;
  const reasonDetail = reasonText ? ` · ${reasonText}` : "";
  if (failingForMs != null && failingForMs >= PUBLISH_FAILURE_RED_MS) {
    return {
      key: "publish",
      label: "Publish health",
      status: "fail",
      detail: `failing for ${compactDuration(failingForMs)} · ${health.state}${reasonDetail}${publishLegDetail(health)}${remedy}`,
    };
  }
  if (health.state === "published") {
    const successAgeMs = health.lastSuccessAt == null
      ? null
      : Math.max(0, nowMs - health.lastSuccessAt);
    if (successAgeMs != null && successAgeMs <= RECENT_PUBLISH_MS) {
      return {
        key: "publish",
        label: "Publish health",
        status: "ok",
        detail: `published ${compactDuration(successAgeMs)} ago${publishLegDetail(health)}`,
      };
    }
  }
  return {
    key: "publish",
    label: "Publish health",
    status: "warn",
    detail: failingForMs == null
      ? `${health.state}${reasonDetail}${remedy}`
      : `failing for ${compactDuration(failingForMs)} · ${health.state}${reasonDetail}${publishLegDetail(health)}${remedy}`,
  };
}

function relayRow(relay: DoctorInput["relayHealth"]): DoctorRow {
  if (!relay) {
    return {
      key: "relay",
      label: "Relay",
      status: "warn",
      detail: "route health unavailable",
    };
  }
  if (relay.enabled !== true) {
    return {
      key: "relay",
      label: "Relay",
      status: "warn",
      detail: relay.skipReason ?? "disabled",
    };
  }
  // While relay control is DOWN the route reason outranks the self-probe, and
  // while it is up the probe outranks it. `relayEndToEndFailure` is deliberately
  // carried across control generations, so a disconnected machine still reports
  // the last probe it managed to run — and the brain ranks a spent identity
  // rotation budget ("this computer needs to be reconnected to your ADE
  // account") into `skipReason` precisely because nothing else names that fix.
  // Printing the stale probe line instead is how this row would answer a
  // needs-reconnect machine with "self-probe skipped". `ade sync status` shows
  // both; a one-line row has to choose the proximate one.
  const routeFailure = relay.relayControlConnected === true
    ? relay.relayEndToEndFailure ?? relay.skipReason
    : relay.skipReason ?? relay.relayEndToEndFailure;
  // Suppression outranks every other failure: while another ADE process owns
  // this machine's relay slot, nothing downstream can succeed and no other
  // reason tells the user what to do about it.
  const failure = (relay.relayControlSuppressed === true
    ? relay.relayControlSuppressedReason ?? "Relay control is suppressed."
    : null)
    ?? routeFailure
    ?? relay.lastControlError
    ?? null;
  const healthy = relay.relayControlConnected === true
    && relay.relayBridgeValidated === true
    && Boolean(relay.relayEndToEndVerifiedAt)
    && !failure;
  return {
    key: "relay",
    label: "Relay",
    status: healthy ? "ok" : "fail",
    detail: healthy
      ? `reachable · verified ${relay.relayEndToEndVerifiedAt}`
      : failure ?? "relay route is not fully validated",
  };
}

function accountRow(account: DoctorInput["account"]): DoctorRow {
  if (account.signedIn === true) {
    return {
      key: "account",
      label: "Account",
      status: "ok",
      detail: `signed in${account.source ? ` · ${account.source}` : ""}`,
    };
  }
  return {
    key: "account",
    label: "Account",
    status: "warn",
    detail: account.error ?? (account.signedIn === false ? "signed out" : "status unavailable"),
  };
}

/**
 * The credential file the desktop app, the brain and the CLI all share.
 *
 * Its two bad states have different next steps, and saying the wrong one costs
 * the user their session: a store a peer process can still open is repaired by
 * opening the app, while one nothing can open needs a fresh sign-in.
 */
function readCredentialStoreHealthForDoctor(secretsDir: string): CredentialStoreHealth | null {
  try {
    return inspectCredentialStoreHealth({
      credentialsPath: path.join(secretsDir, "credentials.json.enc"),
      machineKeyPath: path.join(secretsDir, ".machine-key"),
    });
  } catch {
    return null;
  }
}

function credentialsRow(health: CredentialStoreHealth | null): DoctorRow {
  const label = "Credentials";
  if (!health) {
    return { key: "credentials", label, status: "warn", detail: "credential store not checked" };
  }
  if (health.state === "unreadable") {
    return {
      key: "credentials",
      label,
      status: "fail",
      detail: health.reason === "no_os_key_material"
        // Platform-neutral on purpose: the same state is a macOS keychain item
        // the brain cannot reach and a Windows DPAPI blob it cannot unprotect.
        ? "sealed with a key this process cannot read"
          + ` · open the ${BRAND.NAME} app on this computer to unlock it`
        : `cannot be read (${health.reason}) · sign in again in the ${BRAND.NAME} app`,
    };
  }
  if (health.quarantine) {
    const setAside = health.quarantine.at;
    return {
      key: "credentials",
      label,
      status: "warn",
      detail: health.quarantine.recoverable
        ? `an earlier credential file was set aside ${setAside} · open the ${BRAND.NAME} app on this computer to restore it`
        : `an unreadable credential file was set aside ${setAside} · sign in again in the ${BRAND.NAME} app`,
    };
  }
  if (health.state === "missing") {
    return { key: "credentials", label, status: "ok", detail: "no stored credentials" };
  }
  return {
    key: "credentials",
    label,
    status: "ok",
    detail: `readable · ${health.sealedBinding === "os" ? "keychain-sealed (converging)" : "machine-sealed"}`,
  };
}

/**
 * Where the ADE home and the last project this machine opened actually live,
 * and whether their bytes are on this disk.
 *
 * The same two roots the diagnostic report samples, in the same order, through
 * the same probe — one report and one health check must not disagree about the
 * machine they both read. The heavy modules load on demand because `doctor` is
 * imported by the CLI at startup and most commands never need them.
 *
 * Never throws: a health check that fell over while measuring the disk would
 * take the other eight rows with it.
 */
export async function readStorageEnvironmentForDoctor(
  layout: MachineAdeLayout,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<StorageEnvironment | null> {
  try {
    const [{ collectStorageEnvironment }, { resolveMostRecentProjectRoot }] =
      await Promise.all([
        import("../services/diagnostics/storageEnvironmentProbe"),
        import("../services/diagnostics/diagnosticSources"),
      ]);
    const projectRoot = resolveMostRecentProjectRoot(layout.projectsPath);
    // The channel is resolved from the environment this process was handed
    // rather than from the module constant, so a doctor run against a temp home
    // does not read the stable channel's plist. See `launchAgentPath`.
    let installedLaunchAgentPath: string | null = null;
    if (platform === "darwin") {
      const [{ launchAgentPath }, { resolveRuntimeServiceName }] = await Promise.all([
        import("../serviceManager/installLaunchd"),
        import("../serviceManager/common"),
      ]);
      installedLaunchAgentPath = launchAgentPath(
        os.homedir(),
        resolveRuntimeServiceName(env),
      );
    }
    return collectStorageEnvironment(
      [
        { label: `${BRAND.NAME} home`, path: layout.adeDir },
        ...(projectRoot ? [{ label: "Project", path: projectRoot }] : []),
      ],
      {
        platform,
        env,
        launchAgentPath: installedLaunchAgentPath,
        maxFiles: DOCTOR_STORAGE_MAX_FILES,
        maxDirectories: DOCTOR_STORAGE_MAX_DIRECTORIES,
        timeBudgetMs: DOCTOR_STORAGE_TIME_BUDGET_MS,
      },
    );
  } catch {
    return null;
  }
}

function storageRootNames(roots: readonly { label: string }[]): string {
  return roots.map((root) => root.label).join(" and ");
}

/**
 * One line about the bytes under this machine's two ADE roots.
 *
 * The row exists because of a specific outage: a project in iCloud Drive whose
 * files had been evicted, read by a background service that macOS would not let
 * hydrate them. Every other row was green, the brain row said "not responding",
 * and nothing on the machine said why. The two facts that separate the two
 * variants of that failure — are any bytes missing, and is the background
 * service allowed to fetch them — are both cheap file reads, so they are here.
 *
 * A denied policy is reported only when this machine has something to lose by
 * it. A launch agent that predates the key is on every machine that has not
 * reinstalled the service since, and painting all of them yellow over a file
 * that is not in the cloud teaches people to ignore the colour.
 */
function storageRow(environment: DoctorInput["storage"]): DoctorRow {
  const label = "Storage";
  if (!environment) {
    return { key: "storage", label, status: "ok", detail: "not checked" };
  }
  const unreadable = environment.roots.filter((root) => root.error);
  if (unreadable.length > 0) {
    return {
      key: "storage",
      label,
      status: "fail",
      detail: `${storageRootNames(unreadable)} could not be read`,
    };
  }
  const denied = environment.process.materializeDatalessFiles === false;
  const remedy = denied
    ? ` · the background service on this computer may not download evicted files;`
      + ` run \`${INSTALL_SERVICE_COMMAND}\` to grant it permission`
    : "";
  const evicted = environment.roots.filter((root) => root.datalessFiles > 0);
  if (evicted.length > 0) {
    const counts = evicted
      .map((root) =>
        `${root.label}: ${root.datalessFiles} of ${root.sampledFiles} sampled files`
        + ` are not downloaded (${root.location})`,
      )
      .join(" · ");
    return {
      key: "storage",
      label,
      // A missing byte the brain is forbidden to fetch is the outage itself.
      // The same missing byte with permission granted is the provider taking
      // its time, which is slow rather than broken.
      status: denied ? "fail" : "warn",
      detail: `${counts}${remedy}`,
    };
  }
  const cloud = environment.roots.filter((root) => isCloudStorageLocation(root.location));
  if (denied && cloud.length > 0) {
    return {
      key: "storage",
      label,
      status: "warn",
      detail: `${storageRootNames(cloud)} on cloud storage${remedy}`,
    };
  }
  return {
    key: "storage",
    label,
    status: "ok",
    detail: environment.roots.length
      ? environment.roots.map((root) => `${root.label}: ${root.location}`).join(" · ")
      : "no roots checked",
  };
}

/**
 * The consent flag and today's spend, read off disk through the store itself.
 *
 * Deliberately NOT a second parser: `readAutoDiagnosticsState` is the same
 * reader the desktop settings pane and both senders use, and its documented
 * degradation — an absent or unparseable ledger reads as the default (on, no
 * sends spent) — is the honest answer here too, because that is exactly what
 * the next auto-send would act on.
 */
export function readAutoDiagnosticsSharingForDoctor(
  adeDir: string,
  env: NodeJS.ProcessEnv = process.env,
): DoctorDiagnosticsSharing | null {
  try {
    // Projected down to the automatic budget rather than handed over whole:
    // the ledger also tracks the separate manual-send budget, and this row is
    // about what the machine does on its own.
    const { enabled, sendsInWindow, limit } =
      readAutoDiagnosticsState(resolveAutoDiagnosticsStateFile(adeDir, env));
    return { enabled, sendsInWindow, limit };
  } catch {
    return null;
  }
}

/**
 * A preference, not a health check, so it is never `warn` or `fail`.
 *
 * "Off" is a state the user chose, and a diagnostic that paints a respected
 * choice yellow teaches people to ignore the colour.
 */
function diagnosticsRow(sharing: DoctorInput["diagnostics"]): DoctorRow {
  const label = "Diagnostics sharing";
  if (!sharing) {
    return { key: "diagnostics", label, status: "ok", detail: "not checked" };
  }
  return {
    key: "diagnostics",
    label,
    status: "ok",
    detail: sharing.enabled
      ? `on · ${sharing.sendsInWindow} of ${sharing.limit} automatic reports sent today`
      : "off · no automatic reports are sent",
  };
}

export function evaluateDoctorRows(input: DoctorInput): DoctorRow[] {
  return [
    appRow(input.app),
    brainRow(input.brain),
    ...standaloneCliRows(input.standaloneCli, input.brain),
    wedgeRow(input.wedge, input.nowMs),
    syncPortRow(input),
    publishRow(input.publishHealth, input.nowMs),
    relayRow(input.relayHealth),
    accountRow(input.account),
    credentialsRow(input.credentials),
    storageRow(input.storage),
    diagnosticsRow(input.diagnostics),
    ...windowsDesktopRows(input.windowsDesktop),
  ];
}

export async function runDoctorCommand<Options extends DoctorCommandOptions>(
  online: boolean,
  options: Options,
  dependencies: DoctorCommandDependencies<Options>,
): Promise<DoctorCommandResult> {
  const nowMs = Date.now();
  const layout = resolveMachineAdeLayout();
  const installedApp = readInstalledDesktopVersion();
  const diskLatestKnownVersion = readLatestKnownDesktopVersionFromDisk(layout.runtimeDir, installedApp.version);
  const [latestKnownVersion, brainProbe] = await Promise.all([
    online
      ? readLatestDesktopVersionOnline(installedApp.version).then((version) => version ?? diskLatestKnownVersion)
      : Promise.resolve(diskLatestKnownVersion),
    probeDoctorBrain(options, dependencies),
  ]);
  const syncRouteHealth = brainProbe.syncStatus && isRecord(brainProbe.syncStatus.routeHealth)
    ? brainProbe.syncStatus.routeHealth
    : null;
  const listener = syncRouteHealth && isRecord(syncRouteHealth.listener)
    ? syncRouteHealth.listener
    : null;
  const syncPort = typeof listener?.port === "number" && Number.isInteger(listener.port)
    ? listener.port
    : brainProbe.runtimeSyncPort;
  const rawPublishHealth = syncRouteHealth && isRecord(syncRouteHealth.accountDirectory)
    ? syncRouteHealth.accountDirectory
    : null;
  const publishHealth = rawPublishHealth
    ? toDoctorPublishHealth(parseRuntimePublishHealth(rawPublishHealth))
    : brainProbe.runtimePublishHealth;
  const relayHealth = syncRouteHealth && isRecord(syncRouteHealth.relay)
    ? syncRouteHealth.relay as DoctorInput["relayHealth"]
    : null;
  let portDiagnoses: DoctorInput["portDiagnoses"] = [];
  if (brainProbe.brain.running && syncPort != null && syncPort !== DEFAULT_SYNC_HOST_PORT) {
    const { inspectSyncListenerPort } = await import("../services/sync/sharedSyncListener");
    portDiagnoses = await Promise.all([
      inspectSyncListenerPort(DEFAULT_SYNC_HOST_PORT),
      inspectSyncListenerPort(DEFAULT_SYNC_HOST_PORT + 1),
      inspectSyncListenerPort(DEFAULT_SYNC_HOST_PORT + 2),
    ]);
  }
  const wedge = readBrainLoopWatchdogLastWedge(layout.runtimeDir)
    ?? brainProbe.runtimeLastWedge;
  const storage = await readStorageEnvironmentForDoctor(layout);
  // Windows Desktop prerequisites. Cheap and platform-guarded: on a non-Windows
  // host this returns null without spawning anything, so the extra rows appear
  // only where they mean something.
  const windowsDesktop = readWindowsDesktopDoctorProbe({ brainPid: brainProbe.brain.pid });
  // Asked only of a brain that did not answer: a responding brain is running,
  // never starting.
  const startupState = brainProbe.brain.running
    ? null
    : await readBrainStartupState();
  const input: DoctorInput = {
    nowMs,
    app: {
      installedVersion: installedApp.version,
      latestKnownVersion,
      path: installedApp.path,
      online,
      headlessCloud: isHeadlessCloudBrain(),
    },
    brain: startupState
      ? {
        ...brainProbe.brain,
        starting: startupState.starting,
        startingAgeMs: startupState.ageMs,
      }
      : brainProbe.brain,
    wedge,
    syncPort,
    portDiagnoses,
    publishHealth,
    relayHealth,
    account: brainProbe.account,
    credentials: readCredentialStoreHealthForDoctor(layout.secretsDir),
    storage,
    diagnostics: readAutoDiagnosticsSharingForDoctor(layout.adeDir),
    windowsDesktop,
    standaloneCli: readStandaloneCliForDoctor(layout.adeDir),
  };
  const rows = evaluateDoctorRows(input);
  return {
    ok: !rows.some((row) => row.status === "fail"),
    checkedAt: new Date(nowMs).toISOString(),
    online,
    rows,
    app: input.app,
    brain: input.brain,
    wedge,
    syncPort,
    portDiagnoses,
    publishHealth,
    relayHealth,
    account: input.account,
    credentials: input.credentials,
    storage,
    diagnostics: input.diagnostics,
    windowsDesktop,
    standaloneCli: input.standaloneCli ?? null,
  };
}
