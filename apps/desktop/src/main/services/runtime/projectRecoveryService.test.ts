import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expectNoJargon } from "../../../test/jargonGuard";
import { LOCAL_RELEASE_BUILD_OUTPUT_RUNTIME_MESSAGE } from "../../../shared/runtimeErrors";
import type { AdeLastFailureReport, AdeRecoveryErrorCode } from "../../../shared/types/recovery";
import type { Logger } from "../logging/logger";
import {
  ProjectRegistry,
  assertLocalProjectDataAvailable,
} from "../../../../../ade-cli/src/services/projects/projectRegistry";
import {
  createProjectRecoveryService,
  type ProjectRecoveryConnectionPool,
  type ProjectRecoveryServiceDeps,
} from "./projectRecoveryService";

const GIB = 1024 * 1024 * 1024;
const roots: string[] = [];

function tempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-project-recovery-"));
  roots.push(root);
  fs.mkdirSync(path.join(root, ".ade"), { recursive: true });
  return root;
}

const NOW = Date.parse("2026-07-12T12:01:00.000Z");

function logger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function status(overrides: Partial<ReturnType<ProjectRecoveryConnectionPool["getStatus"]>> = {}) {
  return {
    connectionState: "idle" as const,
    runtimeMode: "primary" as const,
    versionSkew: {
      state: "none" as const,
      appVersion: null,
      runtimeVersion: null,
      message: null,
      updatedAt: null,
    },
    serviceInstall: {
      state: "not_attempted" as const,
      attempted: false,
      path: null,
      message: null,
      exitCode: null,
      updatedAt: null,
    },
    serviceHealth: {
      state: "unknown" as const,
      installed: null,
      running: null,
      path: null,
      message: null,
      checkedAt: null,
    },
    ...overrides,
  };
}

function pool(statusValue = status()): ProjectRecoveryConnectionPool {
  return {
    getStatus: vi.fn(() => statusValue),
    getStatusAfterServiceProbe: vi.fn(async () => statusValue),
    installServiceBestEffort: vi.fn(async () => {}),
    uninstallServiceBestEffort: vi.fn(async () => {}),
    callSync: vi.fn(async () => ({ pong: true })) as unknown as ProjectRecoveryConnectionPool["callSync"],
    ensureProject: vi.fn(async () => ({ projectId: "project-1" } as any)),
    callActionForRoot: vi.fn(async () => ({ result: [] } as any)),
    removeProject: vi.fn(async () => {}),
  };
}

function failure(code: AdeRecoveryErrorCode, count = 1): AdeLastFailureReport {
  return {
    version: 1,
    code,
    message: `recorded ${code}`,
    at: "2026-07-12T12:00:00.000Z",
    component: "brain_startup",
    count,
    firstAt: "2026-07-12T11:59:00.000Z",
  };
}

function deps(overrides: Partial<ProjectRecoveryServiceDeps> = {}): ProjectRecoveryServiceDeps {
  const root = tempRoot();
  return {
    adeHome: root,
    logger: logger(),
    connectionPool: pool(),
    socketPath: path.join(root, "ade.sock"),
    statfs: vi.fn(async () => ({ bavail: 8 * GIB, bsize: 1 })),
    databaseSize: vi.fn(async () => 64 * 1024 * 1024),
    probeSocket: vi.fn(async () => false),
    pingEndpoint: vi.fn(async () => false),
    waitForSocketState: vi.fn(async (_socketPath, reachable) => reachable),
    stopService: vi.fn(async () => {}),
    quickCheck: vi.fn(async () => ({ healthy: true, detail: "ok" })),
    openDatabase: vi.fn(async () => ({ close: vi.fn() } as any)),
    readFailureReports: vi.fn(async () => ({ project: null, machine: null })),
    clearFailureReports: vi.fn(async () => {}),
    socketExists: vi.fn(() => false),
    now: () => NOW,
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("ProjectRecoveryService.diagnose", () => {
  it.each([
    {
      name: "healthy",
      expected: "healthy",
      canAutoRepair: false,
      overrides: { probeSocket: vi.fn(async () => true), pingEndpoint: vi.fn(async () => true) },
    },
    {
      name: "disk full",
      expected: "disk_full",
      canAutoRepair: true,
      overrides: { statfs: vi.fn(async () => ({ bavail: GIB / 2, bsize: 1 })) },
    },
    {
      name: "insufficient headroom",
      expected: "insufficient_headroom",
      canAutoRepair: true,
      overrides: { readFailureReports: vi.fn(async () => ({ project: failure("insufficient_headroom"), machine: null })) },
    },
    {
      name: "database repair",
      expected: "db_repair_needed",
      canAutoRepair: true,
      overrides: { quickCheck: vi.fn(async () => ({ healthy: false, detail: "malformed" })) },
    },
    {
      name: "crash loop",
      expected: "brain_crash_looping",
      canAutoRepair: true,
      overrides: { readFailureReports: vi.fn(async () => ({ project: failure("brain_crash_looping", 3), machine: null })) },
    },
    {
      name: "not installed",
      expected: "brain_not_installed",
      canAutoRepair: true,
      overrides: {
        connectionPool: pool(status({
          serviceHealth: { state: "not_installed", installed: false, running: false, path: null, message: null, checkedAt: null },
        })),
      },
    },
    {
      name: "stale endpoint",
      expected: "socket_stale_no_owner",
      canAutoRepair: true,
      overrides: { socketExists: vi.fn(() => true) },
    },
    {
      name: "other owner",
      expected: "socket_owned_by_other",
      canAutoRepair: false,
      overrides: { probeSocket: vi.fn(async () => true), pingEndpoint: vi.fn(async () => false) },
    },
    {
      name: "starting brain (service running, install just began, socket not up yet)",
      expected: "brain_starting",
      canAutoRepair: false,
      overrides: {
        connectionPool: pool(status({
          serviceInstall: {
            state: "installed", attempted: true, path: null, message: null, exitCode: null,
            updatedAt: new Date(NOW).toISOString(), starting: true,
            attemptStartedAt: new Date(NOW - 15_000).toISOString(),
          },
          serviceHealth: { state: "running", installed: true, running: true, path: null, message: null, checkedAt: null },
        })),
      },
    },
    {
      name: "brain still quiet long after its install began (installed, not running)",
      expected: "brain_not_running",
      canAutoRepair: true,
      overrides: {
        connectionPool: pool(status({
          serviceInstall: {
            state: "installed", attempted: true, path: null, message: null, exitCode: null,
            updatedAt: new Date(NOW).toISOString(), starting: true,
            attemptStartedAt: new Date(NOW - 10 * 60_000).toISOString(),
          },
          serviceHealth: { state: "installed", installed: true, running: false, path: null, message: null, checkedAt: null },
        })),
      },
    },
    {
      name: "macOS has ADE switched off under Allow in the Background",
      expected: "background_blocked",
      canAutoRepair: false,
      overrides: {
        connectionPool: pool(status({
          serviceInstall: {
            state: "failed", attempted: true, path: null, message: "blocked", exitCode: null,
            updatedAt: null, failureStep: "background_item_blocked",
          },
          serviceHealth: {
            state: "installed", installed: true, running: false, path: null, message: null, checkedAt: null,
            backgroundItem: "requires_approval",
          },
        })),
      },
    },
    {
      name: "unknown",
      expected: "unknown_failure",
      canAutoRepair: true,
      overrides: {},
    },
  ])("maps $name to plain-language diagnosis", async ({ expected, canAutoRepair, overrides }) => {
    const service = createProjectRecoveryService(deps(overrides));
    const diagnosis = await service.diagnose(tempRoot());

    expect(diagnosis.state).toBe(expected);
    expect(diagnosis.canAutoRepair).toBe(canAutoRepair);
    expectNoJargon(`${diagnosis.headline} ${diagnosis.body}`);
  });

  it("calls a bound-but-not-yet-answering brain starting, not another program's socket", async () => {
    // The brain binds its RPC socket before it can answer `ade/initialize`, so
    // reachable-but-silent is its own boot window, not a stranger's socket.
    const service = createProjectRecoveryService(deps({
      probeSocket: vi.fn(async () => true),
      pingEndpoint: vi.fn(async () => false),
      connectionPool: pool(status({
        serviceInstall: {
          state: "installed", attempted: true, path: null, message: null, exitCode: null,
          updatedAt: new Date(NOW).toISOString(), starting: true,
          attemptStartedAt: new Date(NOW - 15_000).toISOString(),
        },
        serviceHealth: { state: "running", installed: true, running: true, path: null, message: null, checkedAt: null },
      })),
    }));

    const diagnosis = await service.diagnose(tempRoot());

    expect(diagnosis.state).toBe("brain_starting");
    expect(diagnosis.canAutoRepair).toBe(false);
  });

  it("does not classify a future install timestamp as brain_starting", async () => {
    // A clock that moved backwards after the attempt was recorded leaves a
    // stamp in the future. Only the upper bound was checked, so it read as
    // "always starting" and suppressed repair until the clock caught up.
    const service = createProjectRecoveryService(deps({
      connectionPool: pool(status({
        serviceInstall: {
          state: "installed", attempted: true, path: null, message: null, exitCode: null,
          updatedAt: new Date(NOW).toISOString(), starting: true,
          attemptStartedAt: new Date(NOW + 60 * 60_000).toISOString(),
        },
        serviceHealth: { state: "running", installed: true, running: true, path: null, message: null, checkedAt: null },
      })),
    }));

    const diagnosis = await service.diagnose(tempRoot());

    // The concrete state matters: "not brain_starting" would pass for any
    // wrong answer, and the point of the fix is that the stuck project falls
    // through to a diagnosis Repair is allowed to act on.
    expect(diagnosis.state).toBe("unknown_failure");
    expect(diagnosis.canAutoRepair).toBe(true);
  });

  it("does not report a healthy answering brain as broken over a fresh sync-host failure", async () => {
    const syncHostFailure: AdeLastFailureReport = {
      ...failure("socket_owned_by_other"),
      component: "sync_host",
    };
    const service = createProjectRecoveryService(deps({
      probeSocket: vi.fn(async () => true),
      pingEndpoint: vi.fn(async () => true),
      readFailureReports: vi.fn(async () => ({ project: null, machine: syncHostFailure })),
    }));

    const diagnosis = await service.diagnose(tempRoot());

    expect(diagnosis.state).toBe("healthy");
    // Still reported, just not treated as a reason to repair.
    expect(diagnosis.lastFailure?.component).toBe("sync_host");
  });

  it("still repairs on a fresh sync-host failure when the brain does not answer", async () => {
    const syncHostFailure: AdeLastFailureReport = {
      ...failure("socket_owned_by_other"),
      component: "sync_host",
    };
    const service = createProjectRecoveryService(deps({
      readFailureReports: vi.fn(async () => ({ project: null, machine: syncHostFailure })),
    }));

    const diagnosis = await service.diagnose(tempRoot());

    expect(diagnosis.state).toBe("socket_owned_by_other");
  });

  it("announces a terminal diagnosis with the code that produced it", async () => {
    const onTerminalDiagnosis = vi.fn();
    const service = createProjectRecoveryService(deps({
      statfs: vi.fn(async () => ({ bavail: GIB / 2, bsize: 1 })),
      onTerminalDiagnosis,
    }));
    const root = tempRoot();

    await service.diagnose(root);

    expect(onTerminalDiagnosis).toHaveBeenCalledWith({ code: "disk_full", projectRoot: root });
  });

  it("stays quiet for a healthy project and for a brain that is still starting", async () => {
    const onTerminalDiagnosis = vi.fn();
    const healthy = createProjectRecoveryService(deps({
      probeSocket: vi.fn(async () => true),
      pingEndpoint: vi.fn(async () => true),
      onTerminalDiagnosis,
    }));
    await healthy.diagnose(tempRoot());

    const starting = createProjectRecoveryService(deps({
      connectionPool: pool(status({
        serviceHealth: {
          state: "running" as const,
          installed: true,
          running: true,
          path: null,
          message: null,
          checkedAt: null,
        },
        serviceInstall: {
          state: "installed" as const,
          attempted: true,
          path: null,
          message: null,
          exitCode: null,
          updatedAt: null,
          attemptStartedAt: new Date(NOW - 1_000).toISOString(),
        },
      })),
      onTerminalDiagnosis,
    }));
    const startingDiagnosis = await starting.diagnose(tempRoot());

    expect(startingDiagnosis.state).toBe("brain_starting");
    // A booting brain is not a failure yet; reporting it would spend the day's
    // budget on something that fixes itself seconds later.
    expect(onTerminalDiagnosis).not.toHaveBeenCalled();
  });

  it("keeps the diagnosis when the listener throws", async () => {
    const service = createProjectRecoveryService(deps({
      statfs: vi.fn(async () => ({ bavail: GIB / 2, bsize: 1 })),
      onTerminalDiagnosis: () => {
        throw new Error("listener exploded");
      },
    }));

    await expect(service.diagnose(tempRoot())).resolves.toMatchObject({ state: "disk_full" });
  });
});

describe("ProjectRecoveryService.repair", () => {
  it("runs every step in order, clears failure reports, and counts fixture chats", async () => {
    const projectRoot = tempRoot();
    const sessionsDir = path.join(projectRoot, ".ade", "cache", "chat-sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    for (let index = 0; index < 5; index += 1) {
      fs.writeFileSync(path.join(sessionsDir, `session-${index}.json`), JSON.stringify({
        id: `session-${index}`,
        ...(index < 2 ? { continuityRecovery: { state: "required" } } : {}),
      }));
    }
    const clearFailureReports = vi.fn(async () => {});
    const service = createProjectRecoveryService(deps({ clearFailureReports }));
    const onStep = vi.fn();

    const report = await service.repair(projectRoot, { onStep });

    expect(report).toMatchObject({
      ok: true,
      dbHealthy: true,
      chatsTotal: 5,
      chatsNeedingAttention: 2,
      filesRemoved: 0,
    });
    expect(report.steps.map((step) => step.id)).toEqual([
      "check_space",
      "stop_service",
      "validate_database",
      "resolve_migrations",
      "restart_service",
      "verify_endpoint",
      "verify_project_rpc",
      "reconcile_chats",
    ]);
    expect(report.steps.every((step) => step.status === "ok")).toBe(true);
    expect(onStep).toHaveBeenCalledTimes(8);
    expect(clearFailureReports).toHaveBeenCalledWith(projectRoot);
  });

  it("stops at storage when there is too little free space", async () => {
    const openDatabase = vi.fn(async () => ({ close: vi.fn() } as any));
    const service = createProjectRecoveryService(deps({
      statfs: vi.fn(async () => ({ bavail: 8 * 1024 * 1024, bsize: 1 })),
      openDatabase,
    }));

    const report = await service.repair(tempRoot());

    expect(report.ok).toBe(false);
    expect(report.steps[0]).toMatchObject({ id: "check_space", status: "failed" });
    expect(report.steps.slice(1).every((step) => step.status === "skipped")).toBe(true);
    expect(report.nextAction).toMatch(/\d+ GB/);
    expect(openDatabase).not.toHaveBeenCalled();
  });

  it("does not infer endpoint ownership from service health", async () => {
    const service = createProjectRecoveryService(deps({
      connectionPool: pool(status({
        serviceHealth: {
          state: "running", installed: true, running: true,
          path: null, message: null, checkedAt: new Date(NOW).toISOString(),
        },
      })),
      probeSocket: vi.fn(async () => true),
      pingEndpoint: vi.fn(async () => false),
    }));

    const diagnosis = await service.diagnose(tempRoot());

    expect(diagnosis.state).toBe("socket_owned_by_other");
    expect(diagnosis.canAutoRepair).toBe(false);
  });

  it("reinstalls the service when an unresponsive foreign endpoint does not release", async () => {
    const connectionPool = pool(status({
      serviceHealth: { state: "running", installed: true, running: true, path: null, message: null, checkedAt: null },
    }));
    const service = createProjectRecoveryService(deps({
      connectionPool,
      probeSocket: vi.fn(async () => true),
      pingEndpoint: vi.fn(async () => false),
      waitForSocketState: vi.fn(async () => false),
      stopService: undefined,
    }));

    const report = await service.repair(tempRoot());

    expect(connectionPool.uninstallServiceBestEffort).toHaveBeenCalledTimes(1);
    expect(connectionPool.installServiceBestEffort).toHaveBeenCalledTimes(1);
    expect(report.steps[1]).toMatchObject({ id: "stop_service", status: "failed" });
    expect(report.failureCode).toBe("socket_owned_by_other");
  });

  it("stops this machine's own service when the endpoint will not identify itself", async () => {
    // The only lever repair has over the endpoint is this machine's service,
    // and a wedged brain cannot answer `ping`. Refusing to stop on a failed
    // identity check stranded the very brain repair exists to clear.
    const stopService = vi.fn(async () => {});
    const service = createProjectRecoveryService(deps({
      connectionPool: pool(status({
        serviceHealth: {
          state: "running", installed: true, running: true,
          path: null, message: null, checkedAt: new Date(NOW).toISOString(),
        },
      })),
      probeSocket: vi.fn(async () => true),
      pingEndpoint: vi.fn(async () => false),
      stopService,
      waitForSocketState: vi.fn(async () => true),
    }));

    const report = await service.repair(tempRoot());

    expect(stopService).toHaveBeenCalledTimes(1);
    expect(report.steps[1]).toMatchObject({ id: "stop_service", status: "ok" });
    expect(report.ok).toBe(true);
  });

  it("does not touch the database when exclusive ownership cannot be verified", async () => {
    const openDatabase = vi.fn(async () => ({ close: vi.fn() } as any));
    const service = createProjectRecoveryService(deps({
      probeSocket: vi.fn(async () => true),
      pingEndpoint: vi.fn(async () => true),
      waitForSocketState: vi.fn(async () => false),
      openDatabase,
    }));

    const report = await service.repair(tempRoot());

    expect(report.steps[1]).toMatchObject({ id: "stop_service", status: "failed" });
    expect(report.failureCode).toBe("socket_owned_by_other");
    expect(openDatabase).not.toHaveBeenCalled();
  });

  it("stops the service before database work and reinstalls only after it finishes", async () => {
    const order: string[] = [];
    const connectionPool = pool();
    vi.mocked(connectionPool.installServiceBestEffort).mockImplementation(async () => {
      order.push("install");
    });
    const service = createProjectRecoveryService(deps({
      connectionPool,
      probeSocket: vi.fn(async () => true),
      pingEndpoint: vi.fn(async () => true),
      stopService: vi.fn(async () => {
        order.push("stop");
      }),
      waitForSocketState: vi.fn(async (_socketPath, reachable) => {
        order.push(`wait:${reachable}`);
        return true;
      }),
      quickCheck: vi.fn(async () => {
        order.push("quick-check");
        return { healthy: true, detail: "ok" };
      }),
      openDatabase: vi.fn(async () => {
        order.push("open-database");
        return { close: vi.fn() } as any;
      }),
    }));

    const report = await service.repair(tempRoot());

    expect(report.ok).toBe(true);
    expect(order).toEqual([
      "stop",
      "wait:false",
      "quick-check",
      "open-database",
      "install",
      "wait:true",
    ]);
    expect(connectionPool.installServiceBestEffort).toHaveBeenCalledTimes(1);
  });

  it("surfaces classified migration failures and skips later steps", async () => {
    const migrationError = Object.assign(new Error("unrecognized interrupted save"), {
      code: "migration_unknown_state",
    });
    const service = createProjectRecoveryService(deps({
      openDatabase: vi.fn(async () => { throw migrationError; }),
    }));

    const report = await service.repair(tempRoot());

    expect(report.failureCode).toBe("migration_unknown_state");
    expect(report.steps[3]).toMatchObject({ id: "resolve_migrations", status: "failed" });
    expect(report.steps.slice(4).every((step) => step.status === "skipped")).toBe(true);
    expect(report.nextAction).toContain("Nothing was deleted");
  });
});

describe("ProjectRecoveryService.restartBrain", () => {
  const installedPool = () =>
    pool(status({
      serviceInstall: {
        state: "installed",
        attempted: true,
        path: "com.ade.runtime",
        message: "ADE service login item is installed.",
        exitCode: 0,
        updatedAt: null,
      },
    }));

  it("forces the service install and resolves once the brain answers a ping", async () => {
    const connectionPool = installedPool();
    const service = createProjectRecoveryService(deps({ connectionPool }));

    await expect(service.restartBrain()).resolves.toBeUndefined();

    expect(connectionPool.installServiceBestEffort).toHaveBeenCalledWith({ forceRestart: true });
    // The ping is explicitly bounded: the RPC client's default is 10 minutes,
    // which would park this call — and any repair waiting on it — on a brain
    // that binds the socket but never answers.
    expect(connectionPool.callSync).toHaveBeenCalledWith("ping", {}, { timeoutMs: 90_000 });
  });

  const installStatusPool = (
    state: "skipped" | "failed",
    message: string,
  ): ProjectRecoveryConnectionPool =>
    // installServiceBestEffort never rejects and can resolve having done
    // nothing, so a silent no-op has to be caught from the status.
    pool(status({
      serviceInstall: {
        state,
        attempted: state === "failed",
        path: null,
        message,
        exitCode: null,
        updatedAt: null,
      },
    }));

  it("throws the installer's own message when the install fails", async () => {
    const connectionPool = installStatusPool("failed", "launchctl bootstrap failed");
    const service = createProjectRecoveryService(deps({ connectionPool }));

    await expect(service.restartBrain()).rejects.toThrow("launchctl bootstrap failed");
    expect(connectionPool.callSync).not.toHaveBeenCalled();
  });

  it("explains a deliberate skip in user copy instead of the installer's log line", async () => {
    // Forcing past the skip would downgrade a newer running brain, so the
    // remedy is to restart ADE — and the log line never becomes the sentence.
    const connectionPool = installStatusPool(
      "skipped",
      "Skipped ADE service install because a newer ADE brain is already running.",
    );
    const service = createProjectRecoveryService(deps({ connectionPool }));

    const rejection = await service.restartBrain().then(
      () => new Error("restartBrain resolved instead of rejecting."),
      (reason: unknown) => reason as Error,
    );

    expect(rejection.message).toBe(
      "A newer version of DAEX is already running. Restart DAEX to switch to it.",
    );
    expect(connectionPool.callSync).not.toHaveBeenCalled();
  });

  it("keeps the release-build block's own instructions, which already read as copy", async () => {
    const connectionPool = installStatusPool("skipped", LOCAL_RELEASE_BUILD_OUTPUT_RUNTIME_MESSAGE);
    const service = createProjectRecoveryService(deps({ connectionPool }));

    await expect(service.restartBrain()).rejects.toThrow(LOCAL_RELEASE_BUILD_OUTPUT_RUNTIME_MESSAGE);
  });

  it("tells the person to turn ADE back on in System Settings when macOS blocks it", async () => {
    // A failed install whose step is background_item_blocked short-circuits the
    // restart budget: waiting it out only delays the one sentence that helps.
    const connectionPool = pool(status({
      serviceInstall: {
        state: "failed", attempted: true, path: null, message: "blocked", exitCode: null,
        updatedAt: null, failureStep: "background_item_blocked",
      },
    }));
    const service = createProjectRecoveryService(deps({ connectionPool }));

    await expect(service.restartBrain()).rejects.toThrow(/Allow in the Background/);
    expect(connectionPool.callSync).not.toHaveBeenCalled();
  });

  it("throws when the replacement brain never rebinds the socket", async () => {
    const connectionPool = installedPool();
    const service = createProjectRecoveryService(deps({
      connectionPool,
      waitForSocketState: vi.fn(async () => false),
    }));

    await expect(service.restartBrain()).rejects.toThrow("didn't start again");
    expect(connectionPool.callSync).not.toHaveBeenCalled();
  });

  it("throws when the restarted brain does not answer the ping", async () => {
    const connectionPool = installedPool();
    vi.mocked(connectionPool.callSync).mockRejectedValue(new Error("socket closed"));
    const service = createProjectRecoveryService(deps({ connectionPool }));

    await expect(service.restartBrain()).rejects.toThrow("socket closed");
  });

  it("refuses to reinstall the brain while a repair owns the database, and works again after", async () => {
    // repair() stops the service and then does exclusive database work; a
    // renderer-triggered restart landing mid-window would put a writer back.
    const connectionPool = installedPool();
    let reachedDatabaseWork = (): void => {};
    let releaseDatabaseWork = (): void => {};
    const databaseWorkStarted = new Promise<void>((resolve) => { reachedDatabaseWork = resolve; });
    const databaseWorkBlocked = new Promise<void>((resolve) => { releaseDatabaseWork = resolve; });
    const service = createProjectRecoveryService(deps({
      connectionPool,
      quickCheck: vi.fn(async () => {
        reachedDatabaseWork();
        await databaseWorkBlocked;
        return { healthy: true, detail: "ok" };
      }),
    }));

    const repair = service.repair(tempRoot());
    await databaseWorkStarted;

    await expect(service.restartBrain()).rejects.toThrow("Recovery is already running.");
    expect(connectionPool.installServiceBestEffort).not.toHaveBeenCalled();

    releaseDatabaseWork();
    await expect(repair).resolves.toMatchObject({ ok: true });
    await expect(service.restartBrain()).resolves.toBeUndefined();
    expect(connectionPool.installServiceBestEffort).toHaveBeenCalledWith({ forceRestart: true });
  });

  it("waits for an in-flight restart before repair takes the database", async () => {
    // The other direction of the same invariant: a restart that began before
    // repair() was called must finish its install before repair stops the
    // service, or the queued install rebinds a brain during exclusive DB work.
    const connectionPool = installedPool();
    let releaseInstall = (): void => {};
    let installStarted = (): void => {};
    const installBlocked = new Promise<void>((resolve) => { releaseInstall = resolve; });
    const installRunning = new Promise<void>((resolve) => { installStarted = resolve; });
    vi.mocked(connectionPool.installServiceBestEffort).mockImplementation(async () => {
      installStarted();
      await installBlocked;
    });
    const quickCheck = vi.fn(async () => ({ healthy: true, detail: "ok" }));
    const service = createProjectRecoveryService(deps({ connectionPool, quickCheck }));

    const restart = service.restartBrain();
    await installRunning;
    const repair = service.repair(tempRoot());
    // Repair must be parked on the restart, not already owning the database.
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(quickCheck).not.toHaveBeenCalled();

    releaseInstall();
    await expect(restart).resolves.toBeUndefined();
    await expect(repair).resolves.toMatchObject({ ok: true });
    expect(quickCheck).toHaveBeenCalled();
  });

  it("still runs repair when the in-flight restart it waited on failed", async () => {
    // Recovery is the user's last resort: a rejected restart must not take the
    // repair run down with it.
    const connectionPool = installStatusPool("failed", "launchctl bootstrap failed");
    let releaseInstall = (): void => {};
    let installStarted = (): void => {};
    const installBlocked = new Promise<void>((resolve) => { releaseInstall = resolve; });
    const installRunning = new Promise<void>((resolve) => { installStarted = resolve; });
    vi.mocked(connectionPool.installServiceBestEffort).mockImplementation(async () => {
      installStarted();
      await installBlocked;
    });
    const service = createProjectRecoveryService(deps({ connectionPool }));

    const restart = service.restartBrain();
    await installRunning;
    const repair = service.repair(tempRoot());
    releaseInstall();

    await expect(restart).rejects.toThrow("launchctl bootstrap failed");
    await expect(repair).resolves.toMatchObject({ ok: true });
  });
});

// Missing project data, end to end through the service: a real registry and
// identity file under a temporary ADE home, and the Trash inside a temporary
// home directory. Only the connection pool and the window close are faked.
// Not on Windows: its Recycle Bin is `<drive>\$Recycle.Bin`, which a test
// cannot place in a temporary folder; recycleBinRecord.test.ts pins its record
// format.
describe.skipIf(process.platform === "win32")("ProjectRecoveryService project data", () => {
  function machine() {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-project-data-"));
    roots.push(home);
    // The Trash lives under the user's home: never let a test reach the real one.
    vi.spyOn(os, "homedir").mockReturnValue(home);
    vi.stubEnv("XDG_DATA_HOME", path.join(home, ".local", "share"));
    vi.stubEnv("ADE_HOME", path.join(home, ".ade-machine"));
    const trash = process.platform === "darwin"
      ? path.join(home, ".Trash")
      : path.join(home, ".local", "share", "Trash", "files");
    fs.mkdirSync(trash, { recursive: true });
    const projectRoot = fs.realpathSync(fs.mkdtempSync(path.join(home, "project-")));
    const adeDir = path.join(projectRoot, ".ade");
    fs.mkdirSync(path.join(adeDir, "secrets"), { recursive: true });
    fs.writeFileSync(path.join(adeDir, "ade.db"), "original database");
    fs.writeFileSync(path.join(adeDir, "secrets", "machine-key"), "original key");
    const record = new ProjectRegistry().add(projectRoot);
    const connectionPool = pool();
    const closeProject = vi.fn(async () => {});
    const service = createProjectRecoveryService(deps({ connectionPool, closeProject }));
    return { trash, projectRoot, adeDir, record, connectionPool, closeProject, service };
  }

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("restores trashed data the original way round and lets go of the project", async () => {
    const { trash, projectRoot, adeDir, record, connectionPool, closeProject, service } = machine();
    fs.renameSync(adeDir, path.join(trash, ".ade"));
    // ADE wrote a new key while the data was gone.
    fs.mkdirSync(path.join(adeDir, "secrets"), { recursive: true });
    fs.writeFileSync(path.join(adeDir, "secrets", "machine-key"), "key written meanwhile");

    const diagnosis = await service.diagnose(projectRoot);
    expect(diagnosis).toMatchObject({ state: "data_missing", code: "project_data_missing", restoreAvailable: true });

    await expect(service.restoreProjectData(projectRoot)).resolves.toEqual({ restored: true });
    expect(fs.readFileSync(path.join(adeDir, "ade.db"), "utf8")).toBe("original database");
    expect(fs.readFileSync(path.join(adeDir, "secrets", "machine-key"), "utf8")).toBe("original key");
    expect(fs.readFileSync(path.join(trash, ".ade", "secrets", "machine-key.created-while-missing"), "utf8"))
      .toBe("key written meanwhile");
    expect(closeProject).toHaveBeenCalledWith(projectRoot);
    expect(connectionPool.removeProject).toHaveBeenCalledWith(projectRoot, record.projectId);
  });

  it("leaves no empty trashed folder behind when the restore needed no merge clashes", async () => {
    const { trash, projectRoot, adeDir, service } = machine();
    fs.renameSync(adeDir, path.join(trash, ".ade"));
    // Only a folder git brought back; nothing clashes.
    fs.mkdirSync(adeDir);

    await expect(service.restoreProjectData(projectRoot)).resolves.toEqual({ restored: true });
    expect(fs.readFileSync(path.join(adeDir, "ade.db"), "utf8")).toBe("original database");
    expect(fs.existsSync(path.join(trash, ".ade"))).toBe(false);
  });

  it("starts fresh even when the background service keeps the project's record", async () => {
    const { projectRoot, adeDir, record, connectionPool, closeProject, service } = machine();
    fs.rmSync(adeDir, { recursive: true });

    expect(await service.diagnose(projectRoot)).toMatchObject({ state: "data_missing", restoreAvailable: false });
    await service.startFresh(projectRoot);

    expect(closeProject).toHaveBeenCalledWith(projectRoot);
    expect(connectionPool.removeProject).toHaveBeenCalledWith(projectRoot, record.projectId);
    // The faked pool removed nothing, so the record survives; the project
    // still opens with new data.
    expect(new ProjectRegistry().get(record.projectId)).not.toBeNull();
    // New data goes in a folder under the new name; the old one stays gone.
    expect(fs.existsSync(path.join(projectRoot, ".daex"))).toBe(true);
    expect(fs.existsSync(adeDir)).toBe(false);
    expect(() => assertLocalProjectDataAvailable(projectRoot)).not.toThrow();
    expect((await service.diagnose(projectRoot)).state).not.toBe("data_missing");
  });

  it("never recreates a project folder that is gone", async () => {
    const { projectRoot, connectionPool, closeProject, service } = machine();
    fs.rmSync(projectRoot, { recursive: true });

    expect(await service.diagnose(projectRoot)).toMatchObject({
      state: "data_missing",
      projectFolderMissing: true,
      restoreAvailable: false,
    });
    await expect(service.restoreProjectData(projectRoot)).resolves.toMatchObject({ restored: false });
    await expect(service.startFresh(projectRoot)).rejects.toThrow();
    await expect(service.repair(projectRoot)).resolves.toMatchObject({ ok: false, failureCode: "project_data_missing" });

    expect(fs.existsSync(projectRoot)).toBe(false);
    expect(closeProject).not.toHaveBeenCalled();
    expect(connectionPool.removeProject).not.toHaveBeenCalled();
  });
});
