import { describe, expect, it } from "vitest";
import {
  hostUpdatingFromHealth,
  machineUpdateDisconnectMaskMs,
  machineUpdateSlowThresholdMs,
  resolveMachineUpdatingState,
  type MachineUpdatingInput,
} from "./machineUpdating";

const NOW = 1_800_000_000_000;

describe("machine update time limits", () => {
  it.each([
    ["win32", 180_000, 120_000],
    ["windows", 180_000, 120_000],
    ["win32-x64", 180_000, 120_000],
    ["darwin", 90_000, 45_000],
    ["darwin-arm64", 90_000, 45_000],
    ["linux", 90_000, 45_000],
    ["linux-x64", 90_000, 45_000],
    ["freebsd", 150_000, 90_000],
    [null, 150_000, 90_000],
  ])("%s masks for %i ms and is slow after %i ms", (platform, mask, slow) => {
    expect(machineUpdateDisconnectMaskMs(platform)).toBe(mask);
    expect(machineUpdateSlowThresholdMs(platform)).toBe(slow);
  });
});

describe("resolveMachineUpdatingState", () => {
  const hostLive = { targetVersion: "2.0.0", startedAt: NOW - 10_000, platform: "darwin" };
  const directory = {
    updateState: "installing" as const,
    updateTargetVersion: "2.0.1",
    updateStateAt: NOW - 20_000,
    platform: "win32",
    lastSeenAt: NOW - 20_000,
  };
  const callerInstall = { pendingVersion: "2.0.2", startedAtMs: NOW - 5_000, downloading: false };

  it.each<[string, Partial<MachineUpdatingInput>, string | null]>([
    ["a live announcement", { hostLive }, "host_live"],
    ["the live announcement over the directory and the caller", { hostLive, directory, callerInstall }, "host_live"],
    ["the directory over the caller", { directory, callerInstall }, "directory"],
    ["the caller's own install", { callerInstall }, "caller_install"],
    ["the directory after an expired live announcement", { hostLive: { ...hostLive, startedAt: NOW - 90_000 }, directory }, "directory"],
    ["nothing", {}, null],
    ["a download the caller started", { callerInstall: { ...callerInstall, downloading: true } }, null],
    ["a directory row a later heartbeat outlived", { directory: { ...directory, lastSeenAt: directory.updateStateAt + 5_001 } }, null],
    ["a directory row that is not installing", { directory: { ...directory, updateState: null } }, null],
    ["a non-finite start", { hostLive: { ...hostLive, startedAt: Number.NaN } }, null],
    ["a start beyond clock slack", { hostLive: { ...hostLive, startedAt: NOW + 30_001 } }, null],
    ["a start within clock slack", { hostLive: { ...hostLive, startedAt: NOW + 29_000 } }, "host_live"],
    ["a darwin install at its limit", { hostLive: { ...hostLive, startedAt: NOW - 90_000 } }, null],
    ["a win32 install inside its limit", { directory: { ...directory, updateStateAt: NOW - 179_000, lastSeenAt: null } }, "directory"],
    ["a win32 install at its limit", { directory: { ...directory, updateStateAt: NOW - 180_000, lastSeenAt: null } }, null],
    ["an unknown platform at 2.5 minutes", { callerInstall: { ...callerInstall, startedAtMs: NOW - 150_000 } }, null],
    ["an unknown platform before 2.5 minutes", { callerInstall: { ...callerInstall, startedAtMs: NOW - 149_000 } }, "caller_install"],
    ["the input platform when the signal has none", { platform: "linux", callerInstall: { ...callerInstall, startedAtMs: NOW - 95_000 } }, null],
    ["this computer offline", { hostLive, thisComputerOffline: true }, null],
    ["a manual disconnect", { hostLive, reconnectBlocked: "disconnected" }, null],
    ["a link another app holds", { hostLive, recovery: "held_elsewhere" }, null],
    ["an unreachable failure", { hostLive, errorFailure: "unreachable" }, "host_live"],
    ["a timeout failure", { hostLive, errorFailure: "timeout" }, "host_live"],
    ["an unknown failure", { hostLive, errorFailure: "unknown" }, "host_live"],
    ["a pairing failure", { hostLive, errorFailure: "pairing" }, null],
    ["an authentication failure", { hostLive, errorFailure: "authentication" }, null],
    ["an identity failure", { hostLive, errorFailure: "identity" }, null],
    ["a protocol failure", { hostLive, errorFailure: "protocol" }, null],
    ["a host key failure", { hostLive, errorFailure: "host_key" }, null],
    ["a superseded link", { hostLive, errorFailure: "superseded" }, null],
    ["sleep after the install", { hostLive, sleepState: "asleep", sleepStateAt: NOW - 1_000 }, null],
    ["sleep before the install", { hostLive, sleepState: "asleep", sleepStateAt: NOW - 60_000 }, "host_live"],
    ["connected on the target version", { hostLive, connected: true, currentVersion: "2.0.0" }, null],
    ["connected past the target version", { hostLive, connected: true, currentVersion: "2.1.0" }, null],
    ["connected on the old version before the restart", { hostLive, connected: true, currentVersion: "1.9.0", hostStartedAt: NOW - 3_600_000 }, "host_live"],
    ["connected on the old version after a restart (aborted)", { hostLive, connected: true, currentVersion: "1.9.0", hostStartedAt: NOW - 1_000 }, null],
    ["connected on higher-semver Beta switching to Stable", { hostLive: { targetVersion: "1.2.137", startedAt: NOW - 10_000, platform: "darwin" }, connected: true, currentVersion: "1.2.138-beta.28" }, "host_live"],
  ])("%s", (_label, extra, source) => {
    const verdict = resolveMachineUpdatingState({ nowMs: NOW, ...extra });
    expect(verdict.updating ? verdict.source : null).toBe(source);
  });

  it.each([
    ["darwin", 44_000, false],
    ["darwin", 45_000, true],
    ["win32", 119_000, false],
    ["win32", 120_000, true],
  ])("%s at %i ms is taking longer: %s", (platform, elapsed, takingLonger) => {
    const verdict = resolveMachineUpdatingState({
      nowMs: NOW,
      hostLive: { targetVersion: "2.0.0", startedAt: NOW - elapsed, platform },
    });
    expect(verdict).toEqual({ updating: true, targetVersion: "2.0.0", startedAt: NOW - elapsed, takingLonger, source: "host_live" });
  });
});

describe("hostUpdatingFromHealth", () => {
  it.each([
    ["no health", null, null],
    ["an older host", {}, null],
    ["a negative age", { updating: { startedAgoMs: -1 } }, null],
    ["a non-finite age", { updating: { startedAgoMs: Number.POSITIVE_INFINITY } }, null],
    ["an age past the longest limit", { updating: { startedAgoMs: 180_000 } }, null],
    [
      "an install",
      { updating: { startedAgoMs: 4_000, targetVersion: " 2.0.0 ", platform: "win32" } },
      { targetVersion: "2.0.0", startedAt: NOW - 4_000, platform: "win32" },
    ],
    [
      "an install with no version",
      { updating: { startedAgoMs: 0, targetVersion: 42 as unknown as string } },
      { targetVersion: null, startedAt: NOW },
    ],
  ])("reads %s", (_label, health, expected) => {
    expect(hostUpdatingFromHealth(health as Parameters<typeof hostUpdatingFromHealth>[0], NOW)).toEqual(expected);
  });
});
