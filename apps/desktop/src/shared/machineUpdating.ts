// ---------------------------------------------------------------------------
// "This machine is updating", one answer for every surface.
//
// A machine that stops to install an update drops every link for a while and
// then comes back on a new version. Desktop, the web client, iOS and the
// account directory all show that as "Updating <machine>…" instead of
// "Disconnected", and they must agree on when that is true. This module is
// the one place that decides it, and it fails closed: any doubt (a manual
// disconnect, a refused sign-in, sleep after the install, a download that
// never stopped the machine, an old or future timestamp, the platform's time
// limit) reads as a normal disconnect.
//
// The account directory (`apps/account-directory/src/directory.ts`) reads the
// same platform limits from here.
// ---------------------------------------------------------------------------

import type { MachineUpdateAnnouncementState } from "./types/account";
import type { RemoteRuntimeHostUpdating } from "./types/remoteRuntime";
import type { SyncHostUpdating } from "./types/sync";
import { compareUpdateVersions } from "./updateVersions";
import { updateTrackOfVersion } from "./updateTrack";

export type { MachineUpdateAnnouncementState };

/** Windows installs replace the whole app folder and can take minutes. */
export const WINDOWS_MACHINE_UPDATE_DISCONNECT_MASK_MS = 180_000;
export const WINDOWS_MACHINE_UPDATE_SLOW_THRESHOLD_MS = 120_000;
/** macOS and Linux swap the app and restart in well under a minute. */
export const POSIX_MACHINE_UPDATE_DISCONNECT_MASK_MS = 90_000;
export const POSIX_MACHINE_UPDATE_SLOW_THRESHOLD_MS = 45_000;
/** No platform known: between the two. */
export const UNKNOWN_PLATFORM_MACHINE_UPDATE_DISCONNECT_MASK_MS = 150_000;
export const UNKNOWN_PLATFORM_MACHINE_UPDATE_SLOW_THRESHOLD_MS = 90_000;
/** The longest any platform may read as updating; a bound for untrusted ages. */
export const MAX_MACHINE_UPDATE_DISCONNECT_MASK_MS = WINDOWS_MACHINE_UPDATE_DISCONNECT_MASK_MS;

/** How far ahead of this clock a start time may be before it is refused. */
const CLOCK_SLACK_MS = 30_000;
/** A directory heartbeat this long after the install beat means the brain is back. */
const DIRECTORY_STALE_HEARTBEAT_MS = 5_000;
const MAX_TARGET_VERSION_CHARS = 64;
const MAX_PLATFORM_CHARS = 32;

type PlatformFamily = "windows" | "posix" | "unknown";

/** `win32`, `windows`, `win32-x64` -> windows; `darwin`, `linux`, `darwin-arm64` -> posix. */
function platformFamily(platformOrArch?: string | null): PlatformFamily {
  const value = typeof platformOrArch === "string" ? platformOrArch.trim().toLowerCase() : "";
  if (!value) return "unknown";
  if (value === "win32" || value === "windows" || value.startsWith("win32-")) return "windows";
  if (
    value === "darwin"
    || value === "linux"
    || value === "macos"
    || value.startsWith("darwin-")
    || value.startsWith("linux-")
  ) {
    return "posix";
  }
  return "unknown";
}

/** How long after an install starts a lost link still reads as "updating". */
export function machineUpdateDisconnectMaskMs(platformOrArch?: string | null): number {
  switch (platformFamily(platformOrArch)) {
    case "windows": return WINDOWS_MACHINE_UPDATE_DISCONNECT_MASK_MS;
    case "posix": return POSIX_MACHINE_UPDATE_DISCONNECT_MASK_MS;
    default: return UNKNOWN_PLATFORM_MACHINE_UPDATE_DISCONNECT_MASK_MS;
  }
}

/** After this long the text adds "taking longer than usual". */
export function machineUpdateSlowThresholdMs(platformOrArch?: string | null): number {
  switch (platformFamily(platformOrArch)) {
    case "windows": return WINDOWS_MACHINE_UPDATE_SLOW_THRESHOLD_MS;
    case "posix": return POSIX_MACHINE_UPDATE_SLOW_THRESHOLD_MS;
    default: return UNKNOWN_PLATFORM_MACHINE_UPDATE_SLOW_THRESHOLD_MS;
  }
}

export type MachineUpdatingSource = "host_live" | "directory" | "caller_install";

export type MachineUpdatingSignal = {
  targetVersion: string | null;
  startedAt: number;
  platform?: string | null;
  source: MachineUpdatingSource;
};

export type MachineUpdatingVerdict =
  | {
    updating: true;
    targetVersion: string | null;
    startedAt: number;
    takingLonger: boolean;
    source: MachineUpdatingSource;
  }
  | { updating: false };

export type MachineUpdatingInput = {
  nowMs: number;
  /** The machine's platform or runtime arch (`darwin`, `win32-x64`), when known. */
  platform?: string | null;
  /** Whether this computer holds a live link to the machine right now. */
  connected?: boolean;
  /** The version the machine reports while connected. */
  currentVersion?: string | null;
  /** When the machine's current process started (this computer's clock). */
  hostStartedAt?: number | null;
  /** This computer has no network; nothing it cannot reach is "updating". */
  thisComputerOffline?: boolean;
  /** `RemoteRuntimeConnectionStatus.reconnectBlocked`; any value is a manual or blocked disconnect. */
  reconnectBlocked?: string | null;
  /** Machine-link recovery state; `held_elsewhere` means another app holds the link. */
  recovery?: string | null;
  /** `RemoteRuntimeConnectErrorInfo.failure` of the last attempt. */
  errorFailure?: string | null;
  sleepState?: "awake" | "asleep" | null;
  sleepStateAt?: number | null;
  /** The machine's own announcement, live over the link (`hostUpdatingFromHealth`). */
  hostLive?: { targetVersion?: string | null; startedAt: number; platform?: string | null } | null;
  /** The account directory's row for the machine. */
  directory?: {
    updateState?: MachineUpdateAnnouncementState | null;
    updateTargetVersion?: string | null;
    updateStateAt?: number | null;
    platform?: string | null;
    lastSeenAt?: number | null;
  } | null;
  /** An install this computer started on the machine. */
  callerInstall?: { pendingVersion: string | null; startedAtMs: number; downloading: boolean } | null;
};

/**
 * Failures that only say "could not reach it", which an install restart
 * produces. Any other kind (a refused pairing or sign-in, a protocol or host
 * key problem, a link another app holds) ends an "updating" state at once.
 */
export function isMachineUpdateReachabilityFailure(failure: string | null | undefined): boolean {
  return failure == null || failure === "unreachable" || failure === "timeout" || failure === "unknown";
}

function cleanText(value: unknown, maxChars: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maxChars ? trimmed : null;
}

/** A target version as every surface keeps it: trimmed, at most 64 characters, else null. */
export function cleanMachineUpdateTargetVersion(value: unknown): string | null {
  return cleanText(value, MAX_TARGET_VERSION_CHARS);
}

/** The candidate signals, strongest first. Each is still unvalidated. */
function candidateSignals(input: MachineUpdatingInput): MachineUpdatingSignal[] {
  const signals: MachineUpdatingSignal[] = [];
  const { hostLive, directory, callerInstall } = input;
  if (hostLive) {
    signals.push({
      targetVersion: cleanText(hostLive.targetVersion, MAX_TARGET_VERSION_CHARS),
      startedAt: hostLive.startedAt,
      platform: hostLive.platform ?? null,
      source: "host_live",
    });
  }
  if (directory && directory.updateState === "installing" && typeof directory.updateStateAt === "number") {
    const heartbeatAfterInstall = directory.lastSeenAt != null
      && directory.lastSeenAt > directory.updateStateAt + DIRECTORY_STALE_HEARTBEAT_MS;
    if (!heartbeatAfterInstall) {
      signals.push({
        targetVersion: cleanText(directory.updateTargetVersion, MAX_TARGET_VERSION_CHARS),
        startedAt: directory.updateStateAt,
        platform: directory.platform ?? null,
        source: "directory",
      });
    }
  }
  // A download never stops the machine, so it never explains a lost link.
  if (callerInstall && callerInstall.downloading === false) {
    signals.push({
      targetVersion: cleanText(callerInstall.pendingVersion, MAX_TARGET_VERSION_CHARS),
      startedAt: callerInstall.startedAtMs,
      platform: null,
      source: "caller_install",
    });
  }
  return signals;
}

/**
 * Whether the machine should read as "updating" rather than disconnected.
 * Fails closed: anything that says otherwise, or any doubt, is `updating: false`.
 */
export function resolveMachineUpdatingState(input: MachineUpdatingInput): MachineUpdatingVerdict {
  const { nowMs } = input;
  if (!Number.isFinite(nowMs)) return { updating: false };
  if (input.thisComputerOffline === true) return { updating: false };
  if (input.reconnectBlocked != null && input.reconnectBlocked !== "") return { updating: false };
  if (input.recovery === "held_elsewhere") return { updating: false };
  if (!isMachineUpdateReachabilityFailure(input.errorFailure)) return { updating: false };

  for (const signal of candidateSignals(input)) {
    const { startedAt } = signal;
    if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) continue;
    if (startedAt > nowMs + CLOCK_SLACK_MS) continue;
    const platform = signal.platform || input.platform || null;
    const elapsed = Math.max(0, nowMs - startedAt);
    if (elapsed >= machineUpdateDisconnectMaskMs(platform)) continue;

    // Sleep announced after the install started: the machine went to sleep,
    // whatever the install did.
    if (
      input.sleepState === "asleep"
      && typeof input.sleepStateAt === "number"
      && input.sleepStateAt > startedAt
    ) {
      return { updating: false };
    }

    if (input.connected === true) {
      const current = cleanText(input.currentVersion, MAX_TARGET_VERSION_CHARS);
      const target = signal.targetVersion;
      // Back on the new version (on the target's track): the update is done.
      // A Beta -> Stable switch targets a lower semver on Stable, so comparing
      // versions alone would falsely treat the old Beta build as "done".
      if (
        current
        && target
        && updateTrackOfVersion(current) === updateTrackOfVersion(target)
        && compareUpdateVersions(current, target) >= 0
      ) {
        return { updating: false };
      }
      // A process that started after the install, still on the old version:
      // the install aborted and the old app came back.
      if (typeof input.hostStartedAt === "number" && input.hostStartedAt > startedAt) {
        return { updating: false };
      }
    }

    return {
      updating: true,
      targetVersion: signal.targetVersion,
      startedAt,
      takingLonger: elapsed >= machineUpdateSlowThresholdMs(platform),
      source: signal.source,
    };
  }
  return { updating: false };
}

/**
 * The install a host reported in its handshake or status, pinned to this
 * computer's clock. Tolerates older hosts (no field) and malformed values.
 */
export function hostUpdatingFromHealth(
  health: { updating?: SyncHostUpdating | null } | null | undefined,
  nowMs: number,
): RemoteRuntimeHostUpdating | null {
  const updating = health?.updating;
  if (!updating || typeof updating !== "object") return null;
  const startedAgoMs = Number(updating.startedAgoMs);
  if (!Number.isFinite(startedAgoMs) || startedAgoMs < 0) return null;
  if (startedAgoMs >= MAX_MACHINE_UPDATE_DISCONNECT_MASK_MS) return null;
  const platform = cleanText(updating.platform, MAX_PLATFORM_CHARS);
  return {
    targetVersion: cleanText(updating.targetVersion, MAX_TARGET_VERSION_CHARS),
    startedAt: nowMs - startedAgoMs,
    ...(platform ? { platform } : {}),
  };
}

/**
 * What makes two announcements different news. Not the start time: it is
 * recomputed from an age on every push, so it moves without anything changing.
 */
export function hostUpdatingChangeKey(updating: RemoteRuntimeHostUpdating | null | undefined): string | null {
  return updating ? `${updating.targetVersion ?? ""}|${updating.platform ?? ""}` : null;
}

type UpdatingVerdict = Extract<MachineUpdatingVerdict, { updating: true }>;

/** "Updating to 1.2.3…", for a machine row's second line (the row names the machine). */
export function describeMachineUpdatingStatus(verdict: UpdatingVerdict): string {
  const target = verdict.targetVersion ? ` to ${verdict.targetVersion}` : "";
  return verdict.takingLonger ? `Updating${target} (taking longer than usual)…` : `Updating${target}…`;
}

/** "Updating windows…", for a status chip or row. */
export function describeMachineUpdatingShort(machineName: string, verdict: UpdatingVerdict): string {
  return verdict.takingLonger
    ? `Updating ${machineName} (taking longer than usual)…`
    : `Updating ${machineName}…`;
}

/** "windows is updating to 1.2.3 — try again in a moment.", for an error or banner. */
export function describeMachineUpdatingDetail(machineName: string, verdict: UpdatingVerdict): string {
  const target = verdict.targetVersion ? ` to ${verdict.targetVersion}` : "";
  return verdict.takingLonger
    ? `${machineName} is updating${target}, and it is taking longer than usual — try again in a moment.`
    : `${machineName} is updating${target} — try again in a moment.`;
}
