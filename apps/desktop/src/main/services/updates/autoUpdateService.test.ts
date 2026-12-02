import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { CancellationToken } from "builder-util-runtime";
import { ElectronHttpExecutor } from "electron-updater/out/electronHttpExecutor";
import { DebUpdater } from "electron-updater/out/DebUpdater";
import { createAutoUpdateService } from "./autoUpdateService";
import { checkTrackSwitch } from "./trackSwitchGuard";
import { deferToRunningWindowsInstall, takeWindowsInstallProgressReport, takeWindowsLaunchRequest } from "./windowsInstallProgress";
import { switchUpdaterToNodeTransport } from "./updaterNetRecovery";
import {
  buildGithubReleaseUrl,
  buildReleaseNotesUrl,
  compareUpdateVersions,
} from "./autoUpdateVersions";
import {
  MAC_UPDATE_ARTIFACT_TOO_LARGE_MESSAGE,
  classifyUpdateError,
  downloadedUpdateArchivePresent,
  estimateUpdateRequiredBytes,
  isStaleHandoffError,
} from "./autoUpdateErrors";
import { runUpdateTransaction, UPDATE_TRANSACTION_FAILURE_COPY } from "./updateTransaction";
import { DEFAULT_AUTO_UPDATE_PREFERENCES, type AutoUpdateSnapshot } from "../../../shared/types";
import type { Logger } from "../logging/logger";
import { readGlobalState, writeGlobalState } from "../state/globalState";
import { readSavedUpdateTrack, writeSavedUpdateTrack } from "../../../../../ade-cli/src/services/runtime/updateTrackStore";

const electronAppMock = vi.hoisted(() => ({ isPackaged: false }));
vi.mock("electron", () => ({ app: electronAppMock }));

class FakeAutoUpdater extends EventEmitter {
  logger: Logger | null = null;
  autoDownload = false;
  autoInstallOnAppQuit = true;
  quitAndInstallCalled = false;
  setFeedURL = vi.fn();
  checkForUpdates = vi.fn<[], Promise<unknown>>(async () => null);
  /**
   * The assertions on this spy pin `(isSilent, isForceRunAfter) = (true, true)`,
   * and both halves are load-bearing on Windows — do not relax them to
   * `expect.anything()`.
   *
   * ADE's NSIS target is `oneClick: false`, so app-builder-lib's
   * `installSection.nsh` starts the app from exactly one place:
   * `${if} ${isForceRun} ${andIf} ${Silent}`. With `isSilent: false` there is no
   * `/S`, `${Silent}` is false, and nothing relaunches ADE after the install —
   * which is the bug these flags fixed. `runAfterFinish: false` also compiles
   * out the finish page's run checkbox, so there is no second route.
   */
  quitAndInstall = vi.fn(() => {
    if (this.quitAndInstallCalled) {
      throw new Error("install call ignored");
    }
    this.quitAndInstallCalled = true;
  });
}

function makeLogger(): Logger {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    flushSync: vi.fn(),
  };
}

function makeStatePath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-auto-update-"));
  return path.join(dir, "ade-state.json");
}

function makeUpdaterCacheDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-updater-cache-"));
  fs.writeFileSync(path.join(dir, "update.zip"), "cached update", "utf8");
  fs.mkdirSync(path.join(dir, "pending"));
  fs.writeFileSync(
    path.join(dir, "pending", "ADE-1.2.3-universal-mac.zip"),
    "pending update",
    "utf8",
  );
  return dir;
}

function makeEmptyUpdaterCacheDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ade-updater-cache-"));
}

function plentyOfDisk(): { availableBytes: number; volumePath: string } {
  return {
    availableBytes: 20 * 1024 * 1024 * 1024,
    volumePath: "/System/Volumes/Data",
  };
}

// The release the supersede tests answer the feed with. Every one of them
// needs the same shape, and a drifting `files` entry would silently change
// which preflight the download runs through.
const NEWER_UPDATE = {
  version: "1.2.63",
  files: [{ url: "ADE-1.2.63-mac.zip", size: 100 * 1024 * 1024, sha512: "new" }],
};

function newerUpdateArchivePath(updaterCacheDir: string): string {
  return path.join(updaterCacheDir, "pending", "ADE-1.2.63-universal-mac.zip");
}

// electron-updater emits `update-downloaded` from inside downloadUpdate(), so
// the fake writes the archive and emits before it resolves. A mock that only
// resolves cannot see the supersede path at all.
function downloadsNewerUpdate(
  updater: FakeAutoUpdater,
  updaterCacheDir: string,
): () => Promise<void> {
  const archivePath = newerUpdateArchivePath(updaterCacheDir);
  return async () => {
    fs.mkdirSync(path.dirname(archivePath), { recursive: true });
    fs.writeFileSync(archivePath, "newer update", "utf8");
    updater.emit("update-downloaded", { ...NEWER_UPDATE, downloadedFile: archivePath });
  };
}

type StagedReadyUpdate = {
  service: ReturnType<typeof createAutoUpdateService>;
  updater: FakeAutoUpdater & { downloadUpdate: Mock<[], Promise<unknown>> };
  logger: Logger;
  updaterCacheDir: string;
};

/**
 * Builds a service that already has 1.2.61 downloaded and waiting for a
 * restart, which is the starting state of every "check while staged" test.
 * `downloadUpdate` defaults to a fake that downloads nothing; pass
 * `downloadsNewerUpdate` to cover the supersede path.
 */
function stageReadyUpdate(
  overrides: Partial<Parameters<typeof createAutoUpdateService>[0]> & {
    downloadUpdate?: (
      updater: FakeAutoUpdater,
      updaterCacheDir: string,
    ) => () => Promise<void>;
  } = {},
): StagedReadyUpdate {
  const { downloadUpdate, ...serviceOverrides } = overrides;
  const updaterCacheDir = makeUpdaterCacheDir();
  const logger = makeLogger();
  const updater = new FakeAutoUpdater() as StagedReadyUpdate["updater"];
  updater.downloadUpdate = vi.fn<[], Promise<unknown>>(
    downloadUpdate?.(updater, updaterCacheDir) ?? (async () => undefined),
  );
  const service = createAutoUpdateService({
    logger,
    currentVersion: "1.2.60",
    globalStatePath: makeStatePath(),
    updaterCacheDir,
    getDiskSpace: plentyOfDisk,
    autoCheckEnabled: false,
    autoApplyEnabled: false,
    updater,
    ...serviceOverrides,
  });

  updater.emit("update-available", { version: "1.2.61" });
  updater.emit("update-downloaded", { version: "1.2.61" });
  expect(service.getSnapshot()).toMatchObject({ status: "ready", version: "1.2.61" });

  return { service, updater, logger, updaterCacheDir };
}

function readState(globalStatePath: string): Record<string, unknown> {
  try {
    return JSON.parse(fs.readFileSync(globalStatePath, "utf8"));
  } catch {
    return {};
  }
}

function expectCacheEmpty(updaterCacheDir: string): void {
  expect(fs.readdirSync(updaterCacheDir)).toEqual([]);
}

describe("buildReleaseNotesUrl", () => {
  it("points release notes at the docs changelog route", () => {
    expect(buildReleaseNotesUrl("v1.2.11")).toBe("https://ade-app.dev/docs/changelog/v1.2.11");
    expect(buildReleaseNotesUrl("1.2.11", "https://staging.ade-app.dev/")).toBe("https://staging.ade-app.dev/docs/changelog/v1.2.11");
    expect(buildReleaseNotesUrl(" ", "https://ade-app.dev")).toBeNull();
  });
});

describe("buildGithubReleaseUrl", () => {
  it("points at the upstream GitHub release tag by default and supports an override", () => {
    expect(buildGithubReleaseUrl("1.2.18")).toBe("https://github.com/arul28/DAEX/releases/tag/v1.2.18");
    expect(buildGithubReleaseUrl("v1.2.18")).toBe("https://github.com/arul28/DAEX/releases/tag/v1.2.18");
    expect(buildGithubReleaseUrl("1.2.18", "acme/custom-ade")).toBe(
      "https://github.com/acme/custom-ade/releases/tag/v1.2.18",
    );
    expect(buildGithubReleaseUrl(" ")).toBeNull();
  });
});

describe("auto-update error classification", () => {
  it("classifies read-only filesystem failures as permission errors in each phase", () => {
    const downloadError = new Error("read-only file system") as NodeJS.ErrnoException;
    downloadError.code = "EROFS";
    expect(classifyUpdateError(downloadError, "download")).toEqual({
      kind: "permission",
      phase: "download",
    });
    expect(classifyUpdateError(new Error("Cannot write: read-only file system"), "install")).toEqual({
      kind: "permission",
      phase: "install",
    });
  });

  it("recognizes extraction failures as staging failures", () => {
    const error = new Error("ShipIt could not extract archive: no space left") as NodeJS.ErrnoException;
    error.code = "ENOSPC";
    expect(classifyUpdateError(error, "install")).toEqual({
      kind: "disk_full",
      phase: "staging",
    });
  });

  it("does not recover the oversized-artifact kind from message copy", () => {
    // The preflight passes kind: "artifact_too_large" to setErrorSnapshot, so
    // classification must not depend on the wording of that message -- an edit
    // to the user-facing copy cannot silently reclassify the error. The
    // end-to-end coverage lives in "refuses a macOS update whose archive would
    // crash Squirrel.Mac".
    expect(classifyUpdateError(new Error(MAC_UPDATE_ARTIFACT_TOO_LARGE_MESSAGE), "download")).toEqual({
      kind: "unknown",
      phase: "download",
    });
  });

  it("uses conservative compressed-size defaults", () => {
    expect(estimateUpdateRequiredBytes("download", null)).toBe(1536 * 1024 * 1024);
    expect(estimateUpdateRequiredBytes("install", null)).toBe(3072 * 1024 * 1024);
  });

  it("treats a vanished macOS zip or Windows installer as present only when a nonempty archive remains", () => {
    const emptyDir = makeEmptyUpdaterCacheDir();
    expect(downloadedUpdateArchivePresent(emptyDir)).toBe(false);
    expect(downloadedUpdateArchivePresent(path.join(emptyDir, "missing"))).toBe(false);

    const macDir = makeUpdaterCacheDir();
    expect(downloadedUpdateArchivePresent(macDir)).toBe(true);

    const windowsDir = makeEmptyUpdaterCacheDir();
    fs.writeFileSync(path.join(windowsDir, "ADE Setup 1.2.3.exe"), "nsis installer", "utf8");
    expect(downloadedUpdateArchivePresent(windowsDir)).toBe(true);

    const ymlOnly = makeEmptyUpdaterCacheDir();
    fs.writeFileSync(path.join(ymlOnly, "latest-mac.yml"), "version: 1.2.3", "utf8");
    expect(downloadedUpdateArchivePresent(ymlOnly)).toBe(false);
  });

  it("recognizes Squirrel loopback/pipe failures as a vanished local archive, not a live feed error", () => {
    expect(isStaleHandoffError(new Error("The network connection was lost."))).toBe(true);
    expect(isStaleHandoffError(new Error('Cannot pipe "/tmp/update.zip": ENOENT'))).toBe(true);
    const missing = new Error("no such file or directory") as NodeJS.ErrnoException;
    missing.code = "ENOENT";
    expect(isStaleHandoffError(missing)).toBe(true);
    expect(isStaleHandoffError(new Error("network unavailable"))).toBe(false);
    expect(isStaleHandoffError(new Error("The internet connection appears to be offline"))).toBe(false);
    expect(isStaleHandoffError(new Error("no space left on device"))).toBe(false);
    expect(isStaleHandoffError(new Error("The command is disabled and cannot be executed"))).toBe(false);
  });
});

describe("createAutoUpdateService", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    electronAppMock.isPackaged = false;
    delete process.env.ADE_UPDATE_FEED_URL;
  });

  it("does not schedule startup or periodic update checks when automatic checks are disabled", () => {
    vi.useFakeTimers();
    const updater = new FakeAutoUpdater();
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      startupDelayMs: 5_000,
      periodicCheckMs: 30 * 60_000,
      autoCheckEnabled: false,
      updater,
    });

    vi.advanceTimersByTime(60 * 60_000);

    expect(updater.checkForUpdates).not.toHaveBeenCalled();
    service.dispose();
  });

  it("keeps automatic installation off by default", async () => {
    vi.useFakeTimers();
    const updater = new FakeAutoUpdater();
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      autoCheckEnabled: false,
      autoApplyEnabled: true,
      autoApplyIdleMs: 1_000,
      autoApplyCountdownMs: 1_000,
      getRuntimeActivitySummary: vi.fn(async () => ({ idle: true })),
      updater,
    });

    updater.emit("update-downloaded", { version: "1.2.3" });
    await vi.advanceTimersByTimeAsync(10_000);

    expect(service.getPreferences()).toEqual({
      automaticInstall: false,
      onlyWhenIdle: true,
    });
    expect(service.setPreferences({
      automaticInstall: "yes",
      onlyWhenIdle: 0,
    })).toEqual({
      automaticInstall: false,
      onlyWhenIdle: true,
    });
    expect(service.getSnapshot().autoApplyPending).toBeNull();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    service.dispose();
  });

  // A quit never installs (autoInstallOnAppQuit is off), so the shutdown is the
  // only place that can say a downloaded update was left behind. Without the
  // record, "downloaded, then nothing" reads the same as a crash. Shutdown
  // disposes twice; the install's own quit is not a left-behind update.
  it.each([
    { name: "a plain quit with the update downloaded", installFirst: false, expected: 1 },
    { name: "the install's own quit", installFirst: true, expected: 0 },
  ])("records an uninstalled downloaded update on $name", async ({ installFirst, expected }) => {
    const { service, logger } = stageReadyUpdate();
    if (installFirst) {
      await expect(service.quitAndInstall()).resolves.toBe(true);
      expect(service.getSnapshot().status).toBe("installing");
    }

    service.dispose();
    service.dispose();

    const records = (logger.warn as Mock).mock.calls.filter(
      ([event]) => event === "autoUpdate.quit_with_update_ready",
    );
    expect(records).toHaveLength(expected);
    if (expected > 0) {
      expect(records[0][1]).toMatchObject({ version: "1.2.61", currentVersion: "1.2.60", automaticInstall: false });
      expect(logger.flushSync).toHaveBeenCalled();
    }
  });

  // The quit-install contract across the relaunch: the quit records it, and
  // only the launch that lands that install runs hidden and closes again. A
  // launch the install never reached, a later launch of the same version, and
  // an ordinary Restart and install all open normally.
  it.each([
    { label: "the launch that lands it", relaunchVersion: "1.2.61", closeAfterInstall: true, landed: true },
    { label: "not a launch the install never reached", relaunchVersion: "1.2.60", closeAfterInstall: true, landed: false },
    { label: "not after a Restart and install", relaunchVersion: "1.2.61", closeAfterInstall: false, landed: false },
  ])("a quit-install closes after $label", async ({ relaunchVersion, closeAfterInstall, landed }) => {
    const globalStatePath = makeStatePath();
    const onInstallHandoff = vi.fn(() => null);
    const { service, updater } = stageReadyUpdate({ globalStatePath, autoApplyEnabled: true, onInstallHandoff });
    // Automatic install is off by default, and then a quit never installs.
    expect(service.installOnQuitVersion()).toBeNull();
    service.setPreferences({ automaticInstall: true, onlyWhenIdle: true });
    expect(service.installOnQuitVersion()).toBe("1.2.61");

    await expect(service.quitAndInstall(false, { closeAfterInstall })).resolves.toBe(true);
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
    // The install surface runs for both: on Windows it is the guard against a
    // copy of ADE opened by hand mid-install.
    expect(onInstallHandoff).toHaveBeenCalledWith(expect.objectContaining({ closeAfterInstall }));
    service.dispose();

    const relaunch = () => createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: relaunchVersion,
      globalStatePath,
      updater: new FakeAutoUpdater(),
      autoCheckEnabled: false,
    });
    const landing = relaunch();
    expect(landing.landedQuitInstall() != null).toBe(landed);
    landing.dispose();
    const later = relaunch();
    expect(later.landedQuitInstall()).toBeNull();
    later.dispose();
  });

  it("uses electron-builder app-update.yml as the packaged feed authority", () => {
    const updater = new FakeAutoUpdater();
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      autoCheckEnabled: false,
      updater,
    });

    expect(updater.setFeedURL).not.toHaveBeenCalled();

    service.dispose();
  });

  it("ignores ADE_UPDATE_FEED_URL in packaged builds without replacing app-update.yml", () => {
    electronAppMock.isPackaged = true;
    process.env.ADE_UPDATE_FEED_URL = "https://attacker.example.com/feed";
    const updater = new FakeAutoUpdater();
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      autoCheckEnabled: false,
      updater,
    });

    expect(updater.setFeedURL).not.toHaveBeenCalled();

    service.dispose();
  });

  it("honors ADE_UPDATE_FEED_URL in non-packaged builds", () => {
    electronAppMock.isPackaged = false;
    process.env.ADE_UPDATE_FEED_URL = "https://localhost:9999/feed";
    const updater = new FakeAutoUpdater();
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      autoCheckEnabled: false,
      updater,
    });

    expect(updater.setFeedURL).toHaveBeenCalledWith({
      provider: "generic",
      url: "https://localhost:9999/feed",
    });

    service.dispose();
  });

  it("converts a pending install into a post-install notice on matching relaunch", () => {
    const globalStatePath = makeStatePath();
    const updaterCacheDir = makeUpdaterCacheDir();
    const logger = makeLogger();
    fs.writeFileSync(globalStatePath, JSON.stringify({
      pendingInstallUpdate: {
        fromVersion: "1.2.2",
        targetVersion: "1.2.3",
        releaseNotesUrl: "https://ade-app.dev/changelog/v1.2.3",
        requestedAt: "2026-04-06T15:20:00.000Z",
      },
    }), "utf8");

    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.3",
      globalStatePath,
      updaterCacheDir,
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      now: () => "2026-04-06T15:21:00.000Z",
      updater: new FakeAutoUpdater(),
    });

    expect(service.getSnapshot().recentlyInstalled).toEqual({
      version: "1.2.3",
      installedAt: "2026-04-06T15:21:00.000Z",
      fromVersion: "1.2.2",
      releaseNotesUrl: "https://ade-app.dev/docs/changelog/v1.2.3",
      githubReleaseUrl: "https://github.com/arul28/DAEX/releases/tag/v1.2.3",
    });

    expect(JSON.parse(fs.readFileSync(globalStatePath, "utf8"))).toEqual({
      recentlyInstalledUpdate: {
        version: "1.2.3",
        installedAt: "2026-04-06T15:21:00.000Z",
        fromVersion: "1.2.2",
        releaseNotesUrl: "https://ade-app.dev/docs/changelog/v1.2.3",
        githubReleaseUrl: "https://github.com/arul28/DAEX/releases/tag/v1.2.3",
      },
    });
    expectCacheEmpty(updaterCacheDir);
    expect(logger.info).toHaveBeenCalledWith(
      "autoUpdate.cache_cleaned",
      expect.objectContaining({ reason: "installed", entriesRemoved: 2 }),
    );

    service.dispose();
  });

  it("uses the packaged update repository for post-install GitHub links", () => {
    const globalStatePath = makeStatePath();
    fs.writeFileSync(globalStatePath, JSON.stringify({
      recentlyInstalledUpdate: {
        version: "1.2.3",
        installedAt: "2026-04-06T15:20:00.000Z",
        releaseNotesUrl: "https://ade-app.dev/docs/changelog/v1.2.3",
        githubReleaseUrl: "https://github.com/arul28/DAEX/releases/tag/v1.2.3",
      },
    }), "utf8");

    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.3",
      globalStatePath,
      releaseRepository: "acme/custom-ade",
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      now: () => "2026-04-06T15:21:00.000Z",
      updater: new FakeAutoUpdater(),
    });

    expect(service.getSnapshot().recentlyInstalled?.githubReleaseUrl).toBe(
      "https://github.com/acme/custom-ade/releases/tag/v1.2.3",
    );
    const persisted = readState(globalStatePath) as {
      recentlyInstalledUpdate?: { githubReleaseUrl?: string | null };
    };
    expect(persisted.recentlyInstalledUpdate?.githubReleaseUrl).toBe(
      "https://github.com/acme/custom-ade/releases/tag/v1.2.3",
    );

    service.dispose();
  });

  // The archive is checksum-verified before the update is offered, so one
  // failed handoff does not make it suspect. Re-downloading the whole release
  // on every retry is what made a flaky install cost gigabytes.
  it("keeps the verified download when a requested install relaunches on the old version", () => {
    const globalStatePath = makeStatePath();
    const updaterCacheDir = makeUpdaterCacheDir();
    const logger = makeLogger();
    fs.writeFileSync(globalStatePath, JSON.stringify({
      pendingInstallUpdate: {
        fromVersion: "1.2.2",
        targetVersion: "1.2.3",
        releaseNotesUrl: "https://ade-app.dev/docs/changelog/v1.2.3",
        requestedAt: "2026-04-06T15:20:00.000Z",
      },
    }), "utf8");

    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.2",
      globalStatePath,
      updaterCacheDir,
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      now: () => "2026-04-06T15:21:00.000Z",
      updater: new FakeAutoUpdater(),
    });

    expect(readState(globalStatePath)).toEqual({
      failedInstallAttempts: {
        targetVersion: "1.2.3",
        count: 1,
        lastFailedAt: "2026-04-06T15:21:00.000Z",
      },
    });
    expect(fs.readdirSync(updaterCacheDir).sort()).toEqual(["pending", "update.zip"]);
    expect(logger.error).toHaveBeenCalledWith(
      "autoUpdate.install_did_not_land",
      expect.objectContaining({
        targetVersion: "1.2.3",
        attempt: 1,
        downloadPreserved: true,
      }),
    );

    service.dispose();
  });

  // A retry that landed while an earlier launch had already consumed the
  // pending marker used to keep reporting the failure on the version it named.
  it.each([
    ["the failed version", "1.2.3"],
    ["a newer version", "1.2.4"],
  ])("clears a recorded failure when this launch already runs %s", (_label, currentVersion) => {
    const globalStatePath = makeStatePath();
    const logger = makeLogger();
    fs.writeFileSync(globalStatePath, JSON.stringify({
      failedInstallAttempts: {
        targetVersion: "1.2.3",
        count: 2,
        lastFailedAt: "2026-04-06T15:10:00.000Z",
      },
    }), "utf8");

    const service = createAutoUpdateService({
      logger,
      currentVersion,
      globalStatePath,
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      now: () => "2026-04-06T15:21:00.000Z",
      updater: new FakeAutoUpdater(),
    });

    expect(readState(globalStatePath)).not.toHaveProperty("failedInstallAttempts");
    expect(service.getSnapshot().lastInstallFailed).toBeNull();
    expect(logger.error).not.toHaveBeenCalledWith("autoUpdate.install_did_not_land", expect.anything());

    service.dispose();
  });

  it("clears the cached download after a second failed install of the same version", () => {
    const globalStatePath = makeStatePath();
    const updaterCacheDir = makeUpdaterCacheDir();
    const logger = makeLogger();
    fs.writeFileSync(globalStatePath, JSON.stringify({
      pendingInstallUpdate: {
        fromVersion: "1.2.2",
        targetVersion: "1.2.3",
        releaseNotesUrl: "https://ade-app.dev/docs/changelog/v1.2.3",
        requestedAt: "2026-04-06T15:20:00.000Z",
      },
      failedInstallAttempts: {
        targetVersion: "1.2.3",
        count: 1,
        lastFailedAt: "2026-04-06T15:10:00.000Z",
      },
    }), "utf8");

    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.2",
      globalStatePath,
      updaterCacheDir,
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      now: () => "2026-04-06T15:21:00.000Z",
      updater: new FakeAutoUpdater(),
    });

    expectCacheEmpty(updaterCacheDir);
    expect(logger.info).toHaveBeenCalledWith(
      "autoUpdate.cache_cleaned",
      expect.objectContaining({ reason: "failed_install", entriesRemoved: 2 }),
    );
    expect(logger.error).toHaveBeenCalledWith(
      "autoUpdate.install_did_not_land",
      expect.objectContaining({ attempt: 2, downloadPreserved: false }),
    );

    service.dispose();
  });

  // A staged update used to block discovery of every later release until the
  // app was relaunched: the automatic checks returned early while `ready`, and
  // a manual check recorded the newer version as metadata only. The pill kept
  // offering the older release for hours. Every check now behaves the same way.
  it("ignores a same-version feed answer on the periodic check while an update is staged", async () => {
    vi.useFakeTimers();
    const { service, updater, logger, updaterCacheDir } = stageReadyUpdate({
      startupDelayMs: 60_000,
      periodicCheckMs: 1_000,
      autoCheckEnabled: true,
    });

    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit("checking-for-update");
      updater.emit("update-available", { version: "1.2.61" });
      return { updateInfo: { version: "1.2.61" } };
    });

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(updater.checkForUpdates).toHaveBeenCalled());

    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      version: "1.2.61",
      latestKnownVersion: "1.2.61",
    });
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(fs.readdirSync(updaterCacheDir).sort()).toEqual(["pending", "update.zip"]);
    expect(logger.info).not.toHaveBeenCalledWith(
      "autoUpdate.cache_cleaned",
      expect.objectContaining({ reason: "superseded_ready_update" }),
    );
    expect(logger.info).toHaveBeenCalledWith(
      "autoUpdate.update_available_ignored",
      expect.objectContaining({ version: "1.2.61", reason: "same_ready_version" }),
    );

    service.dispose();
  });

  it("supersedes a staged update with a newer release found by the periodic check", async () => {
    vi.useFakeTimers();
    const { service, updater, logger, updaterCacheDir } = stageReadyUpdate({
      startupDelayMs: 60_000,
      periodicCheckMs: 1_000,
      autoCheckEnabled: true,
      downloadUpdate: downloadsNewerUpdate,
    });

    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit("checking-for-update");
      updater.emit("update-available", NEWER_UPDATE);
      return { updateInfo: NEWER_UPDATE };
    });

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => {
      expect(service.getSnapshot()).toMatchObject({
        status: "ready",
        version: "1.2.63",
        latestKnownVersion: "1.2.63",
      });
    });

    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith(
      "autoUpdate.cache_cleaned",
      expect.objectContaining({ reason: "superseded_ready_update" }),
    );
    expect(fs.readFileSync(newerUpdateArchivePath(updaterCacheDir), "utf8")).toBe("newer update");

    service.dispose();
  });

  it("supersedes a staged update with a newer release found by a user-initiated check", async () => {
    const { service, updater, logger } = stageReadyUpdate({
      downloadUpdate: downloadsNewerUpdate,
    });

    // electron-updater emits these BEFORE checkForUpdates() resolves, so the
    // supersede happens in the update-available handler.
    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit("checking-for-update");
      updater.emit("update-available", NEWER_UPDATE);
      return { updateInfo: NEWER_UPDATE };
    });

    service.checkForUpdates({ userInitiated: true });

    await vi.waitFor(() => {
      expect(service.getSnapshot()).toMatchObject({
        status: "ready",
        version: "1.2.63",
        latestKnownVersion: "1.2.63",
      });
    });
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith(
      "autoUpdate.cache_cleaned",
      expect.objectContaining({ reason: "superseded_ready_update" }),
    );

    service.dispose();
  });

  it("leaves a staged update untouched when the check itself fails", async () => {
    let nowMs = 1_791_397_260_000;
    const { service, updater, logger, updaterCacheDir } = stageReadyUpdate({
      nowMs: () => nowMs,
    });

    // A feed error means "nothing new to report", not "discard the finished
    // download". electron-updater emits `error` and rejects, so cover both.
    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit("checking-for-update");
      updater.emit("error", new Error("net::ERR_INTERNET_DISCONNECTED"));
      throw new Error("net::ERR_INTERNET_DISCONNECTED");
    });

    // The check's own catch owns a Chromium net failure, so await the check
    // rather than the updater call before reading what it logged.
    await service.checkForUpdates();

    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      version: "1.2.61",
      latestKnownVersion: "1.2.61",
      error: null,
      errorDetails: null,
      checkFailure: {
        kind: "network",
        message: "net::ERR_INTERNET_DISCONNECTED",
        at: nowMs,
      },
    });
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(fs.readdirSync(updaterCacheDir).sort()).toEqual(["pending", "update.zip"]);
    expect(logger.info).not.toHaveBeenCalledWith(
      "autoUpdate.cache_cleaned",
      expect.anything(),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      "autoUpdate.ready_check_failed",
      expect.objectContaining({ readyVersion: "1.2.61" }),
    );

    nowMs += 1_000;
    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit("checking-for-update");
      updater.emit("update-available", { version: "1.2.61" });
      return { updateInfo: { version: "1.2.61" } };
    });

    await service.checkForUpdates();

    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      version: "1.2.61",
      lastCheckedAt: nowMs,
      checkFailure: null,
    });
    expect(fs.readdirSync(updaterCacheDir).sort()).toEqual(["pending", "update.zip"]);
    expect(updater.downloadUpdate).not.toHaveBeenCalled();

    service.dispose();
  });

  it("refuses to check the feed while a quit-and-install transaction is running", async () => {
    // The snapshot stays `ready` for the whole transaction, across the
    // `beforeQuitAndInstall` service uninstall, and only flips to `installing`
    // afterwards. A check started in that window would let a strictly newer
    // feed answer supersede and delete the archive the install is one call away
    // from handing to Squirrel/NSIS.
    let releasePrepare!: () => void;
    let signalPrepareStarted!: () => void;
    const prepareStarted = new Promise<void>((resolve) => {
      signalPrepareStarted = resolve;
    });
    const { service, updater, logger, updaterCacheDir } = stageReadyUpdate({
      downloadUpdate: downloadsNewerUpdate,
      beforeQuitAndInstall: () => {
        signalPrepareStarted();
        return new Promise<void>((resolve) => {
          releasePrepare = resolve;
        });
      },
    });
    const cacheBefore = fs.readdirSync(updaterCacheDir).sort();

    const installPromise = service.quitAndInstall();
    await prepareStarted;

    // The pre-install refresh already ran and finished; only the guard can
    // stand between the next check and the staged archive now.
    updater.checkForUpdates.mockClear();
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit("checking-for-update");
      updater.emit("update-available", NEWER_UPDATE);
      return { updateInfo: NEWER_UPDATE };
    });

    service.checkForUpdates();
    service.checkForUpdates({ userInitiated: true });
    await Promise.resolve();
    await Promise.resolve();

    expect(updater.checkForUpdates).not.toHaveBeenCalled();
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(fs.readdirSync(updaterCacheDir).sort()).toEqual(cacheBefore);
    expect(fs.existsSync(newerUpdateArchivePath(updaterCacheDir))).toBe(false);
    expect(logger.info).not.toHaveBeenCalledWith(
      "autoUpdate.cache_cleaned",
      expect.objectContaining({ reason: "superseded_ready_update" }),
    );
    expect(service.getSnapshot()).toMatchObject({ status: "ready", version: "1.2.61" });

    releasePrepare();
    await expect(installPromise).resolves.toBe(true);
    expect(service.getSnapshot()).toMatchObject({ status: "installing", version: "1.2.61" });
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);

    service.dispose();
  });

  it("aborts the install when the check it piggybacks on fails", async () => {
    // The pre-install refresh reuses an in-flight periodic check instead of
    // starting its own. The failure guards must test the refresh first, or the
    // feed error is swallowed as "nothing new" and the install proceeds on a
    // version it never managed to verify.
    const { service, updater, logger, updaterCacheDir } = stageReadyUpdate({
      downloadUpdate: downloadsNewerUpdate,
    });
    const cacheBefore = fs.readdirSync(updaterCacheDir).sort();

    let rejectFeed!: (error: Error) => void;
    updater.checkForUpdates.mockImplementationOnce(() => {
      updater.emit("checking-for-update");
      return new Promise((_resolve, reject) => {
        rejectFeed = reject;
      });
    });

    service.checkForUpdates();
    await vi.waitFor(() => expect(updater.checkForUpdates).toHaveBeenCalledTimes(1));
    const installPromise = service.quitAndInstall();

    const feedError = new Error("net::ERR_INTERNET_DISCONNECTED");
    updater.emit("error", feedError);
    rejectFeed(feedError);

    await expect(installPromise).resolves.toBe(false);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      version: "1.2.61",
      parked: { reason: "refresh_failed" },
    });
    expect(fs.readdirSync(updaterCacheDir).sort()).toEqual(cacheBefore);
    expect(logger.warn).toHaveBeenCalledWith(
      "autoUpdate.refresh_ready_before_install_failed",
      expect.objectContaining({ version: "1.2.61" }),
    );

    service.dispose();
  });

  it("tracks download progress and persists the target version before quit-and-install", async () => {
    const globalStatePath = makeStatePath();
    const updater = new FakeAutoUpdater();
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath,
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      now: () => "2026-04-06T15:21:00.000Z",
      updater,
    });

    updater.emit("update-available", {
      version: "1.2.3",
    });
    updater.emit("download-progress", {
      percent: 62.4,
      bytesPerSecond: 128_000,
      transferred: 6_240_000,
      total: 10_000_000,
    });

    expect(service.getSnapshot()).toMatchObject({
      status: "downloading",
      version: "1.2.3",
      progressPercent: 62.4,
      bytesPerSecond: 128_000,
      transferredBytes: 6_240_000,
      totalBytes: 10_000_000,
      releaseNotesUrl: "https://ade-app.dev/docs/changelog/v1.2.3",
    });

    updater.emit("update-downloaded", {
      version: "1.2.3",
    });

    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      latestKnownVersion: "1.2.3",
      version: "1.2.3",
      progressPercent: 100,
      releaseNotesUrl: "https://ade-app.dev/docs/changelog/v1.2.3",
    });

    await expect(service.quitAndInstall()).resolves.toBe(true);
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);

    expect(readState(globalStatePath)).toEqual({
      pendingInstallUpdate: {
        fromVersion: "1.2.2",
        targetVersion: "1.2.3",
        releaseNotesUrl: "https://ade-app.dev/docs/changelog/v1.2.3",
        requestedAt: "2026-04-06T15:21:00.000Z",
        handoffStep: "quit_started",
      },
      restoreUpdateWorkspaceOnLaunch: true,
    });

    service.dispose();
  });

  it("blocks a download when the updater cache volume has insufficient space", async () => {
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => undefined),
    });
    const updateInfo = {
      version: "1.2.3",
      files: [{ url: "ADE-1.2.3-mac.zip", size: 200 * 1024 * 1024, sha512: "test" }],
    };
    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit("checking-for-update");
      updater.emit("update-available", updateInfo);
      return { updateInfo };
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir: "/Volumes/Test/ADE-updater",
      installTargetPath: "/Applications/ADE.app",
      getDiskSpace: () => ({
        availableBytes: 128 * 1024 * 1024,
        volumePath: "/Volumes/Test",
      }),
      autoCheckEnabled: false,
      updater,
    });

    service.checkForUpdates();

    await vi.waitFor(() => {
      expect(service.getSnapshot()).toMatchObject({
        status: "error",
        currentVersion: "1.2.2",
        version: "1.2.3",
        error: "Not enough space to update DAEX.",
        errorDetails: {
          kind: "insufficient_space",
          phase: "download",
          availableBytes: 128 * 1024 * 1024,
          requiredBytes: 912 * 1024 * 1024,
          volumePath: "/Volumes/Test",
          preservesDownload: false,
        },
      });
    });
    expect(updater.downloadUpdate).not.toHaveBeenCalled();

    service.dispose();
  });

  it("refuses a macOS update whose archive would crash Squirrel.Mac", async () => {
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => undefined),
    });
    const updateInfo = {
      version: "1.2.53",
      files: [{ url: "ADE-1.2.53-arm64.zip", size: 1054 * 1024 * 1024, sha512: "test" }],
    };
    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit("checking-for-update");
      updater.emit("update-available", updateInfo);
      return { updateInfo };
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.52",
      globalStatePath: makeStatePath(),
      updaterCacheDir: "/Volumes/Test/ADE-updater",
      installTargetPath: "/Applications/ADE.app",
      platform: "darwin",
      // Ample space: the refusal must come from the archive size, not capacity.
      getDiskSpace: () => ({
        availableBytes: 500 * 1024 * 1024 * 1024,
        volumePath: "/Volumes/Test",
      }),
      autoCheckEnabled: false,
      updater,
    });

    service.checkForUpdates();

    await vi.waitFor(() => {
      expect(service.getSnapshot()).toMatchObject({
        status: "error",
        version: "1.2.53",
        error: "This update is too large for macOS to install safely.",
        errorDetails: {
          kind: "artifact_too_large",
          phase: "download",
          preservesDownload: false,
        },
      });
    });
    expect(updater.downloadUpdate).not.toHaveBeenCalled();

    service.dispose();
  });

  it("downloads a macOS update that sits inside the archive size budget", async () => {
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => undefined),
    });
    const updateInfo = {
      version: "1.2.53",
      files: [{ url: "ADE-1.2.53-arm64.zip", size: 700 * 1024 * 1024, sha512: "test" }],
    };
    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit("checking-for-update");
      updater.emit("update-available", updateInfo);
      return { updateInfo };
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.52",
      globalStatePath: makeStatePath(),
      updaterCacheDir: "/Volumes/Test/ADE-updater",
      installTargetPath: "/Applications/ADE.app",
      platform: "darwin",
      getDiskSpace: () => ({
        availableBytes: 500 * 1024 * 1024 * 1024,
        volumePath: "/Volumes/Test",
      }),
      autoCheckEnabled: false,
      updater,
    });

    service.checkForUpdates();

    await vi.waitFor(() => {
      expect(updater.downloadUpdate).toHaveBeenCalled();
    });

    service.dispose();
  });

  // Windows streams the installer to disk and runs it as an external process,
  // so nothing buffers it whole and the macOS cliff does not apply.
  it("does not apply the macOS archive size guard on Windows", async () => {
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => undefined),
    });
    const updateInfo = {
      version: "1.2.53",
      files: [{ url: "ADE-1.2.53-win-x64.exe", size: 1054 * 1024 * 1024, sha512: "test" }],
    };
    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit("checking-for-update");
      updater.emit("update-available", updateInfo);
      return { updateInfo };
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.52",
      globalStatePath: makeStatePath(),
      updaterCacheDir: "C:/Users/test/AppData/Local/ade-updater",
      installTargetPath: "C:/Users/test/AppData/Local/Programs/ADE/ADE.exe",
      platform: "win32",
      getDiskSpace: () => ({
        availableBytes: 500 * 1024 * 1024 * 1024,
        volumePath: "C:/",
      }),
      autoCheckEnabled: false,
      updater,
    });

    service.checkForUpdates();

    await vi.waitFor(() => {
      expect(updater.downloadUpdate).toHaveBeenCalled();
    });

    service.dispose();
  });

  // Release metadata is advisory and CI already caps published artifacts, so a
  // manifest without a size must not block every update.
  it("allows a macOS update whose metadata omits the archive size", async () => {
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => undefined),
    });
    const updateInfo = { version: "1.2.53", files: [{ url: "ADE-1.2.53-arm64.zip", sha512: "test" }] };
    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit("checking-for-update");
      updater.emit("update-available", updateInfo);
      return { updateInfo };
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.52",
      globalStatePath: makeStatePath(),
      updaterCacheDir: "/Volumes/Test/ADE-updater",
      installTargetPath: "/Applications/ADE.app",
      platform: "darwin",
      getDiskSpace: () => ({
        availableBytes: 500 * 1024 * 1024 * 1024,
        volumePath: "/Volumes/Test",
      }),
      autoCheckEnabled: false,
      updater,
    });

    service.checkForUpdates();

    await vi.waitFor(() => {
      expect(updater.downloadUpdate).toHaveBeenCalled();
    });

    service.dispose();
  });

  it("preflights the install volume and preserves the verified download when space is low", async () => {
    const updaterCacheDir = makeUpdaterCacheDir();
    const updater = new FakeAutoUpdater();
    const getDiskSpace = vi.fn(() => ({
      availableBytes: 1024 * 1024 * 1024,
      volumePath: "/System/Volumes/Data",
    }));
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      installTargetPath: "/Applications/ADE.app/Contents/MacOS/ADE",
      getDiskSpace,
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", {
      version: "1.2.3",
      files: [{ url: "ADE-1.2.3-mac.zip", size: 300 * 1024 * 1024, sha512: "test" }],
    });

    await expect(service.quitAndInstall()).resolves.toBe(false);

    expect(getDiskSpace).toHaveBeenCalledWith("/Applications/ADE.app/Contents/MacOS/ADE");
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      parked: { reason: "install_preflight_failed" },
    });
    expect(fs.readdirSync(updaterCacheDir).sort()).toEqual(["pending", "update.zip"]);

    service.dispose();
  });

  it("reuses a preserved verified archive after install-space recovery without a download-volume preflight", async () => {
    const updaterCacheDir = makeUpdaterCacheDir();
    const installTargetPath = "/Applications/ADE.app/Contents/MacOS/ADE";
    const updateInfo = {
      version: "1.2.3",
      files: [{ url: "ADE-1.2.3-mac.zip", size: 300 * 1024 * 1024, sha512: "test" }],
    };
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => undefined),
    });
    let installSpaceAvailable = false;
    const getDiskSpace = vi.fn((targetPath: string) => ({
      availableBytes: targetPath === installTargetPath
        ? (installSpaceAvailable ? 4 : 1) * 1024 * 1024 * 1024
        : 64 * 1024 * 1024,
      volumePath: targetPath === installTargetPath ? "/System/Volumes/Data" : "/Volumes/Cache",
    }));
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      installTargetPath,
      getDiskSpace,
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", updateInfo);

    await expect(service.quitAndInstall()).resolves.toBe(false);
    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      version: "1.2.3",
      parked: { reason: "install_preflight_failed" },
    });
    installSpaceAvailable = true;
    await expect(service.quitAndInstall()).resolves.toBe(true);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(getDiskSpace).not.toHaveBeenCalledWith(updaterCacheDir);

    service.dispose();
  });

  it("preserves a verified archive and recovery metadata when its retry check has a transient feed failure", async () => {
    const updaterCacheDir = makeUpdaterCacheDir();
    const updater = new FakeAutoUpdater();
    const updateInfo = {
      version: "1.2.3",
      files: [{ url: "ADE-1.2.3-mac.zip", size: 300 * 1024 * 1024, sha512: "test" }],
    };
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      installTargetPath: "/Applications/ADE.app/Contents/MacOS/ADE",
      getDiskSpace: () => ({
        availableBytes: 1024 * 1024 * 1024,
        volumePath: "/System/Volumes/Data",
      }),
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", updateInfo);

    await expect(service.quitAndInstall()).resolves.toBe(false);
    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      parked: { reason: "install_preflight_failed" },
    });

    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit("checking-for-update");
      const error = new Error("network unavailable");
      updater.emit("error", error);
      throw error;
    });

    await expect(service.quitAndInstall()).resolves.toBe(false);
    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      version: "1.2.3",
      releaseNotesUrl: "https://ade-app.dev/docs/changelog/v1.2.3",
      parked: { reason: "refresh_failed" },
    });
    expect(fs.readdirSync(updaterCacheDir).sort()).toEqual(["pending", "update.zip"]);

    service.dispose();
  });

  it("classifies a synchronous ENOSPC handoff failure and keeps the downloaded update", async () => {
    const updaterCacheDir = makeUpdaterCacheDir();
    const updater = new FakeAutoUpdater();
    updater.quitAndInstall = vi.fn(() => {
      const error = new Error("no space left on device") as NodeJS.ErrnoException;
      error.code = "ENOSPC";
      throw error;
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      getDiskSpace: () => ({
        availableBytes: 20 * 1024 * 1024 * 1024,
        volumePath: "/System/Volumes/Data",
      }),
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });

    await expect(service.quitAndInstall()).resolves.toBe(false);

    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      parked: { reason: "handoff_failed" },
    });
    expect(fs.readdirSync(updaterCacheDir).sort()).toEqual(["pending", "update.zip"]);

    service.dispose();
  });

  it("classifies EDQUOT during download separately from generic updater failures", async () => {
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => undefined),
    });
    const updateInfo = {
      version: "1.2.3",
      files: [{ url: "ADE-1.2.3-mac.zip", size: 100 * 1024 * 1024, sha512: "test" }],
    };
    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit("checking-for-update");
      updater.emit("update-available", updateInfo);
      return { updateInfo };
    });
    updater.downloadUpdate.mockImplementation(async () => {
      const error = new Error("disk quota exceeded") as NodeJS.ErrnoException;
      error.code = "EDQUOT";
      throw error;
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir: "/Volumes/Test/ADE-updater",
      getDiskSpace: () => ({
        availableBytes: 4 * 1024 * 1024 * 1024,
        volumePath: "/Volumes/Test",
      }),
      autoCheckEnabled: false,
      updater,
    });

    service.checkForUpdates();

    await vi.waitFor(() => {
      expect(service.getSnapshot()).toMatchObject({
        status: "error",
        errorDetails: {
          kind: "quota",
          phase: "download",
          preservesDownload: false,
        },
      });
    });

    service.dispose();
  });

  it("retries after space is freed without creating concurrent downloads", async () => {
    let availableBytes = 64 * 1024 * 1024;
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => undefined),
    });
    const updateInfo = {
      version: "1.2.3",
      files: [{ url: "ADE-1.2.3-mac.zip", size: 100 * 1024 * 1024, sha512: "test" }],
    };
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit("checking-for-update");
      updater.emit("update-available", updateInfo);
      return { updateInfo };
    });
    updater.downloadUpdate.mockImplementation(async () => {
      updater.emit("update-downloaded", updateInfo);
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir: "/Volumes/Test/ADE-updater",
      getDiskSpace: () => ({ availableBytes, volumePath: "/Volumes/Test" }),
      autoCheckEnabled: false,
      updater,
    });

    service.checkForUpdates();
    service.checkForUpdates();
    await vi.waitFor(() => expect(service.getSnapshot().status).toBe("error"));
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(updater.downloadUpdate).not.toHaveBeenCalled();

    availableBytes = 4 * 1024 * 1024 * 1024;
    service.checkForUpdates();
    service.checkForUpdates();
    await vi.waitFor(() => expect(service.getSnapshot().status).toBe("ready"));
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);

    service.dispose();
  });

  it("refreshes a stale ready update before installing so the target is the newest version", async () => {
    const globalStatePath = makeStatePath();
    const updaterCacheDir = makeUpdaterCacheDir();
    const logger = makeLogger();
    const updater = new FakeAutoUpdater();
    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.2",
      globalStatePath,
      updaterCacheDir,
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      now: () => "2026-04-06T15:21:00.000Z",
      updater,
    });

    updater.emit("update-downloaded", {
      version: "1.2.3",
    });
    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      version: "1.2.3",
    });

    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit("update-available", {
        version: "1.2.4",
      });
      return {
        downloadPromise: Promise.resolve().then(() => {
          updater.emit("update-downloaded", {
            version: "1.2.4",
          });
        }),
      };
    });

    await expect(service.quitAndInstall()).resolves.toBe(true);

    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
    expect(readState(globalStatePath)).toEqual({
      pendingInstallUpdate: {
        fromVersion: "1.2.2",
        targetVersion: "1.2.4",
        releaseNotesUrl: "https://ade-app.dev/docs/changelog/v1.2.4",
        requestedAt: "2026-04-06T15:21:00.000Z",
        handoffStep: "quit_started",
      },
      restoreUpdateWorkspaceOnLaunch: true,
    });
    expect(service.getSnapshot()).toMatchObject({
      status: "installing",
      version: "1.2.4",
    });
    expect(fs.readdirSync(updaterCacheDir).sort()).toEqual(["pending", "update.zip"]);
    expect(logger.info).not.toHaveBeenCalledWith(
      "autoUpdate.cache_cleaned",
      expect.objectContaining({ reason: "superseded_ready_update" }),
    );

    service.dispose();
  });

  it("allows a newer update download to outlive the install watchdog before starting handoff", async () => {
    vi.useFakeTimers();
    let finishDownload!: () => void;
    const downloadGate = new Promise<void>((resolve) => {
      finishDownload = resolve;
    });
    const newerUpdate = {
      version: "1.2.4",
      files: [{ url: "ADE-1.2.4-mac.zip", size: 100 * 1024 * 1024, sha512: "test" }],
    };
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => undefined),
    });
    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit("checking-for-update");
      updater.emit("update-available", newerUpdate);
      return { updateInfo: newerUpdate };
    });
    updater.downloadUpdate.mockImplementationOnce(async () => {
      await downloadGate;
      updater.emit("update-downloaded", newerUpdate);
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      installWatchdogMs: 1_000,
      getDiskSpace: () => ({
        availableBytes: 20 * 1024 * 1024 * 1024,
        volumePath: "/System/Volumes/Data",
      }),
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });

    const installPromise = service.quitAndInstall();
    await vi.waitFor(() => expect(updater.downloadUpdate).toHaveBeenCalledTimes(1));

    await vi.advanceTimersByTimeAsync(1_000);

    expect(service.getSnapshot()).toMatchObject({
      status: "downloading",
      version: "1.2.4",
    });
    expect(updater.quitAndInstall).not.toHaveBeenCalled();

    finishDownload();
    await expect(installPromise).resolves.toBe(true);
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
    expect(service.getSnapshot()).toMatchObject({
      status: "installing",
      version: "1.2.4",
    });

    service.dispose();
  });

  // A check that fails inside Chromium's net stack is told apart from a real
  // outage by asking Node for the channel file. Only a real channel file means
  // the updater's own session is the broken part.
  it.each([
    { name: "a real channel file", respond: () => new Response("version: 1.2.93\nfiles: []\n", { status: 200 }), kind: "network_stuck" },
    { name: "a captive portal page", respond: () => new Response("<html>Sign in to Wi-Fi</html>", { status: 200 }), kind: "network" },
    { name: "a missing feed", respond: () => new Response("Not Found", { status: 404 }), kind: "network" },
    { name: "no answer at all", respond: () => { throw new TypeError("fetch failed"); }, kind: "network" },
  ])("classifies a net::ERR_FAILED check when Node's probe gets $name", async ({ respond, kind }) => {
    const fetchMock = vi.fn(async () => respond());
    vi.stubGlobal("fetch", fetchMock);
    try {
      const updater = Object.assign(new FakeAutoUpdater(), { httpExecutor: { cachedSession: null } });
      // electron-updater announces the check, then Chromium fails it at once.
      updater.checkForUpdates.mockImplementation(async () => {
        updater.emit("checking-for-update");
        throw new Error("net::ERR_FAILED");
      });
      const service = createAutoUpdateService({
        logger: makeLogger(),
        currentVersion: "1.2.92",
        globalStatePath: makeStatePath(),
        updaterCacheDir: makeEmptyUpdaterCacheDir(),
        autoCheckEnabled: false,
        platform: "darwin",
        updater,
      });

      await service.checkForUpdates({ userInitiated: true });

      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringMatching(/\/latest-mac\.yml$/),
        expect.anything(),
      );
      expect(service.getSnapshot()).toMatchObject({
        status: "error",
        errorDetails: { kind, phase: "check" },
      });
      service.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("falls back to Node when Chromium recovery is unavailable, then keeps later checks on Node", async () => {
    const requests: string[] = [];
    const server = http.createServer((request, response) => {
      requests.push(request.url ?? "");
      response.end("version: 1.2.93\nfiles: []\n");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    expect(address && typeof address === "object").toBe(true);
    if (!address || typeof address === "string") throw new Error("update test server did not bind");

    const fetchMock = vi.fn(async () => new Response("version: 1.2.93\nfiles: []\n", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const httpExecutor = {
      cachedSession: null as unknown,
      createRequest: vi.fn((
        _options: http.RequestOptions,
        _callback: (response: http.IncomingMessage) => void,
      ): http.ClientRequest => { throw new Error("Chromium transport was used"); }),
      addRedirectHandlers: vi.fn(),
    };
    const updater = Object.assign(new FakeAutoUpdater(), { httpExecutor });
    const logger = makeLogger();
    let checkAttempt = 0;
    updater.checkForUpdates.mockImplementation(async () => {
      checkAttempt += 1;
      updater.emit("checking-for-update");
      if (checkAttempt === 1) throw new Error("net::ERR_FAILED");
      await new Promise<void>((resolve, reject) => {
        const request = httpExecutor.createRequest({
          protocol: "http:",
          hostname: "127.0.0.1",
          port: address.port,
          path: checkAttempt === 2 ? "/recovered-check" : "/later-check",
          method: "GET",
        }, (response: http.IncomingMessage) => {
          response.resume();
          response.on("end", resolve);
          response.on("error", reject);
        });
        request.on("error", reject);
        request.end();
      });
      updater.emit("update-not-available", { version: "1.2.93" });
      return { updateInfo: { version: "1.2.93" } };
    });

    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.92",
      globalStatePath: makeStatePath(),
      updaterCacheDir: makeEmptyUpdaterCacheDir(),
      autoCheckEnabled: false,
      platform: "darwin",
      updater,
    });

    try {
      await service.checkForUpdates({ userInitiated: true });

      expect(service.getSnapshot()).toMatchObject({ status: "idle", latestKnownVersion: "1.2.93" });
      expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/latest-mac\.yml$/), expect.anything());
      expect(logger.info).toHaveBeenCalledWith(
        "autoUpdate.net_wedge_recovered",
        expect.objectContaining({ transport: "node" }),
      );
      expect(logger.warn).toHaveBeenCalledWith(
        "autoUpdate.net_fresh_session_failed",
        expect.objectContaining({ reason: "session_unavailable" }),
      );

      await service.checkForUpdates();

      expect(service.getSnapshot()).toMatchObject({ status: "idle", latestKnownVersion: "1.2.93" });
      expect(updater.checkForUpdates).toHaveBeenCalledTimes(3);
      expect(requests).toEqual(["/recovered-check", "/later-check"]);
    } finally {
      service.dispose();
      vi.unstubAllGlobals();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("downloads a redirected artifact through Node after switching the updater transport", async () => {
    const requests: string[] = [];
    const server = http.createServer((request, response) => {
      requests.push(request.url ?? "");
      if (request.url === "/redirect") {
        response.writeHead(302, { location: "/artifact" });
        response.end();
        return;
      }
      response.end("verified update bytes");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    expect(address && typeof address === "object").toBe(true);
    if (!address || typeof address === "string") throw new Error("update test server did not bind");
    const destination = path.join(os.tmpdir(), `ade-node-update-${process.pid}-${Date.now()}.zip`);
    const executor = new ElectronHttpExecutor();

    try {
      expect(switchUpdaterToNodeTransport({ httpExecutor: executor })).toBe(true);

      await executor.download(new URL(`http://127.0.0.1:${address.port}/redirect`), destination, {
        cancellationToken: new CancellationToken(),
      });

      expect(fs.readFileSync(destination, "utf8")).toBe("verified update bytes");
      expect(requests).toEqual(["/redirect", "/artifact"]);
    } finally {
      fs.rmSync(destination, { force: true });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("does not install a ready update when latest-version verification fails", async () => {
    const globalStatePath = makeStatePath();
    const updaterCacheDir = makeUpdaterCacheDir();
    const logger = makeLogger();
    const updater = new FakeAutoUpdater();
    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.2",
      globalStatePath,
      updaterCacheDir,
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      updater,
    });

    updater.emit("update-downloaded", {
      version: "1.2.3",
    });
    updater.checkForUpdates.mockRejectedValueOnce(new Error("network unavailable"));

    await expect(service.quitAndInstall()).resolves.toBe(false);

    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(readState(globalStatePath)).toEqual({});
    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      parked: { reason: "refresh_failed" },
    });
    expect(fs.readdirSync(updaterCacheDir).sort()).toEqual(["pending", "update.zip"]);
    expect(logger.warn).toHaveBeenCalledWith(
      "autoUpdate.refresh_ready_before_install_failed",
      expect.objectContaining({
        version: "1.2.3",
        message: "network unavailable",
      }),
    );

    service.dispose();
  });

  it("classifies ENOSPC while refreshing to a newer release as a download failure", async () => {
    const updaterCacheDir = makeUpdaterCacheDir();
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => undefined),
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      getDiskSpace: () => ({
        availableBytes: 20 * 1024 * 1024 * 1024,
        volumePath: "/System/Volumes/Data",
      }),
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });
    const newerUpdate = {
      version: "1.2.4",
      files: [{ url: "ADE-1.2.4-mac.zip", size: 100 * 1024 * 1024, sha512: "test" }],
    };
    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit("checking-for-update");
      updater.emit("update-available", newerUpdate);
      return { updateInfo: newerUpdate };
    });
    updater.downloadUpdate.mockImplementationOnce(async () => {
      const error = new Error("no space left on device") as NodeJS.ErrnoException;
      error.code = "ENOSPC";
      throw error;
    });

    await expect(service.quitAndInstall()).resolves.toBe(false);

    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      version: "1.2.3",
      latestKnownVersion: "1.2.4",
      parked: { reason: "refresh_failed" },
    });
    expect(fs.readdirSync(updaterCacheDir).sort()).toEqual(["pending", "update.zip"]);

    service.dispose();
  });

  it("uses the conservative default when a newer release omits archive size", async () => {
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => undefined),
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir: "/Volumes/Test/ADE-updater",
      getDiskSpace: () => ({
        availableBytes: 1024 * 1024 * 1024,
        volumePath: "/Volumes/Test",
      }),
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", {
      version: "1.2.3",
      files: [{ url: "ADE-1.2.3-mac.zip", size: 100 * 1024 * 1024, sha512: "old" }],
    });
    const newerUpdateWithoutSize = {
      version: "1.2.4",
      files: [{ url: "ADE-1.2.4-mac.zip", sha512: "new" }],
    };
    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit("checking-for-update");
      updater.emit("update-available", newerUpdateWithoutSize);
      return { updateInfo: newerUpdateWithoutSize };
    });

    await expect(service.quitAndInstall()).resolves.toBe(false);

    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      version: "1.2.3",
      latestKnownVersion: "1.2.4",
      parked: { reason: "refresh_failed" },
    });

    service.dispose();
  });

  it("does not replace a ready update or its size estimate with an older downloaded event", async () => {
    const globalStatePath = makeStatePath();
    const updater = new FakeAutoUpdater();
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath,
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      getDiskSpace: () => ({
        availableBytes: 1024 * 1024 * 1024,
        volumePath: "/System/Volumes/Data",
      }),
      updater,
    });

    updater.emit("update-downloaded", {
      version: "1.2.4",
      files: [{ url: "ADE-1.2.4-mac.zip", size: 300 * 1024 * 1024, sha512: "new" }],
    });
    updater.emit("update-available", {
      version: "1.2.3",
      files: [{ url: "ADE-1.2.3-mac.zip", size: 10 * 1024 * 1024, sha512: "old" }],
    });
    updater.emit("download-progress", {
      percent: 25,
      bytesPerSecond: 128_000,
      transferred: 2_500_000,
      total: 10_000_000,
    });
    updater.emit("update-downloaded", {
      version: "1.2.3",
      files: [{ url: "ADE-1.2.3-mac.zip", size: 10 * 1024 * 1024, sha512: "old" }],
    });

    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      version: "1.2.4",
      releaseNotesUrl: "https://ade-app.dev/docs/changelog/v1.2.4",
    });

    await expect(service.quitAndInstall()).resolves.toBe(false);
    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      version: "1.2.4",
      parked: { reason: "install_preflight_failed" },
    });
    expect(updater.quitAndInstall).not.toHaveBeenCalled();

    service.dispose();
  });

  it("cleans stale updater cache when no update is available", () => {
    const globalStatePath = makeStatePath();
    const updaterCacheDir = makeUpdaterCacheDir();
    const logger = makeLogger();
    const updater = new FakeAutoUpdater();
    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.3",
      globalStatePath,
      updaterCacheDir,
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      updater,
    });

    updater.emit("update-not-available", {
      version: "1.2.3",
    });

    expectCacheEmpty(updaterCacheDir);
    expect(logger.info).toHaveBeenCalledWith(
      "autoUpdate.cache_cleaned",
      expect.objectContaining({ reason: "not_available", entriesRemoved: 2 }),
    );

    service.dispose();
  });

  it("rolls back pending install state when quit-and-install fails synchronously", async () => {
    const globalStatePath = makeStatePath();
    const updaterCacheDir = makeUpdaterCacheDir();
    const logger = makeLogger();
    const updater = new FakeAutoUpdater();
    updater.quitAndInstall = vi.fn(() => {
      throw new Error("The command is disabled and cannot be executed");
    });
    const cancelHandoff = vi.fn();
    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.2",
      globalStatePath,
      updaterCacheDir,
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      now: () => "2026-04-06T15:21:00.000Z",
      updater,
      onInstallHandoff: () => cancelHandoff,
    });

    updater.emit("update-downloaded", {
      version: "1.2.3",
    });

    await expect(service.quitAndInstall()).resolves.toBe(false);
    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      parked: { reason: "handoff_failed" },
    });
    // ADE stays open, so the update window it started must go away.
    expect(cancelHandoff).toHaveBeenCalledTimes(1);
    expect(readState(globalStatePath)).toEqual({});
    expect(fs.readdirSync(updaterCacheDir).sort()).toEqual(["pending", "update.zip"]);
    expect(logger.warn).toHaveBeenCalledWith(
      "autoUpdate.quit_and_install_failed",
      expect.objectContaining({
        version: "1.2.3",
        message: "The command is disabled and cannot be executed",
      }),
    );

    service.dispose();
  });

  it("cooperatively stops an owned runtime after preparation and before updater handoff", async () => {
    const globalStatePath = makeStatePath();
    const updaterCacheDir = makeUpdaterCacheDir();
    const logger = makeLogger();
    const updater = new FakeAutoUpdater();
    const order: string[] = [];
    const beforeQuitAndInstall = vi.fn(async () => {
      order.push("prepare");
    });
    const stopOwnedRuntimeCooperatively = vi.fn(async () => {
      order.push("stop-owned-runtime");
    });
    updater.quitAndInstall.mockImplementation(() => {
      order.push("quit-and-install");
    });
    const cancelHandoff = vi.fn();
    const onInstallHandoff = vi.fn(() => cancelHandoff);
    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.2",
      globalStatePath,
      updaterCacheDir,
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      now: () => "2026-04-06T15:21:00.000Z",
      updater,
      platform: "win32",
      beforeQuitAndInstall,
      stopOwnedRuntimeCooperatively,
      onInstallHandoff,
    });

    updater.emit("update-downloaded", {
      version: "1.2.3",
    });

    await expect(service.quitAndInstall()).resolves.toBe(true);
    expect(beforeQuitAndInstall).toHaveBeenCalledTimes(1);
    expect(stopOwnedRuntimeCooperatively).toHaveBeenCalledWith({ closeAdmission: false });
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
    expect(order).toEqual(["prepare", "stop-owned-runtime", "quit-and-install"]);
    expect(beforeQuitAndInstall.mock.invocationCallOrder[0]).toBeLessThan(
      updater.quitAndInstall.mock.invocationCallOrder[0],
    );
    expect(stopOwnedRuntimeCooperatively.mock.invocationCallOrder[0]).toBeLessThan(
      updater.quitAndInstall.mock.invocationCallOrder[0],
    );
    expect(logger.info).toHaveBeenCalledWith(
      "autoUpdate.owned_runtime_stop_before_quit_done",
      { version: "1.2.3" },
    );
    // The update window has to be up before ADE quits into the installer, and
    // a handoff that went through leaves it running.
    expect(onInstallHandoff).toHaveBeenCalledTimes(1);
    expect(onInstallHandoff).toHaveBeenCalledWith(expect.objectContaining({ version: "1.2.3" }));
    expect(onInstallHandoff.mock.invocationCallOrder[0]).toBeLessThan(
      updater.quitAndInstall.mock.invocationCallOrder[0],
    );
    expect(cancelHandoff).not.toHaveBeenCalled();
    expect(readState(globalStatePath)).toMatchObject({
      pendingInstallUpdate: {
        targetVersion: "1.2.3",
      },
    });

    service.dispose();
  });

  it("aborts install when pre-install cleanup fails", async () => {
    const globalStatePath = makeStatePath();
    const updaterCacheDir = makeUpdaterCacheDir();
    const logger = makeLogger();
    const updater = new FakeAutoUpdater();
    const rollbackQuitAndInstall = vi.fn(async () => {});
    const beforeQuitAndInstall = vi.fn(async () => {
      throw new Error("Could not stop ADE service");
    });
    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.2",
      globalStatePath,
      updaterCacheDir,
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      updater,
      beforeQuitAndInstall,
      rollbackQuitAndInstall,
    });

    updater.emit("update-downloaded", {
      version: "1.2.3",
    });

    await expect(service.quitAndInstall()).resolves.toBe(false);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(readState(globalStatePath)).toEqual({});
    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      version: "1.2.3",
      parked: {
        reason: "prepare_failed",
        at: expect.any(Number),
      },
    });
    expect(rollbackQuitAndInstall).toHaveBeenCalledWith("prepare_failed");
    expect(logger.warn).toHaveBeenCalledWith(
      "autoUpdate.prepare_quit_and_install_failed",
      expect.objectContaining({
        version: "1.2.3",
        message: "Could not stop ADE service",
      }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      "autoUpdate.install_aborted",
      expect.objectContaining({ reason: "prepare_failed", version: "1.2.3" }),
    );

    service.dispose();
  });

  it("rolls back pending install state when an async install error arrives", async () => {
    const globalStatePath = makeStatePath();
    const updaterCacheDir = makeUpdaterCacheDir();
    const logger = makeLogger();
    const updater = new FakeAutoUpdater();
    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.2",
      globalStatePath,
      updaterCacheDir,
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      now: () => "2026-04-06T15:21:00.000Z",
      updater,
    });

    updater.emit("update-downloaded", {
      version: "1.2.3",
    });

    await expect(service.quitAndInstall()).resolves.toBe(true);
    expect(readState(globalStatePath)).toMatchObject({
      pendingInstallUpdate: {
        targetVersion: "1.2.3",
      },
    });

    updater.emit("error", new Error("installer failed after launch"));

    await vi.waitFor(() => {
      expect(service.getSnapshot()).toMatchObject({
        status: "ready",
        parked: { reason: "handoff_failed" },
      });
    });
    expect(readState(globalStatePath)).toEqual({});
    expect(fs.readdirSync(updaterCacheDir).sort()).toEqual(["pending", "update.zip"]);

    service.dispose();
  });

  it("re-downloads a vanished archive before uninstalling the runtime for native handoff", async () => {
    const updaterCacheDir = makeEmptyUpdaterCacheDir();
    const downloadedFile = path.join(updaterCacheDir, "update.zip");
    const beforeQuitAndInstall = vi.fn(async () => {});
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => {
        fs.writeFileSync(downloadedFile, "restored zip", "utf8");
        updater.emit("update-downloaded", {
          version: "1.2.3",
          downloadedFile,
        });
      }),
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      getDiskSpace: plentyOfDisk,
      autoCheckEnabled: false,
      beforeQuitAndInstall,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });

    await expect(service.quitAndInstall()).resolves.toBe(true);

    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(beforeQuitAndInstall).toHaveBeenCalledTimes(1);
    expect(updater.downloadUpdate.mock.invocationCallOrder[0]).toBeLessThan(
      beforeQuitAndInstall.mock.invocationCallOrder[0],
    );
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
    expect(fs.readFileSync(downloadedFile, "utf8")).toBe("restored zip");

    service.dispose();
  });

  it("does not uninstall the runtime when a vanished archive cannot be restored", async () => {
    const updaterCacheDir = makeEmptyUpdaterCacheDir();
    const beforeQuitAndInstall = vi.fn(async () => {});
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => {
        throw new Error("The network connection was lost.");
      }),
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      getDiskSpace: plentyOfDisk,
      autoCheckEnabled: false,
      beforeQuitAndInstall,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });

    await expect(service.quitAndInstall()).resolves.toBe(false);

    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(beforeQuitAndInstall).not.toHaveBeenCalled();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      version: "1.2.3",
      parked: { reason: "refresh_failed" },
    });

    service.dispose();
  });

  it("trusts electron-updater's downloadedFile even when ADE's cache directory is empty", async () => {
    const updaterCacheDir = makeEmptyUpdaterCacheDir();
    const stagedFile = path.join(os.tmpdir(), `ade-downloaded-${Date.now()}.zip`);
    fs.writeFileSync(stagedFile, "electron-updater pending zip", "utf8");
    const updater = new FakeAutoUpdater();
    const beforeQuitAndInstall = vi.fn(async () => {});
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      getDiskSpace: plentyOfDisk,
      autoCheckEnabled: false,
      beforeQuitAndInstall,
      updater,
    });
    updater.emit("update-downloaded", {
      version: "1.2.3",
      downloadedFile: stagedFile,
    });

    await expect(service.quitAndInstall()).resolves.toBe(true);

    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
    expect(beforeQuitAndInstall).toHaveBeenCalledTimes(1);
    fs.unlinkSync(stagedFile);

    service.dispose();
  });

  it("does not treat leftover differential update.zip as the Squirrel payload", async () => {
    const updaterCacheDir = makeEmptyUpdaterCacheDir();
    fs.writeFileSync(path.join(updaterCacheDir, "update.zip"), "differential cache copy", "utf8");
    const missingPending = path.join(updaterCacheDir, "pending", "ADE-1.2.3-mac.zip");
    fs.mkdirSync(path.dirname(missingPending), { recursive: true });
    const restoredPending = missingPending;
    const beforeQuitAndInstall = vi.fn(async () => {});
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => {
        fs.mkdirSync(path.dirname(restoredPending), { recursive: true });
        fs.writeFileSync(restoredPending, "pending zip", "utf8");
        updater.emit("update-downloaded", {
          version: "1.2.3",
          downloadedFile: restoredPending,
        });
      }),
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      getDiskSpace: plentyOfDisk,
      autoCheckEnabled: false,
      beforeQuitAndInstall,
      updater,
    });
    updater.emit("update-downloaded", {
      version: "1.2.3",
      downloadedFile: missingPending,
    });

    await expect(service.quitAndInstall()).resolves.toBe(true);

    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(beforeQuitAndInstall).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(restoredPending, "utf8")).toBe("pending zip");

    service.dispose();
  });

  it("re-downloads a vanished staged archive on the periodic ready check", async () => {
    vi.useFakeTimers();
    const updaterCacheDir = makeEmptyUpdaterCacheDir();
    const downloadedFile = path.join(updaterCacheDir, "update.zip");
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => {
        fs.writeFileSync(downloadedFile, "periodic restore", "utf8");
        updater.emit("update-downloaded", {
          version: "1.2.3",
          downloadedFile,
        });
      }),
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      getDiskSpace: plentyOfDisk,
      startupDelayMs: 60_000,
      periodicCheckMs: 1_000,
      autoCheckEnabled: true,
      autoApplyEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });
    expect(service.getSnapshot().status).toBe("ready");

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(updater.downloadUpdate).toHaveBeenCalledTimes(1));
    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      version: "1.2.3",
    });
    expect(fs.readFileSync(downloadedFile, "utf8")).toBe("periodic restore");
    expect(updater.checkForUpdates).not.toHaveBeenCalled();

    service.dispose();
  });

  it("recovers a Squirrel network-lost handoff by re-downloading once and retrying native install", async () => {
    const updaterCacheDir = makeUpdaterCacheDir();
    const globalStatePath = makeStatePath();
    const rollbackQuitAndInstall = vi.fn(async () => {});
    const chatAtWork = { sessionId: "chat-at-work", title: "Chat", projectName: "Project", projectRoot: "/p" };
    // The first prepare stops the brain and lists the chat; by the retry the
    // brain is gone, so a fresh list is empty and the first one must carry.
    const beforeQuitAndInstall = vi.fn(async () => {})
      .mockResolvedValueOnce([chatAtWork] as never)
      .mockResolvedValue([] as never);
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => {
        fs.writeFileSync(path.join(updaterCacheDir, "update.zip"), "loopback restored", "utf8");
        updater.emit("update-downloaded", {
          version: "1.2.3",
          downloadedFile: path.join(updaterCacheDir, "update.zip"),
        });
      }),
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath,
      updaterCacheDir,
      getDiskSpace: plentyOfDisk,
      autoCheckEnabled: false,
      beforeQuitAndInstall,
      rollbackQuitAndInstall,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });

    await expect(service.quitAndInstall(true, { requestedRemotely: true })).resolves.toBe(true);
    expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);

    updater.emit("error", new Error("The network connection was lost."));

    await vi.waitFor(() => expect(updater.downloadUpdate).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledTimes(2));
    expect(rollbackQuitAndInstall).toHaveBeenCalledWith("handoff_stale_archive");
    expect(beforeQuitAndInstall).toHaveBeenCalledTimes(2);
    // The retry is the same request: continue the chats, from the same machine.
    expect(beforeQuitAndInstall).toHaveBeenLastCalledWith(true, { closeAfterInstall: false });
    expect(readState(globalStatePath).pendingInstallUpdate).toMatchObject({
      requestedRemotely: true,
      resumedChats: [chatAtWork],
    });
    expect(service.getSnapshot()).toMatchObject({
      status: "installing",
      version: "1.2.3",
      parked: null,
    });

    service.dispose();
  });

  it("parks after one stale-handoff recovery still fails native install", async () => {
    const updaterCacheDir = makeUpdaterCacheDir();
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => {
        fs.writeFileSync(path.join(updaterCacheDir, "update.zip"), "still gone", "utf8");
        updater.emit("update-downloaded", {
          version: "1.2.3",
          downloadedFile: path.join(updaterCacheDir, "update.zip"),
        });
      }),
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      getDiskSpace: plentyOfDisk,
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });

    await expect(service.quitAndInstall()).resolves.toBe(true);
    updater.emit("error", new Error("The network connection was lost."));
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledTimes(2));

    updater.emit("error", new Error("The network connection was lost."));
    await vi.waitFor(() => {
      expect(service.getSnapshot()).toMatchObject({
        status: "ready",
        parked: { reason: "handoff_failed" },
      });
    });
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);

    service.dispose();
  });

  it("rebinds Squirrel without wiping a still-present archive on stale-handoff recovery", async () => {
    const updaterCacheDir = makeUpdaterCacheDir();
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => {
        expect(fs.readdirSync(updaterCacheDir).sort()).toEqual(["pending", "update.zip"]);
        updater.emit("update-downloaded", {
          version: "1.2.3",
          downloadedFile: path.join(updaterCacheDir, "pending", "ADE-1.2.3-universal-mac.zip"),
        });
      }),
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      getDiskSpace: plentyOfDisk,
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });
    await expect(service.quitAndInstall()).resolves.toBe(true);
    updater.emit("error", new Error("The network connection was lost."));
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledTimes(2));
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);

    service.dispose();
  });

  it("ignores a second native error while stale-handoff recovery is in flight", async () => {
    const updaterCacheDir = makeUpdaterCacheDir();
    let releaseRollback!: () => void;
    const rollbackGate = new Promise<void>((resolve) => {
      releaseRollback = resolve;
    });
    const rollbackQuitAndInstall = vi.fn(async () => {
      await rollbackGate;
    });
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => {
        fs.writeFileSync(path.join(updaterCacheDir, "update.zip"), "rebound", "utf8");
        updater.emit("update-downloaded", {
          version: "1.2.3",
          downloadedFile: path.join(updaterCacheDir, "update.zip"),
        });
      }),
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      getDiskSpace: plentyOfDisk,
      autoCheckEnabled: false,
      rollbackQuitAndInstall,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });
    await expect(service.quitAndInstall()).resolves.toBe(true);

    updater.emit("error", new Error("The network connection was lost."));
    updater.emit("error", new Error("The network connection was lost."));
    expect(service.getSnapshot().parked).toBeNull();
    expect(service.getSnapshot().status).toBe("installing");

    releaseRollback();
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledTimes(2));
    expect(service.getSnapshot()).toMatchObject({
      status: "installing",
      parked: null,
    });
    expect(rollbackQuitAndInstall).toHaveBeenCalledTimes(1);

    service.dispose();
  });

  it("ignores leftover Squirrel errors during stale-handoff redownload", async () => {
    const updaterCacheDir = makeUpdaterCacheDir();
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => {
        updater.emit("error", new Error("The network connection was lost."));
        fs.writeFileSync(path.join(updaterCacheDir, "update.zip"), "rebound", "utf8");
        updater.emit("update-downloaded", {
          version: "1.2.3",
          downloadedFile: path.join(updaterCacheDir, "update.zip"),
        });
      }),
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      getDiskSpace: plentyOfDisk,
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });
    await expect(service.quitAndInstall()).resolves.toBe(true);
    updater.emit("error", new Error("The network connection was lost."));
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledTimes(2));
    expect(service.getSnapshot()).toMatchObject({
      status: "installing",
      version: "1.2.3",
      parked: null,
      error: null,
    });
    expect(fs.existsSync(path.join(updaterCacheDir, "update.zip"))).toBe(true);

    service.dispose();
  });

  it("does not wipe a restored archive on leftover non-stale updater errors", async () => {
    const updaterCacheDir = makeUpdaterCacheDir();
    const pendingZip = path.join(updaterCacheDir, "pending", "ADE-1.2.3-universal-mac.zip");
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => {
        fs.mkdirSync(path.dirname(pendingZip), { recursive: true });
        fs.writeFileSync(pendingZip, "rebound", "utf8");
        updater.emit("update-downloaded", {
          version: "1.2.3",
          downloadedFile: pendingZip,
        });
        updater.emit("error", new Error("SHA512 checksum mismatch"));
      }),
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      getDiskSpace: plentyOfDisk,
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", {
      version: "1.2.3",
      downloadedFile: pendingZip,
    });
    fs.rmSync(pendingZip);

    await expect(service.quitAndInstall()).resolves.toBe(true);
    updater.emit("error", new Error("The network connection was lost."));
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledTimes(2));
    expect(service.getSnapshot()).toMatchObject({
      status: "installing",
      version: "1.2.3",
      parked: null,
      error: null,
    });
    expect(fs.readFileSync(pendingZip, "utf8")).toBe("rebound");

    service.dispose();
  });

  it("treats downloadUpdate rejection as success when the archive already restored", async () => {
    const updaterCacheDir = makeUpdaterCacheDir();
    const pendingZip = path.join(updaterCacheDir, "pending", "ADE-1.2.3-universal-mac.zip");
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => {
        fs.mkdirSync(path.dirname(pendingZip), { recursive: true });
        fs.writeFileSync(pendingZip, "rebound", "utf8");
        updater.emit("update-downloaded", {
          version: "1.2.3",
          downloadedFile: pendingZip,
        });
        throw new Error("SHA512 checksum mismatch");
      }),
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      getDiskSpace: plentyOfDisk,
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", {
      version: "1.2.3",
      downloadedFile: pendingZip,
    });
    fs.rmSync(pendingZip);

    await expect(service.quitAndInstall()).resolves.toBe(true);
    updater.emit("error", new Error("The network connection was lost."));
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledTimes(2));
    expect(service.getSnapshot()).toMatchObject({
      status: "installing",
      version: "1.2.3",
      parked: null,
      error: null,
    });
    expect(fs.readFileSync(pendingZip, "utf8")).toBe("rebound");

    service.dispose();
  });

  it("does not wipe a restored archive on leftover not-available during restore", async () => {
    const updaterCacheDir = makeUpdaterCacheDir();
    const pendingZip = path.join(updaterCacheDir, "pending", "ADE-1.2.3-universal-mac.zip");
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async () => {
        fs.mkdirSync(path.dirname(pendingZip), { recursive: true });
        fs.writeFileSync(pendingZip, "rebound", "utf8");
        updater.emit("update-downloaded", {
          version: "1.2.3",
          downloadedFile: pendingZip,
        });
        updater.emit("update-not-available", { version: "1.2.3" });
      }),
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      getDiskSpace: plentyOfDisk,
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", {
      version: "1.2.3",
      downloadedFile: pendingZip,
    });
    fs.rmSync(pendingZip);

    await expect(service.quitAndInstall()).resolves.toBe(true);
    updater.emit("error", new Error("The network connection was lost."));
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledTimes(2));
    expect(service.getSnapshot()).toMatchObject({
      status: "installing",
      version: "1.2.3",
      parked: null,
      error: null,
    });
    expect(fs.readFileSync(pendingZip, "utf8")).toBe("rebound");

    service.dispose();
  });

  it("does not treat a failed restore's leftover file as a staged archive", async () => {
    const updaterCacheDir = makeEmptyUpdaterCacheDir();
    const leftoverZip = path.join(updaterCacheDir, "update.zip");
    const beforeQuitAndInstall = vi.fn(async () => {});
    const updater = Object.assign(new FakeAutoUpdater(), {
      downloadUpdate: vi.fn(async (): Promise<void> => {
        fs.writeFileSync(leftoverZip, "partial", "utf8");
        throw new Error("The network connection was lost.");
      }),
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      getDiskSpace: plentyOfDisk,
      autoCheckEnabled: false,
      beforeQuitAndInstall,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });

    await expect(service.quitAndInstall()).resolves.toBe(false);
    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      version: "1.2.3",
      parked: { reason: "refresh_failed" },
    });
    expect(fs.existsSync(leftoverZip)).toBe(false);
    expect(beforeQuitAndInstall).not.toHaveBeenCalled();

    updater.downloadUpdate.mockImplementation(async (): Promise<void> => {
      fs.mkdirSync(path.join(updaterCacheDir, "pending"), { recursive: true });
      const pendingZip = path.join(updaterCacheDir, "pending", "ADE-1.2.3-universal-mac.zip");
      fs.writeFileSync(pendingZip, "restored", "utf8");
      updater.emit("update-downloaded", {
        version: "1.2.3",
        downloadedFile: pendingZip,
      });
    });
    await expect(service.quitAndInstall()).resolves.toBe(true);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(2);
    expect(beforeQuitAndInstall).toHaveBeenCalledTimes(1);

    service.dispose();
  });

  it("auto-applies a ready update after two continuously idle minutes and the countdown", async () => {
    vi.useFakeTimers();
    const updater = new FakeAutoUpdater();
    const beforeQuitAndInstall = vi.fn(async () => {});
    const productAnalyticsService = { captureInternal: vi.fn() };
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir: makeUpdaterCacheDir(),
      getDiskSpace: () => ({
        availableBytes: 20 * 1024 * 1024 * 1024,
        volumePath: "/System/Volumes/Data",
      }),
      autoCheckEnabled: false,
      autoApplyEnabled: true,
      activityCheckMs: 5_000,
      autoApplyIdleMs: 2 * 60_000,
      autoApplyCountdownMs: 10_000,
      getRuntimeActivitySummary: vi.fn(async () => ({ idle: true })),
      productAnalyticsService: productAnalyticsService as never,
      beforeQuitAndInstall,
      updater,
    });
    service.setPreferences({ automaticInstall: true, onlyWhenIdle: true });
    updater.emit("update-downloaded", { version: "1.2.3" });

    await vi.advanceTimersByTimeAsync(2 * 60_000);

    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      autoApplyPending: { deadlineAt: expect.any(Number) },
    });
    expect(updater.quitAndInstall).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(10_000);

    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
    // Idle means nothing ran at the check; anything that started after it is continued.
    expect(beforeQuitAndInstall).toHaveBeenCalledWith(true, { closeAfterInstall: false });
    expect(productAnalyticsService.captureInternal).toHaveBeenCalledWith({
      event: "ade_update_auto_applied",
      surface: "desktop",
    });

    service.dispose();
  });

  it("starts a cancelable countdown without an idle wait when the safety option is off", async () => {
    vi.useFakeTimers();
    const globalStatePath = makeStatePath();
    const updater = new FakeAutoUpdater();
    const logger = makeLogger();
    const productAnalyticsService = { captureInternal: vi.fn() };
    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.2",
      globalStatePath,
      updaterCacheDir: makeUpdaterCacheDir(),
      getDiskSpace: () => ({
        availableBytes: 20 * 1024 * 1024 * 1024,
        volumePath: "/System/Volumes/Data",
      }),
      autoCheckEnabled: false,
      autoApplyEnabled: true,
      autoApplyCountdownMs: 10_000,
      productAnalyticsService: productAnalyticsService as never,
      updater,
    });

    expect(service.setPreferences({
      automaticInstall: true,
      onlyWhenIdle: false,
    })).toEqual({
      automaticInstall: true,
      onlyWhenIdle: false,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });
    await vi.advanceTimersByTimeAsync(0);

    expect(service.getSnapshot().autoApplyPending).toEqual({
      deadlineAt: expect.any(Number),
    });
    expect(readState(globalStatePath)).toMatchObject({
      autoUpdatePreferences: {
        automaticInstall: true,
        onlyWhenIdle: false,
      },
    });
    expect(logger.info).toHaveBeenCalledWith("autoUpdate.preferences_updated", {
      automaticInstall: true,
      onlyWhenIdle: false,
    });
    expect(productAnalyticsService.captureInternal).toHaveBeenCalledWith({
      event: "ade_feature_used",
      surface: "desktop",
      properties: {
        feature: "updates",
        action: "preferences_changed",
        mode: "automatic",
        outcome: "immediate",
      },
      dedupeKey: "update_preferences:true:false",
      minimumIntervalMs: 24 * 60 * 60_000,
    });

    await vi.advanceTimersByTimeAsync(10_000);
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
    service.dispose();
  });

  it("cancels a pending automatic install when the preference is turned off", async () => {
    vi.useFakeTimers();
    const updater = new FakeAutoUpdater();
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      autoCheckEnabled: false,
      autoApplyEnabled: true,
      autoApplyCountdownMs: 10_000,
      updater,
    });
    service.setPreferences({ automaticInstall: true, onlyWhenIdle: false });
    updater.emit("update-downloaded", { version: "1.2.3" });
    await vi.advanceTimersByTimeAsync(0);
    expect(service.getSnapshot().autoApplyPending).not.toBeNull();

    service.setPreferences({ automaticInstall: false, onlyWhenIdle: true });
    await vi.advanceTimersByTimeAsync(10_000);

    expect(service.getPreferences()).toEqual({
      automaticInstall: false,
      onlyWhenIdle: true,
    });
    expect(service.getSnapshot().autoApplyPending).toBeNull();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    service.dispose();
  });

  it("rechecks activity at the deadline and rearms after newly active work becomes idle", async () => {
    vi.useFakeTimers();
    let idle = true;
    const getRuntimeActivitySummary = vi.fn(async () => ({ idle }));
    const updater = new FakeAutoUpdater();
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir: makeUpdaterCacheDir(),
      autoCheckEnabled: false,
      autoApplyEnabled: true,
      activityCheckMs: 1_000,
      autoApplyIdleMs: 10_000,
      autoApplyCountdownMs: 2_000,
      getRuntimeActivitySummary,
      updater,
    });
    service.setPreferences({ automaticInstall: true, onlyWhenIdle: true });
    updater.emit("update-downloaded", { version: "1.2.3" });

    await vi.advanceTimersByTimeAsync(10_000);
    expect(service.getSnapshot().autoApplyPending).toEqual({
      deadlineAt: expect.any(Number),
    });
    const checksBeforeDeadline = getRuntimeActivitySummary.mock.calls.length;
    idle = false;
    await vi.advanceTimersByTimeAsync(2_000);

    expect(getRuntimeActivitySummary.mock.calls.length).toBeGreaterThan(checksBeforeDeadline);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(service.getSnapshot().autoApplyPending).toBeNull();

    idle = true;
    await vi.advanceTimersByTimeAsync(13_000);
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);

    service.dispose();
  });

  it("restarts the idle window when runtime activity resumes", async () => {
    vi.useFakeTimers();
    let idle = true;
    const updater = new FakeAutoUpdater();
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir: makeUpdaterCacheDir(),
      autoCheckEnabled: false,
      autoApplyEnabled: true,
      activityCheckMs: 5_000,
      autoApplyIdleMs: 2 * 60_000,
      getRuntimeActivitySummary: vi.fn(async () => ({ idle })),
      updater,
    });
    service.setPreferences({ automaticInstall: true, onlyWhenIdle: true });
    updater.emit("update-downloaded", { version: "1.2.3" });

    await vi.advanceTimersByTimeAsync(60_000);
    idle = false;
    await vi.advanceTimersByTimeAsync(5_000);
    idle = true;
    await vi.advanceTimersByTimeAsync(124_999);

    expect(service.getSnapshot().autoApplyPending).toBeNull();

    await vi.advanceTimersByTimeAsync(1);
    expect(service.getSnapshot().autoApplyPending).toEqual({
      deadlineAt: expect.any(Number),
    });

    service.dispose();
  });

  it("cancels an idle auto-apply countdown and suppresses it for four hours", async () => {
    vi.useFakeTimers();
    const updater = new FakeAutoUpdater();
    const productAnalyticsService = { captureInternal: vi.fn() };
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir: makeUpdaterCacheDir(),
      autoCheckEnabled: false,
      autoApplyEnabled: true,
      activityCheckMs: 5_000,
      autoApplyIdleMs: 2 * 60_000,
      autoApplyCountdownMs: 10_000,
      autoApplySuppressionMs: 4 * 60 * 60_000,
      getRuntimeActivitySummary: vi.fn(async () => ({ idle: true })),
      productAnalyticsService: productAnalyticsService as never,
      updater,
    });
    service.setPreferences({ automaticInstall: true, onlyWhenIdle: true });
    updater.emit("update-downloaded", { version: "1.2.3" });
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    const beforeCancel = Date.now();

    expect(service.cancelAutoApply()).toBe(true);

    expect(service.getSnapshot()).toMatchObject({
      status: "ready",
      autoApplyPending: null,
      autoApplySuppressedUntil: beforeCancel + 4 * 60 * 60_000,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(productAnalyticsService.captureInternal).toHaveBeenCalledWith({
      event: "ade_update_auto_apply_cancelled",
      surface: "desktop",
    });

    service.dispose();
  });

  it("preserves the latest known version when an updater download is cancelled", () => {
    const updater = new FakeAutoUpdater();
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir: makeUpdaterCacheDir(),
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });

    updater.emit("update-cancelled", { version: "1.2.3" });

    expect(service.getSnapshot()).toMatchObject({
      status: "idle",
      latestKnownVersion: "1.2.3",
    });

    service.dispose();
  });

  // Regression: the soft deadline used to force-quit, which killed the process
  // mid-staging. Squirrel needs ~10s to expand and code-sign verify a ~750 MB
  // bundle, so that raced — and usually beat — a healthy install.
  it("does not force-quit while the native installer is still staging", async () => {
    vi.useFakeTimers();
    const globalStatePath = makeStatePath();
    const updaterCacheDir = makeUpdaterCacheDir();
    const updater = new FakeAutoUpdater();
    const nativeUpdater = new EventEmitter();
    const logger = makeLogger();
    const forceQuit = vi.fn();
    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.2",
      globalStatePath,
      updaterCacheDir,
      installWatchdogMs: 1_000,
      quitStagingSlowWarnMs: 5_000,
      quitHardDeadlineMs: 300_000,
      nativeUpdater,
      forceQuit,
      getDiskSpace: () => ({
        availableBytes: 20 * 1024 * 1024 * 1024,
        volumePath: "/System/Volumes/Data",
      }),
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });

    await expect(service.quitAndInstall()).resolves.toBe(true);
    expect(service.getSnapshot().status).toBe("installing");

    // Well past the soft deadline: noted, never fatal.
    await vi.advanceTimersByTimeAsync(60_000);

    expect(forceQuit).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith("autoUpdate.quit_staging_slow", {
      blockedMs: 5_000,
    });
    expect(service.getSnapshot().status).toBe("installing");
    expect(readState(globalStatePath)).toMatchObject({
      pendingInstallUpdate: { targetVersion: "1.2.3" },
    });
    expect(fs.readdirSync(updaterCacheDir).sort()).toEqual(["pending", "update.zip"]);

    service.dispose();
  });

  it("force-quits once staging finished but the process never exited", async () => {
    vi.useFakeTimers();
    const globalStatePath = makeStatePath();
    const updaterCacheDir = makeUpdaterCacheDir();
    const updater = new FakeAutoUpdater();
    const nativeUpdater = new EventEmitter();
    const logger = makeLogger();
    const forceQuit = vi.fn();
    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.2",
      globalStatePath,
      updaterCacheDir,
      installWatchdogMs: 1_000,
      quitStagingSlowWarnMs: 5_000,
      quitHardDeadlineMs: 300_000,
      quitPostStagingDeadlineMs: 15_000,
      nativeUpdater,
      forceQuit,
      getDiskSpace: () => ({
        availableBytes: 20 * 1024 * 1024 * 1024,
        volumePath: "/System/Volumes/Data",
      }),
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });

    await expect(service.quitAndInstall()).resolves.toBe(true);

    await vi.advanceTimersByTimeAsync(20_000);
    nativeUpdater.emit("update-downloaded");
    expect(forceQuit).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(15_000);

    expect(forceQuit).toHaveBeenCalledWith({
      blockedPhase: "app_quit",
      blockedMs: 35_000,
    });
    expect(logger.error).toHaveBeenCalledWith("autoUpdate.quit_escalated", {
      blockedPhase: "app_quit",
      blockedMs: 35_000,
      reason: "post_staging",
      nativeStagingCompleted: true,
    });
    // The escalation record has to survive the app.exit() that follows.
    expect(logger.flushSync).toHaveBeenCalled();

    service.dispose();
  });

  // Regression: the staged deadline is Squirrel.Mac-specific. Only MacUpdater
  // drives the native updater, so on Windows/Linux the staging signal can never
  // arrive — the long bound would strand the app in "installing" for five
  // minutes where the previous code force-quit in ten seconds.
  it("falls back to the short hard bound when no staging signal can arrive", async () => {
    vi.useFakeTimers();
    const globalStatePath = makeStatePath();
    const updaterCacheDir = makeUpdaterCacheDir();
    const updater = new FakeAutoUpdater();
    const logger = makeLogger();
    const forceQuit = vi.fn();
    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.2",
      globalStatePath,
      updaterCacheDir,
      installWatchdogMs: 1_000,
      // No hard bound supplied: the default must come from whether a staging
      // signal is possible at all, not from the macOS-only five-minute value.
      nativeUpdater: null,
      forceQuit,
      getDiskSpace: () => ({
        availableBytes: 20 * 1024 * 1024 * 1024,
        volumePath: "/System/Volumes/Data",
      }),
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });

    await expect(service.quitAndInstall()).resolves.toBe(true);

    await vi.advanceTimersByTimeAsync(59_000);
    expect(forceQuit).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_500);
    expect(forceQuit).toHaveBeenCalledWith({
      blockedPhase: "app_quit",
      blockedMs: 60_000,
    });

    service.dispose();
  });

  it("force-quits a handoff that never stages at all, at the hard deadline", async () => {
    vi.useFakeTimers();
    const globalStatePath = makeStatePath();
    const updaterCacheDir = makeUpdaterCacheDir();
    const updater = new FakeAutoUpdater();
    const logger = makeLogger();
    const forceQuit = vi.fn();
    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.2",
      globalStatePath,
      updaterCacheDir,
      installWatchdogMs: 1_000,
      quitStagingSlowWarnMs: 5_000,
      quitHardDeadlineMs: 300_000,
      nativeUpdater: null,
      forceQuit,
      getDiskSpace: () => ({
        availableBytes: 20 * 1024 * 1024 * 1024,
        volumePath: "/System/Volumes/Data",
      }),
      autoCheckEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });

    await expect(service.quitAndInstall()).resolves.toBe(true);

    await vi.advanceTimersByTimeAsync(300_000);

    expect(forceQuit).toHaveBeenCalledWith({
      blockedPhase: "app_quit",
      blockedMs: 300_000,
    });
    expect(logger.error).toHaveBeenCalledWith("autoUpdate.quit_escalated", {
      blockedPhase: "app_quit",
      blockedMs: 300_000,
      reason: "hard_deadline",
      nativeStagingCompleted: false,
    });
    expect(service.getSnapshot().status).toBe("installing");
    expect(readState(globalStatePath)).toMatchObject({
      pendingInstallUpdate: { targetVersion: "1.2.3" },
    });

    service.dispose();
  });

  it("treats a relaunch on a version newer than the pending target as installed", () => {
    const globalStatePath = makeStatePath();
    const updaterCacheDir = makeUpdaterCacheDir();
    const logger = makeLogger();
    fs.writeFileSync(globalStatePath, JSON.stringify({
      pendingInstallUpdate: {
        fromVersion: "1.2.2",
        targetVersion: "1.2.3",
        releaseNotesUrl: "https://ade-app.dev/docs/changelog/v1.2.3",
        requestedAt: "2026-04-06T15:20:00.000Z",
      },
    }), "utf8");

    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.4",
      globalStatePath,
      updaterCacheDir,
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      now: () => "2026-04-06T15:21:00.000Z",
      updater: new FakeAutoUpdater(),
    });

    expect(service.getSnapshot().recentlyInstalled).toEqual({
      version: "1.2.4",
      installedAt: "2026-04-06T15:21:00.000Z",
      fromVersion: "1.2.2",
      releaseNotesUrl: "https://ade-app.dev/docs/changelog/v1.2.4",
      githubReleaseUrl: "https://github.com/arul28/DAEX/releases/tag/v1.2.4",
    });
    expectCacheEmpty(updaterCacheDir);

    service.dispose();
  });

  describe("a download that stops receiving data", () => {
    const STALLED = {
      version: "1.2.3",
      files: [{ url: "ADE-1.2.3-mac.zip", size: 100 * 1024 * 1024, sha512: "stalled" }],
    };
    const NEWER = {
      version: "1.2.4",
      files: [{ url: "ADE-1.2.4-mac.zip", size: 100 * 1024 * 1024, sha512: "newer" }],
    };

    function makeDownloadingService() {
      vi.useFakeTimers();
      const updater = Object.assign(new FakeAutoUpdater(), {
        downloadUpdate: vi.fn<[unknown?], Promise<unknown>>(async () => undefined),
      });
      const service = createAutoUpdateService({
        logger: makeLogger(),
        currentVersion: "1.2.2",
        globalStatePath: makeStatePath(),
        updaterCacheDir: makeEmptyUpdaterCacheDir(),
        getDiskSpace: plentyOfDisk,
        autoCheckEnabled: false,
        updater,
      });
      const token = new CancellationToken();
      updater.checkForUpdates.mockImplementationOnce(async () => {
        updater.emit("checking-for-update");
        updater.emit("update-available", STALLED);
        return { updateInfo: STALLED, cancellationToken: token };
      });
      // Like electron-updater: the download settles only when its bytes end
      // or its token is cancelled, and a cancel emits `update-cancelled`.
      let finishDownload: () => void = () => {};
      updater.downloadUpdate.mockImplementationOnce((passedToken) => {
        // The service passes electron-updater's own token class, as the real updater requires.
        const active = (passedToken as CancellationToken | undefined) ?? new CancellationToken();
        return active.createPromise<void>((resolve) => {
          finishDownload = () => {
            updater.emit("update-downloaded", STALLED);
            resolve();
          };
        }).catch((error: unknown) => {
          updater.emit("update-cancelled", STALLED);
          throw error;
        });
      });
      const progress = (transferred: number) => updater.emit("download-progress", {
        percent: transferred,
        bytesPerSecond: 1,
        transferred,
        total: 100,
      });
      return { updater, service, token, progress, finish: () => finishDownload() };
    }

    it("cancels it after two silent minutes, and the next check fetches the newest release", async () => {
      const { updater, service, token, progress } = makeDownloadingService();

      const check = service.checkForUpdates();
      await vi.advanceTimersByTimeAsync(0);
      progress(6);
      await vi.advanceTimersByTimeAsync(3 * 60_000);

      expect(token.cancelled).toBe(true);
      expect(service.getSnapshot()).toMatchObject({
        status: "error",
        version: "1.2.3",
        errorDetails: { kind: "network", phase: "download", preservesDownload: false },
      });
      await check;

      updater.checkForUpdates.mockImplementationOnce(async () => {
        updater.emit("checking-for-update");
        updater.emit("update-available", NEWER);
        return { updateInfo: NEWER, cancellationToken: new CancellationToken() };
      });
      updater.downloadUpdate.mockImplementationOnce(async () => {
        updater.emit("update-downloaded", NEWER);
      });
      await service.checkForUpdates();

      expect(service.getSnapshot()).toMatchObject({ status: "ready", version: "1.2.4", error: null });
      service.dispose();
    });

    it("leaves a slow download alone while bytes keep arriving", async () => {
      const { service, token, progress, finish } = makeDownloadingService();

      const check = service.checkForUpdates();
      await vi.advanceTimersByTimeAsync(0);
      for (let transferred = 10; transferred < 100; transferred += 10) {
        progress(transferred);
        await vi.advanceTimersByTimeAsync(90_000);
      }

      expect(token.cancelled).toBe(false);
      expect(service.getSnapshot()).toMatchObject({ status: "downloading", version: "1.2.3" });
      finish();
      await check;
      expect(service.getSnapshot()).toMatchObject({ status: "ready", version: "1.2.3", error: null });
      service.dispose();
    });
  });
});

describe("the installed notice and the resume it still owes", () => {
  // A chat the user asked to resume in the install confirmation: the launch
  // that lands the install may not have managed to arm it yet, and the record
  // is the only place that knows.
  const RESUMED_CHAT = {
    sessionId: "8f1c2d3e-0000-4000-8000-000000000001",
    title: "AudioShake pipeline",
    projectName: "Versic",
    projectRoot: "/Users/someone/Versic",
  };
  const installedAt = {
    version: "1.2.3",
    installedAt: "2026-04-06T15:20:00.000Z",
    releaseNotesUrl: "https://ade-app.dev/docs/changelog/v1.2.3",
    githubReleaseUrl: "https://github.com/arul28/DAEX/releases/tag/v1.2.3",
  };

  // No update checks: this block sits outside `createAutoUpdateService`'s
  // `afterEach`, so it must not lean on that teardown to clean up a scheduler.
  const startServiceOn = (globalStatePath: string) => createAutoUpdateService({
    logger: makeLogger(),
    currentVersion: "1.2.3",
    globalStatePath,
    startupDelayMs: 60_000,
    periodicCheckMs: 60_000,
    autoCheckEnabled: false,
    now: () => "2026-04-06T15:21:00.000Z",
    updater: new FakeAutoUpdater(),
  });

  const seed = (state: Record<string, unknown>): string => {
    const globalStatePath = makeStatePath();
    fs.writeFileSync(globalStatePath, JSON.stringify(state), "utf8");
    return globalStatePath;
  };

  it("keeps a resume it has not armed yet when the installed notice is dismissed", () => {
    const globalStatePath = seed({
      recentlyInstalledUpdate: { ...installedAt, resumedChats: [RESUMED_CHAT] },
    });
    const service = startServiceOn(globalStatePath);
    expect(service.getSnapshot().recentlyInstalled).not.toBeNull();

    service.dismissInstalledNotice();

    expect(service.getSnapshot().recentlyInstalled).toBeNull();
    expect(readState(globalStatePath).recentlyInstalledUpdate).toMatchObject({
      noticeDismissedAt: "2026-04-06T15:21:00.000Z",
      resumedChats: [RESUMED_CHAT],
    });

    service.dispose();
  });

  it("drops the record once the notice is dismissed with nothing left to arm", () => {
    const globalStatePath = seed({ recentlyInstalledUpdate: installedAt });
    const service = startServiceOn(globalStatePath);

    service.dismissInstalledNotice();

    expect(service.getSnapshot().recentlyInstalled).toBeNull();
    expect(readState(globalStatePath).recentlyInstalledUpdate).toBeUndefined();

    service.dispose();
  });

  it("does not bring a dismissed notice back, and still owes its resume, on the next launch", () => {
    const globalStatePath = seed({
      recentlyInstalledUpdate: {
        ...installedAt,
        resumedChats: [RESUMED_CHAT],
        noticeDismissedAt: "2026-04-06T15:22:00.000Z",
      },
    });

    const nextLaunch = startServiceOn(globalStatePath);

    expect(nextLaunch.getSnapshot().recentlyInstalled).toBeNull();
    expect(readState(globalStatePath).recentlyInstalledUpdate).toMatchObject({
      resumedChats: [RESUMED_CHAT],
    });

    nextLaunch.dispose();
  });
});

describe("compareUpdateVersions", () => {
  it("orders semver versions including prereleases", () => {
    expect(compareUpdateVersions("1.2.4", "1.2.3")).toBeGreaterThan(0);
    expect(compareUpdateVersions("v1.2.4-beta.2", "1.2.4-beta.1")).toBeGreaterThan(0);
    expect(compareUpdateVersions("1.2.4", "1.2.4-beta.2")).toBeGreaterThan(0);
    expect(compareUpdateVersions("1.2.4", "v1.2.4")).toBe(0);
  });
});

describe("update transaction on the snapshot", () => {
  it("starts null, publishes the transaction result, and pushes it to listeners", async () => {
    const logger = makeLogger();
    const globalStatePath = makeStatePath();
    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.4",
      globalStatePath,
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      updater: new FakeAutoUpdater(),
    });

    expect(service.getSnapshot().updateTransaction).toBeNull();

    const seen: (AutoUpdateSnapshot["updateTransaction"])[] = [];
    const unsubscribe = service.onStateChange((snapshot) => {
      seen.push(snapshot.updateTransaction);
    });

    const result = await runUpdateTransaction({
      installedVersion: "1.2.4",
      expectedVersion: "1.2.4",
      reinstallService: async () => ({ ok: true, detail: "" }),
      restartService: async () => ({ ok: false, detail: "endpoint never rebound" }),
      checkHealth: async () => ({ ok: true, version: "1.2.4", detail: "" }),
    });
    service.setUpdateTransaction(result);

    expect(service.getSnapshot().updateTransaction?.ok).toBe(false);
    expect(service.getSnapshot().updateTransaction?.failureMessage).toBe(
      UPDATE_TRANSACTION_FAILURE_COPY.restart,
    );
    expect(seen.at(-1)?.failureMessage).toBe(
      UPDATE_TRANSACTION_FAILURE_COPY.restart,
    );

    unsubscribe();
    service.dispose();
  });

  it("reports a failed brain half once, with only the coarse step name", async () => {
    const productAnalyticsService = { captureInternal: vi.fn() };
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.4",
      globalStatePath: makeStatePath(),
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      productAnalyticsService: productAnalyticsService as never,
      updater: new FakeAutoUpdater(),
    });

    // A healthy transaction is not a product fact.
    service.setUpdateTransaction(await runUpdateTransaction({
      installedVersion: "1.2.4",
      expectedVersion: "1.2.4",
      reinstallService: async () => ({ ok: true, detail: "" }),
      restartService: async () => ({ ok: true, detail: "" }),
      checkHealth: async () => ({ ok: true, version: "1.2.4", detail: "" }),
    }));
    service.setUpdateTransaction(null);
    expect(productAnalyticsService.captureInternal).not.toHaveBeenCalled();

    // The app half failing is already covered by ade_update_install_did_not_land.
    service.setUpdateTransaction(await runUpdateTransaction({
      installedVersion: "1.2.3",
      expectedVersion: "1.2.4",
      reinstallService: async () => ({ ok: true, detail: "" }),
      restartService: async () => ({ ok: true, detail: "" }),
      checkHealth: async () => ({ ok: true, version: "1.2.3", detail: "" }),
    }));
    expect(productAnalyticsService.captureInternal).not.toHaveBeenCalled();

    // The brain half failing is the new category.
    service.setUpdateTransaction(await runUpdateTransaction({
      installedVersion: "1.2.4",
      expectedVersion: "1.2.4",
      reinstallService: async () => ({ ok: true, detail: "" }),
      restartService: async () => ({ ok: false, detail: "endpoint /Users/alice never rebound" }),
      checkHealth: async () => ({ ok: true, version: "1.2.4", detail: "" }),
    }));

    expect(productAnalyticsService.captureInternal).toHaveBeenCalledTimes(1);
    expect(productAnalyticsService.captureInternal).toHaveBeenCalledWith({
      event: "ade_feature_used",
      surface: "desktop",
      properties: {
        feature: "updates",
        action: "transaction_failed",
        outcome: "restart",
      },
      dedupeKey: "update_transaction_failed:restart",
      minimumIntervalMs: 60 * 60_000,
    });
    expect(JSON.stringify(productAnalyticsService.captureInternal.mock.calls))
      .not.toContain("/Users/alice");

    service.dispose();
  });

  it("keeps the transaction result when a later download is cancelled", () => {
    const logger = makeLogger();
    const globalStatePath = makeStatePath();
    const updater = new FakeAutoUpdater();
    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.4",
      globalStatePath,
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      updater,
    });

    service.setUpdateTransaction({
      ok: false,
      version: "1.2.4",
      steps: [{ id: "health", status: "failed", detail: "no answer" }],
      failureMessage: "Updated the app, but the background service isn't answering — click Repair.",
    });
    updater.emit("update-cancelled", { version: "1.2.5" });

    expect(service.getSnapshot().updateTransaction?.failureMessage).toBe(
      "Updated the app, but the background service isn't answering — click Repair.",
    );

    service.dispose();
  });

  it("keeps updates ask-first: automaticInstall defaults to false", () => {
    const logger = makeLogger();
    const globalStatePath = makeStatePath();
    const service = createAutoUpdateService({
      logger,
      currentVersion: "1.2.4",
      globalStatePath,
      startupDelayMs: 60_000,
      periodicCheckMs: 60_000,
      updater: new FakeAutoUpdater(),
    });

    expect(DEFAULT_AUTO_UPDATE_PREFERENCES.automaticInstall).toBe(false);
    expect(service.getPreferences()).toEqual({ automaticInstall: false, onlyWhenIdle: true });

    service.dispose();
  });
});

// The hand-launch guard and the update window meet only through files in
// %LOCALAPPDATA%\ADE\update-progress-<channel>, so these drive it through a real
// folder and a real live / dead pid.
describe("Windows update window files", () => {
  let localAppData: string;
  let previousLocalAppData: string | undefined;

  beforeEach(() => {
    previousLocalAppData = process.env.LOCALAPPDATA;
    localAppData = fs.mkdtempSync(path.join(os.tmpdir(), "ade-update-progress-test-"));
    process.env.LOCALAPPDATA = localAppData;
  });

  afterEach(() => {
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousLocalAppData;
    fs.rmSync(localAppData, { recursive: true, force: true });
  });

  const progressDir = (channel: string | null) =>
    path.join(localAppData, "ADE", `update-progress-${channel ?? "stable"}`);
  const writeHeartbeat = (channel: string | null, beat: Record<string, unknown>): string => {
    const dir = progressDir(channel);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "progress.json");
    fs.writeFileSync(file, JSON.stringify(beat));
    return file;
  };
  const now = () => new Date().toISOString();
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  // A pid no process holds: far above any real pid on the test hosts.
  const DEAD_PID = 2 ** 30;

  it.each([
    { label: "the old copy, opened mid-install", defers: true, beat: { pid: process.pid, targetVersion: "1.2.95", phase: "installing" }, ageMs: 0 },
    { label: "the new version the installer opened", defers: false, beat: { pid: process.pid, targetVersion: "1.2.94", phase: "opening" }, ageMs: 0 },
    { label: "after the window reported a failure", defers: false, beat: { pid: process.pid, targetVersion: "1.2.95", phase: "failed" }, ageMs: 0 },
    { label: "a heartbeat that stopped beating", defers: false, beat: { pid: process.pid, targetVersion: "1.2.95", phase: "installing" }, ageMs: 9_000 },
    { label: "a heartbeat dated in the future", defers: false, beat: { pid: process.pid, targetVersion: "1.2.95", phase: "installing" }, ageMs: -60_000 },
    { label: "a window process that is gone", defers: false, beat: { pid: DEAD_PID, targetVersion: "1.2.95", phase: "installing" }, ageMs: 0 },
  ])("hand-launch guard, $label: defers $defers", ({ beat, ageMs, defers }) => {
    // Dated here, not in the table: the table is built at collection, and on a
    // loaded runner a beat dated then is already stale when its row runs.
    const heartbeat = writeHeartbeat(null, { ...beat, updatedAt: ago(ageMs) });

    expect(deferToRunningWindowsInstall({ channel: null, appVersion: "1.2.94" })).toBe(defers);
    // Deferring is only half of it: the window has to be asked to come forward,
    // and the launch the installer makes has to open a window for the person,
    // once.
    expect(fs.existsSync(`${heartbeat}.focus`)).toBe(defers);
    expect(takeWindowsLaunchRequest({ channel: null, appVersion: "1.2.95" })).toBe(defers);
    expect(takeWindowsLaunchRequest({ channel: null, appVersion: "1.2.95" })).toBe(false);
  });

  it("hand-launch guard starts normally with no update window, or another channel's", () => {
    expect(deferToRunningWindowsInstall({ channel: null, appVersion: "1.2.94" })).toBe(false);

    writeHeartbeat("beta", { pid: process.pid, targetVersion: "1.2.95", phase: "installing", updatedAt: now() });
    expect(deferToRunningWindowsInstall({ channel: null, appVersion: "1.2.94" })).toBe(false);
    expect(deferToRunningWindowsInstall({ channel: "beta", appVersion: "1.2.94" })).toBe(true);
  });

  it("hands the window's log to the next launch once, without its BOM or blank lines", () => {
    const dir = progressDir(null);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "progress.log"), "\uFEFF+0.2s started\r\n\r\n+3.4s parent_exited\r\n");

    expect(takeWindowsInstallProgressReport(null)).toEqual(["+0.2s started", "+3.4s parent_exited"]);
    expect(takeWindowsInstallProgressReport(null)).toBeNull();
    expect(fs.existsSync(path.join(dir, "progress.log"))).toBe(false);
  });
});

// Update tracks (docs/plans/beta-track.md). The feed and the disk are the
// boundaries: the fake updater answers checks the way electron-updater does,
// and the track choice is a real ~/.ade/update-track.json in a temp home.
describe("update tracks", () => {
  function trackService(args: {
    currentVersion: string;
    saved?: "stable" | "beta";
    offer: string;
    statePath?: string;
  }) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-update-track-"));
    const env = { ADE_HOME: home } as NodeJS.ProcessEnv;
    if (args.saved) writeSavedUpdateTrack(args.saved, env);
    const updater = new FakeAutoUpdater() as FakeAutoUpdater & {
      allowPrerelease?: boolean;
      allowDowngrade?: boolean;
      downloadUpdate: Mock<[], Promise<unknown>>;
    };
    updater.allowPrerelease = true;
    updater.allowDowngrade = false;
    let offer = args.offer;
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit("checking-for-update");
      // electron-updater offers only a newer build unless allowDowngrade is on.
      const newer = compareUpdateVersions(offer, args.currentVersion) > 0;
      if (!newer && !updater.allowDowngrade) {
        updater.emit("update-not-available", { version: offer });
        return null;
      }
      const updateInfo = { version: offer, files: [{ url: `ADE-${offer}-mac.zip`, size: 10, sha512: "x" }] };
      updater.emit("update-available", updateInfo);
      return { updateInfo, cancellationToken: new CancellationToken() };
    });
    updater.downloadUpdate = vi.fn(async () => {
      const downloadedFile = path.join(home, "update.zip");
      fs.writeFileSync(downloadedFile, offer);
      updater.emit("update-downloaded", { version: offer, downloadedFile });
      return [];
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: args.currentVersion,
      globalStatePath: args.statePath ?? makeStatePath(),
      updaterCacheDir: makeUpdaterCacheDir(),
      getDiskSpace: plentyOfDisk,
      autoCheckEnabled: false,
      autoApplyEnabled: false,
      updater,
      readSelectedTrack: () => readSavedUpdateTrack(env)?.track ?? null,
      writeSelectedTrack: (track) => {
        writeSavedUpdateTrack(track, env);
      },
    });
    return { service, updater, env, setOffer: (next: string) => { offer = next; } };
  }

  it.each([
    // [running, saved choice, the feed's answer, offered?]
    ["1.2.127", undefined, "1.2.128", true],
    ["1.2.127", undefined, "1.2.128-beta.1", false],
    ["1.2.128-beta.7", undefined, "1.2.128", false],
    ["1.2.128-beta.7", undefined, "1.2.128-beta.8", true],
    ["1.2.128-beta.7", "beta", "1.2.127", false],
  ] as const)("on %s (saved %s) a check offered %s: offered=%s", async (currentVersion, saved, offer, offered) => {
    const { service, updater } = trackService({ currentVersion, saved, offer });
    await service.checkForUpdates();
    const snapshot = service.getSnapshot();
    expect(snapshot.status === "ready").toBe(offered);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(offered ? 1 : 0);
    expect(snapshot.version === offer).toBe(offered);
    // Never an older build without a guarded switch.
    expect(updater.allowDowngrade).toBe(false);
    service.dispose();
  });

  it("a switch takes the other track's build, and only the build it installed saves the choice", async () => {
    const statePath = makeStatePath();
    const first = trackService({ currentVersion: "1.2.128-beta.7", offer: "1.2.127", statePath });
    expect(readSavedUpdateTrack(first.env)).toBeNull();

    expect(first.service.startTrackSwitch("stable", "1.2.127")).toEqual({ ok: true, target: "stable" });
    await vi.waitFor(() => expect(first.service.getSnapshot()).toMatchObject({ status: "ready", version: "1.2.127" }));
    // Beta back to Stable is an older build: allowed only inside the switch.
    expect(first.updater.allowDowngrade).toBe(true);
    expect(first.updater.setFeedURL).toHaveBeenLastCalledWith({ provider: "github", owner: "arul28", repo: "DAEX" });
    // A remote approval is for one version, even if the install refresh finds a newer one.
    first.setOffer("1.2.128");
    await expect(first.service.quitAndInstall()).resolves.toBe(false);
    expect(first.service.getSnapshot()).toMatchObject({ status: "ready", version: "1.2.128" });
    expect(first.updater.quitAndInstall).not.toHaveBeenCalled();
    first.setOffer("1.2.126");
    await expect(first.service.startGoBack("1.2.126")).resolves.toEqual({ ok: true });
    await vi.waitFor(() => expect(first.service.getSnapshot()).toMatchObject({ status: "ready", version: "1.2.126" }));
    await expect(first.service.quitAndInstall()).resolves.toBe(true);
    // Nothing is saved before the install lands: quitting now changes nothing.
    expect(readSavedUpdateTrack(first.env)).toBeNull();
    first.service.dispose();

    // The relaunch on 1.2.127 finds the pending install from the beta.
    const state = readGlobalState(statePath);
    writeGlobalState(statePath, {
      ...state,
      pendingInstallUpdate: { fromVersion: "1.2.128-beta.7", targetVersion: "1.2.127", releaseNotesUrl: null, requestedAt: new Date().toISOString() },
    });
    const home = first.env.ADE_HOME!;
    const relaunched = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.127",
      globalStatePath: statePath,
      updaterCacheDir: makeUpdaterCacheDir(),
      getDiskSpace: plentyOfDisk,
      autoCheckEnabled: false,
      autoApplyEnabled: false,
      updater: new FakeAutoUpdater(),
      readSelectedTrack: () => readSavedUpdateTrack({ ADE_HOME: home })?.track ?? null,
      writeSelectedTrack: (track) => {
        writeSavedUpdateTrack(track, { ADE_HOME: home });
      },
    });
    expect(readSavedUpdateTrack({ ADE_HOME: home })?.track).toBe("stable");
    expect(relaunched.getSnapshot().track).toEqual({ selected: "stable", running: "stable", switching: null });
    relaunched.dispose();
  });

  it("discards a track switch cancelled while the feed is still checking", async () => {
    const { service, updater } = trackService({ currentVersion: "1.2.128", offer: "1.2.129-beta.1" });
    const readOffer = updater.checkForUpdates.getMockImplementation()!;
    let releaseFeed!: () => void;
    const feedReady = new Promise<void>((resolve) => { releaseFeed = resolve; });
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit("checking-for-update");
      await feedReady;
      return await readOffer();
    });

    try {
      expect(service.startTrackSwitch("beta").ok).toBe(true);
      const checking = service.checkForUpdates();
      service.cancelTrackSwitch("beta");
      releaseFeed();
      await checking;

      expect(service.getSnapshot()).toMatchObject({
        status: "idle",
        version: null,
        track: { running: "stable", selected: "stable", switching: null },
      });
      expect(await service.quitAndInstall()).toBe(false);
    } finally {
      releaseFeed();
      service.dispose();
    }
  });

  // "Go back" (startupRecovery.ts) leaves `wentBackFrom` and turns automatic
  // install off. The build it went back to must never take the broken build
  // again by itself; the first build newer than it turns automatic install
  // back on.
  it("after going back, the build left is not offered again, and only a newer build resumes automatic install", async () => {
    const statePath = makeStatePath();
    writeGlobalState(statePath, {
      autoUpdatePreferences: { automaticInstall: false, onlyWhenIdle: true },
      wentBackFrom: { version: "1.2.128-beta.3", toVersion: "1.2.128-beta.2", at: new Date().toISOString(), pausedAutomaticInstall: true },
    });

    const back = trackService({ currentVersion: "1.2.128-beta.2", offer: "1.2.128-beta.3", statePath });
    await back.service.checkForUpdates();
    expect(back.service.getSnapshot().status).not.toBe("ready");
    expect(back.updater.downloadUpdate).not.toHaveBeenCalled();
    expect(back.service.getPreferences().automaticInstall).toBe(false);
    back.service.dispose();
    expect(readGlobalState(statePath).wentBackFrom?.version).toBe("1.2.128-beta.3");

    const fixed = trackService({ currentVersion: "1.2.128-beta.4", offer: "1.2.128-beta.4", statePath });
    expect(fixed.service.getPreferences().automaticInstall).toBe(true);
    expect(readGlobalState(statePath).wentBackFrom).toBeUndefined();
    fixed.service.dispose();
  });

  // A download already running (here, the re-download of a staged archive
  // that vanished) must finish on its own feed before Go back points the
  // updater at another release, and what it staged is dropped.
  it("going back waits for a download in flight, then drops what it staged", async () => {
    vi.useFakeTimers();
    const updaterCacheDir = makeEmptyUpdaterCacheDir();
    const downloadedFile = path.join(updaterCacheDir, "update.zip");
    let finishDownload: (() => void) | null = null;
    const updater = Object.assign(new FakeAutoUpdater(), {
      setFeedURL: vi.fn(),
      downloadUpdate: vi.fn(() => new Promise<void>((resolve) => {
        finishDownload = () => {
          fs.writeFileSync(downloadedFile, "restored", "utf8");
          updater.emit("update-downloaded", { version: "1.2.3", downloadedFile });
          resolve();
        };
      })),
    });
    const service = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.2.2",
      globalStatePath: makeStatePath(),
      updaterCacheDir,
      getDiskSpace: plentyOfDisk,
      startupDelayMs: 60_000,
      periodicCheckMs: 1_000,
      autoCheckEnabled: true,
      autoApplyEnabled: false,
      updater,
    });
    updater.emit("update-downloaded", { version: "1.2.3" });
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(updater.downloadUpdate).toHaveBeenCalledTimes(1));
    expect(service.getSnapshot().status).toBe("downloading");

    const goBackUrl = "https://github.com/arul28/DAEX/releases/download/v1.2.1/";
    const goingBack = service.startGoBack("1.2.1");
    await vi.advanceTimersByTimeAsync(0);
    expect(updater.setFeedURL).not.toHaveBeenCalledWith({ provider: "generic", url: goBackUrl });

    finishDownload!();
    await expect(goingBack).resolves.toEqual({ ok: true });
    expect(updater.setFeedURL).toHaveBeenLastCalledWith({ provider: "generic", url: goBackUrl });
    expect(service.getSnapshot().version).not.toBe("1.2.3");
    service.dispose();
    vi.useRealTimers();
  });
});

// The data guard before a track switch: it reads real `<db>.compat.json`
// records beside real files; only the release manifest fetch is faked.
describe("track switch guard", () => {
  type FetchManifest = () => Promise<unknown | null>;
  const manifest = (version: string, dbCompat: unknown): FetchManifest =>
    async () => ({ version, dbCompat, syncProtocol: { version: 1, minSupported: 1 } });
  const missing: FetchManifest = async () => null;
  const offline: FetchManifest = async () => { throw new Error("offline"); };

  it.each([
    // [label, target, running, the manifest fetch, the database's record, allowed]
    ["to Beta with a readable record", "beta", "1.2.127", manifest("1.2.128-beta.3", 1), { level: 1 }, true],
    ["to an older Stable that knows this level", "stable", "1.2.128-beta.3", manifest("1.2.127", 1), { level: 1 }, true],
    ["to Stable that predates manifests (404)", "stable", "1.2.128-beta.3", missing, null, true],
    ["a database a newer build migrated", "stable", "1.2.129-beta.1", manifest("1.2.128", 1), { level: 2 }, false],
    // No project file yet: only the floor at this build's own level can see
    // that this build will migrate the next one it opens.
    ["a target below this build's own level", "stable", "1.2.129-beta.1", manifest("1.2.128", 0), "no-database", false],
    ["an unreadable record", "stable", "1.2.128-beta.3", manifest("1.2.127", 1), "{garbage", false],
    ["a manifest with no level", "stable", "1.2.128-beta.3", manifest("1.2.127", undefined), null, false],
    ["a manifest from the wrong track", "beta", "1.2.127", manifest("1.2.128", 1), null, false],
    ["no Beta build yet (404)", "beta", "1.2.127", missing, null, false],
    ["GitHub unreachable", "stable", "1.2.128-beta.3", offline, null, false],
  ] as const)("%s", async (_label, target, runningVersion, fetchJson, record, allowed) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-track-guard-"));
    const dbPath = path.join(dir, "ade.db");
    if (record !== "no-database") fs.writeFileSync(dbPath, "sqlite");
    if (record !== null && record !== "no-database") {
      fs.writeFileSync(`${dbPath}.compat.json`, typeof record === "string" ? record : JSON.stringify(record));
    }
    const result = await checkTrackSwitch({
      target,
      runningVersion,
      deps: { fetchJson, listDatabasePaths: () => [{ label: "Test project", dbPath }] },
    });
    expect(result.allowed).toBe(allowed);
    expect(result.target).toBe(target);
    if (!result.allowed) expect(result.reason.length).toBeGreaterThan(20);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

// electron-updater's DebUpdater runs pkexec and dpkg through spawnSync, which
// froze the window for the whole polkit prompt and install. The fake dpkg
// below finishes only once a timer on the main event loop releases it, so a
// blocked main thread makes it give up and the install fail.
describe.skipIf(process.platform === "win32")("background .deb install", () => {
  type Tools = { dpkg: string; "apt-get": string };
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function setup(tools: Tools) {
    const dir = makeTempDir("ade-deb-install-");
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    const scripts: Record<string, string> = {
      pkexec: '[ "$1" = --disable-internal-agent ] && shift\nexec "$@"',
      ...tools,
    };
    for (const [name, script] of Object.entries(scripts)) {
      fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${script}\n`, { mode: 0o755 });
    }
    vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
    vi.stubEnv("ELECTRON_BUILDER_LINUX_PACKAGE_MANAGER", "");
    const app = { version: "1.0.0", name: "DAEX", relaunch: vi.fn(), quit: vi.fn(), onQuit: vi.fn() };
    const updater = new DebUpdater(null, app as never);
    const debPath = path.join(dir, "daex_1.0.1_amd64.deb");
    Object.assign(updater, {
      downloadedUpdateHelper: { file: debPath, downloadedFileInfo: { isAdminRightsRequired: false } },
    });
    const autoUpdate = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.0.0",
      globalStatePath: path.join(dir, "global-state.json"),
      updater: updater as never,
      platform: "linux",
      autoCheckEnabled: false,
      autoApplyEnabled: false,
    });
    const service = updater as unknown as {
      installDebInBackground: () => Promise<void>;
      install: (isSilent: boolean, isForceRunAfter: boolean) => boolean;
    };
    return { dir, app, debPath, service, autoUpdate };
  }

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not load electron-updater at construction on Linux with the default updater", () => {
    // Reading a DebUpdater field on the lazy updater loaded electron-updater on
    // every Linux launch, before the first window.
    const nodeRequire = createRequire(import.meta.url);
    const electronUpdaterMain = nodeRequire.resolve("electron-updater");
    delete nodeRequire.cache[electronUpdaterMain];
    const dir = makeTempDir("ade-deb-lazy-");
    const autoUpdate = createAutoUpdateService({
      logger: makeLogger(),
      currentVersion: "1.0.0",
      globalStatePath: path.join(dir, "global-state.json"),
      platform: "linux",
      autoCheckEnabled: false,
      autoApplyEnabled: false,
    });
    try {
      expect(nodeRequire.cache[electronUpdaterMain]).toBeUndefined();
    } finally {
      autoUpdate.dispose();
    }
  });

  it("keeps the main thread free while dpkg installs, then only relaunches", async () => {
    const dir = makeTempDir("ade-deb-signal-");
    const started = path.join(dir, "started");
    const released = path.join(dir, "released");
    const runs = path.join(dir, "runs");
    const { app, debPath, service, autoUpdate } = setup({
      dpkg: [
        `echo "$@" >> '${runs}'`,
        `touch '${started}'`,
        `for _ in $(seq 100); do [ -f '${released}' ] && exit 0; sleep 0.1; done`,
        "exit 1",
      ].join("\n"),
      "apt-get": "exit 1",
    });
    const release = setInterval(() => {
      if (fs.existsSync(started)) fs.writeFileSync(released, "");
    }, 20);
    try {
      await service.installDebInBackground();
    } finally {
      clearInterval(release);
      autoUpdate.dispose();
    }

    expect(fs.readFileSync(runs, "utf8").trim()).toBe(`-i ${debPath}`);
    expect(service.install(true, true)).toBe(true);
    expect(app.relaunch).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(runs, "utf8").trim().split("\n")).toHaveLength(1);
  });

  it.each([
    { name: "falls back to apt-get -f when dpkg fails", aptExit: 0 },
    { name: "rejects when dpkg and the apt-get fallback both fail", aptExit: 1 },
  ])("$name", async ({ aptExit }) => {
    const dir = makeTempDir("ade-deb-signal-");
    const aptRuns = path.join(dir, "apt-runs");
    const { app, service, autoUpdate } = setup({
      dpkg: "echo 'dependency problems' >&2\nexit 1",
      "apt-get": `echo "$@" >> '${aptRuns}'\nexit ${aptExit}`,
    });

    try {
      const result = service.installDebInBackground();
      if (aptExit === 0) {
        await result;
      } else {
        await expect(result).rejects.toThrow(/exited with code 1/);
      }
      expect(fs.readFileSync(aptRuns, "utf8").trim()).toBe("install -f -y");
      expect(app.relaunch).not.toHaveBeenCalled();
    } finally {
      autoUpdate.dispose();
    }
  });
});

