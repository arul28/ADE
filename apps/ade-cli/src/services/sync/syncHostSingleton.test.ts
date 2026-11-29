import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  acquireSyncHostSingleton,
  defaultProcessMatchesOwner,
  buildQuitCommand,
  detectSyncHostSingletonConflict,
  detectSyncHostSingletonConflictAsync,
  formatSyncHostSingletonConflictMessage,
  holdsSyncHostSingleton,
  isSameChannelSyncHostOwner,
  looksLikeAdeWindowsSyncHostProcess,
  onSyncHostSingletonAuthorityChanged,
  type SyncHostSingletonOwner,
} from "./syncHostSingleton";
import { buildWindowsListeningPortHolderQueryArgs } from "./windowsPortHolders";
import { windowsScaledTimeout } from "../../../vitest.timeouts";

// The real birth-time read is a PowerShell start on Windows (seconds on a busy
// machine). Only the test about that clock reads it; the others take this one.
const readOwnProcessStartTimeMs = () => Date.parse("2026-06-09T00:00:00.000Z");

const originalTestMode = process.env.ADE_SYNC_HOST_SINGLETON_TEST_MODE;
const originalLockPath = process.env.ADE_SYNC_HOST_LOCK_PATH;
const tempDirs: string[] = [];

beforeEach(() => {
  process.env.ADE_SYNC_HOST_SINGLETON_TEST_MODE = "1";
  delete process.env.ADE_SYNC_HOST_LOCK_PATH;
});

afterEach(() => {
  if (originalTestMode === undefined) delete process.env.ADE_SYNC_HOST_SINGLETON_TEST_MODE;
  else process.env.ADE_SYNC_HOST_SINGLETON_TEST_MODE = originalTestMode;
  if (originalLockPath === undefined) delete process.env.ADE_SYNC_HOST_LOCK_PATH;
  else process.env.ADE_SYNC_HOST_LOCK_PATH = originalLockPath;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempLockPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-sync-host-singleton-"));
  tempDirs.push(dir);
  return path.join(dir, "sync-host.json");
}

function owner(overrides: Partial<SyncHostSingletonOwner> = {}): SyncHostSingletonOwner {
  const now = "2026-06-09T00:00:00.000Z";
  return {
    id: "owner-1",
    pid: 1234,
    port: 8801,
    appName: "ADE",
    packageChannel: null,
    adeHome: path.join(os.homedir(), ".ade"),
    serviceName: "com.ade.runtime",
    socketPath: path.join(os.homedir(), ".ade", "sock", "ade.sock"),
    projectRoot: "/Users/admin/Projects/ADE",
    commandLine: "/Applications/ADE.app/Contents/MacOS/ADE /Applications/ADE.app/Contents/Resources/ade-cli/cli.cjs serve",
    processStartedAt: "2026-06-09T00:00:00.000Z",
    quitCommand: `ADE_HOME='${path.join(os.homedir(), ".ade")}' '/Applications/ADE.app/Contents/Resources/ade-cli/bin/ade' brain stop --text`,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function writeLock(lockPath: string, lockOwner: SyncHostSingletonOwner): void {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  fs.writeFileSync(
    lockPath,
    `${JSON.stringify({ version: 1, owner: lockOwner }, null, 2)}\n`,
    "utf8",
  );
}

describe("sync host singleton", () => {
  it("reports an active lock conflict with the command to stop the existing brain", () => {
    const lockPath = tempLockPath();
    const lockOwner = owner();
    writeLock(lockPath, lockOwner);

    const conflict = detectSyncHostSingletonConflict({
      lockPath,
      pidAlive: (pid) => pid === lockOwner.pid,
      processMatchesOwner: () => true,
      scanListeners: () => [],
      platform: "darwin",
    });

    expect(conflict).toMatchObject({
      reason: "lock",
      owner: {
        pid: lockOwner.pid,
        port: lockOwner.port,
        appName: "ADE",
      },
    });
    expect(formatSyncHostSingletonConflictMessage(conflict!)).toContain(
      "Another DAEX brain is already hosting mobile sync on port 8801.",
    );
    expect(formatSyncHostSingletonConflictMessage(conflict!)).toContain(
      "/Applications/ADE.app/Contents/Resources/ade-cli/bin/ade' brain stop --text",
    );
    expect(formatSyncHostSingletonConflictMessage(conflict!)).toContain(
      `/bin/kill ${lockOwner.pid} 2>/dev/null || true`,
    );
  });

  it("reports an ADE listener conflict when no lock exists", () => {
    const lockPath = tempLockPath();
    const betaOwner = owner({
      id: "legacy-4321-8804",
      pid: 4321,
      port: 8804,
      appName: "ADE Beta",
      packageChannel: "beta",
      quitCommand: "ADE_PACKAGE_CHANNEL=beta ADE_HOME='/Users/example/.ade-beta' '/Applications/ADE Beta.app/Contents/Resources/ade-cli/bin/ade-beta' brain stop --text",
    });

    const conflict = detectSyncHostSingletonConflict({
      lockPath,
      pidAlive: (pid) => pid === betaOwner.pid,
      scanListeners: () => [betaOwner],
    });

    expect(conflict).toMatchObject({
      reason: "listener",
      owner: {
        pid: betaOwner.pid,
        port: betaOwner.port,
        appName: "ADE Beta",
      },
    });
  });

  // The lock WRITES a birth time and `defaultProcessMatchesOwner` READS one
  // back to reject PID reuse. They used to come from different clocks — Node
  // bootstrap time on the write, OS exec time on the read — so a live owner
  // could look like a recycled pid and have its lock unlinked. This pins the
  // round trip: whatever the lease records must still identify this process.
  // The real birth-time read: a PowerShell start on Windows. Its ceiling is a guard, not a wait.
  it("records a birth time the identity check accepts for this process", () => {
    const lockPath = tempLockPath();
    const lease = acquireSyncHostSingleton({ port: 8787, projectRoot: null }, { lockPath });
    try {
      expect(lease.owner.pid).toBe(process.pid);
      expect(lease.owner.processStartedAt).toBeTruthy();
      expect(Number.isFinite(Date.parse(lease.owner.processStartedAt ?? ""))).toBe(true);
      // `null` means the platform cannot tell; `false` would mean this live
      // process failed its own identity check, which is the bug.
      expect(defaultProcessMatchesOwner(lease.owner)).not.toBe(false);
    } finally {
      lease.dispose();
    }
  }, windowsScaledTimeout(15_000));

  // The birth-time probe can fail or time out (a 2s PowerShell budget on a
  // Defender-contended Windows box did it routinely). Falling back to
  // `Date.now() - uptime()` wrote Node bootstrap time while the reader asks the
  // OS for exec time, so the live owner failed its OWN matcher and
  // `activeLockConflict` unlinked a live brain's lock as PID reuse.
  it("records no birth identity when the probe fails, never a wrong-clock one", () => {
    const lockPath = tempLockPath();
    const lease = acquireSyncHostSingleton(
      { port: 8787, projectRoot: null },
      { lockPath, readOwnProcessStartTimeMs: () => null },
    );
    try {
      expect(lease.owner.processStartedAt).toBeNull();
      // `false` is the verdict that unlinks. A failed probe must never produce
      // a record its own matcher rejects.
      expect(defaultProcessMatchesOwner(lease.owner)).not.toBe(false);
    } finally {
      lease.dispose();
    }

    // ...and such a lock, held by another live brain, survives detection.
    const otherLockPath = tempLockPath();
    writeLock(otherLockPath, owner({ pid: 4242, processStartedAt: null }));
    expect(detectSyncHostSingletonConflict({
      lockPath: otherLockPath,
      pidAlive: () => true,
      skipListenerScan: true,
    })).toMatchObject({ reason: "lock", owner: { pid: 4242 } });
    expect(fs.existsSync(otherLockPath)).toBe(true);
  });

  // The listener scan shells out synchronously (`lsof`, or PowerShell on a 15s
  // budget). The hello path and the per-command failure path run it for every
  // reconnect and every failing command while a host is down, which is exactly
  // the storm that wedges the brain. Those callers pass `skipListenerScan`.
  it("skips the synchronous listener scan when the caller opts out", () => {
    const lockPath = tempLockPath();
    let scans = 0;
    const scanListeners = () => {
      scans += 1;
      return [];
    };

    expect(detectSyncHostSingletonConflict({
      lockPath,
      pidAlive: () => false,
      scanListeners,
      skipListenerScan: true,
    })).toBeNull();
    expect(scans).toBe(0);

    // And still runs it for the explicit diagnose path, which is allowed to pay.
    expect(detectSyncHostSingletonConflict({
      lockPath,
      pidAlive: () => false,
      scanListeners,
    })).toBeNull();
    expect(scans).toBe(1);
  });

  it("cleans malformed stale locks before acquiring a new lease", () => {
    const lockPath = tempLockPath();
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(lockPath, "not-json\n", "utf8");

    const lease = acquireSyncHostSingleton(
      { projectRoot: "/Users/admin/Projects/ADE" },
      {
        lockPath,
        pidAlive: () => false,
        scanListeners: () => [],
        readOwnProcessStartTimeMs,
      },
    );

    const parsed = JSON.parse(fs.readFileSync(lockPath, "utf8")) as { owner: SyncHostSingletonOwner };
    expect(parsed.owner.pid).toBe(process.pid);
    expect(parsed.owner.projectRoot).toBe(path.resolve("/Users/admin/Projects/ADE"));

    lease.dispose();
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it("updates the owned lock with the resolved port", () => {
    const lockPath = tempLockPath();
    const lease = acquireSyncHostSingleton(
      { projectRoot: "/Users/admin/Projects/ADE" },
      {
        lockPath,
        pidAlive: () => false,
        scanListeners: () => [],
        readOwnProcessStartTimeMs,
      },
    );

    lease.updatePort(8804);

    const parsed = JSON.parse(fs.readFileSync(lockPath, "utf8")) as { owner: SyncHostSingletonOwner };
    expect(parsed.owner.port).toBe(8804);
    expect(parsed.owner.id).toBe(lease.owner.id);

    lease.dispose();
    expect(fs.existsSync(lockPath)).toBe(false);
  });
});

describe("sync host authority", () => {
  const acquire = (lockPath: string) =>
    acquireSyncHostSingleton(
      { projectRoot: "/Users/admin/Projects/ADE" },
      { lockPath, pidAlive: () => false, scanListeners: () => [], readOwnProcessStartTimeMs },
    );

  it("reports authority only while a lease is held", () => {
    expect(holdsSyncHostSingleton()).toBe(false);
    const lease = acquire(tempLockPath());
    expect(holdsSyncHostSingleton()).toBe(true);
    lease.dispose();
    expect(holdsSyncHostSingleton()).toBe(false);
  });

  it("notifies subscribers on authority transitions only", () => {
    const seen: boolean[] = [];
    const unsubscribe = onSyncHostSingletonAuthorityChanged((held) => seen.push(held));

    const first = acquire(tempLockPath());
    const second = acquire(tempLockPath());
    // Two leases, one transition: subsystems care about "is it me", not "how
    // many scopes".
    expect(seen).toEqual([true]);

    first.dispose();
    expect(seen).toEqual([true]);
    second.dispose();
    expect(seen).toEqual([true, false]);

    unsubscribe();
    acquire(tempLockPath()).dispose();
    expect(seen).toEqual([true, false]);
  });

  it("survives a throwing subscriber", () => {
    const unsubscribe = onSyncHostSingletonAuthorityChanged(() => {
      throw new Error("subscriber exploded");
    });
    const lease = acquire(tempLockPath());
    expect(holdsSyncHostSingleton()).toBe(true);
    lease.dispose();
    expect(holdsSyncHostSingleton()).toBe(false);
    unsubscribe();
  });

  // The brain's machine-level lease and a project scope's own can both be held
  // by one process for a moment, and either may take the lock file last. When
  // the one the file names is released, the file must name the other: a
  // missing file lets a second brain take sync while this one still hosts.
  it("keeps the lock file naming a lease this process still holds", () => {
    const lockPath = tempLockPath();
    const lockOwnerId = () =>
      (JSON.parse(fs.readFileSync(lockPath, "utf8")) as { owner: SyncHostSingletonOwner }).owner.id;
    const scope = acquire(lockPath);
    const brain = acquire(lockPath);
    expect(lockOwnerId()).toBe(brain.owner.id);

    brain.dispose();
    expect(lockOwnerId()).toBe(scope.owner.id);

    scope.dispose();
    expect(fs.existsSync(lockPath)).toBe(false);
  });
});

describe("isSameChannelSyncHostOwner", () => {
  const alphaEnv = {
    ADE_PACKAGE_CHANNEL: "alpha",
    ADE_HOME: "/Users/example/.ade-alpha",
  } as NodeJS.ProcessEnv;

  it("matches owners by ADE home when recorded", () => {
    expect(isSameChannelSyncHostOwner(owner({ adeHome: "/Users/example/.ade-alpha" }), alphaEnv)).toBe(true);
    expect(isSameChannelSyncHostOwner(owner({ adeHome: "/Users/example/.ade" }), alphaEnv)).toBe(false);
  });

  it("falls back to service name, then channel, when the home is unknown", () => {
    expect(isSameChannelSyncHostOwner(
      owner({ adeHome: null, serviceName: "com.ade.runtime.alpha" }),
      alphaEnv,
    )).toBe(true);
    expect(isSameChannelSyncHostOwner(
      owner({ adeHome: null, serviceName: "com.ade.runtime" }),
      alphaEnv,
    )).toBe(false);
    expect(isSameChannelSyncHostOwner(
      owner({ adeHome: null, serviceName: null, packageChannel: "alpha" }),
      alphaEnv,
    )).toBe(true);
    expect(isSameChannelSyncHostOwner(
      owner({ adeHome: null, serviceName: null, packageChannel: null }),
      alphaEnv,
    )).toBe(false);
  });

  it("treats stable defaults as same-channel for a stable install", () => {
    const stableEnv = {} as NodeJS.ProcessEnv;
    expect(isSameChannelSyncHostOwner(owner(), stableEnv)).toBe(true);
    expect(isSameChannelSyncHostOwner(owner({ adeHome: "/Users/example/.ade-alpha" }), stableEnv)).toBe(false);
    // A leftover ADE_PACKAGE_CHANNEL=beta is Stable, so this brain's own lock
    // (recorded with no channel) is its own channel.
    expect(isSameChannelSyncHostOwner(
      owner({ adeHome: null, serviceName: null, packageChannel: null }),
      { ADE_PACKAGE_CHANNEL: "beta" } as NodeJS.ProcessEnv,
    )).toBe(true);
  });
});

describe("buildQuitCommand (launch-gate stop command)", () => {
  it("uses a PowerShell-native process stop on Windows", () => {
    const command = buildQuitCommand({
      pid: 4242,
      commandLine: "C:\\Program Files\\ADE\\ADE.exe cli.cjs serve",
      appName: "ADE",
      packageChannel: null,
      adeHome: "C:\\Users\\example\\.ade",
      platform: "win32",
    });
    expect(command).toBe(
      "Stop-Process -Id 4242 -Force -ErrorAction SilentlyContinue",
    );
    expect(command).not.toContain("launchctl");
    expect(command).not.toContain("/bin/kill");
  });

  it("clears a Windows lock when the PID was reused by another process", () => {
    const lockPath = tempLockPath();
    const lockOwner = owner({
      pid: 21_556,
      socketPath: "\\\\.\\pipe\\ade-runtime-dev-test",
      commandLine:
        "C:\\Program Files\\nodejs\\node.exe C:\\dev\\ADE\\apps\\ade-cli\\dist\\cli.cjs serve --socket \\\\.\\pipe\\ade-runtime-dev-test",
    });
    writeLock(lockPath, lockOwner);

    const conflict = detectSyncHostSingletonConflict({
      lockPath,
      pidAlive: () => true,
      processMatchesOwner: () => false,
      scanListeners: () => [],
      platform: "win32",
    });

    expect(conflict).toBeNull();
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it("stops a launchd-managed brain via launchctl bootout, not a hardcoded app path", () => {
    const command = buildQuitCommand({
      pid: 4242,
      commandLine: "/Applications/ADE.app/Contents/MacOS/ADE /Applications/ADE.app/Contents/Resources/ade-cli/cli.cjs serve",
      appName: "ADE",
      packageChannel: null,
      adeHome: "/Users/example/.ade",
      platform: "darwin",
    });
    expect(command).toContain("launchctl bootout gui/$(id -u)/com.ade.runtime");
    expect(command).toContain("/bin/kill 4242");
    // Must NOT depend on a hardcoded /Applications path (that broke worktree
    // installs) and no longer shells out to the channel CLI `brain stop`.
    expect(command).not.toContain("/Applications/");
    expect(command).not.toContain("brain stop");
  });

  it("derives the per-channel launchd label", () => {
    expect(
      buildQuitCommand({ pid: 1, commandLine: null, appName: "ADE Beta", packageChannel: "beta", adeHome: null, platform: "darwin" }),
    ).toContain("com.ade.runtime.beta");
    expect(
      buildQuitCommand({ pid: 1, commandLine: null, appName: "ADE Alpha", packageChannel: "alpha", adeHome: null, platform: "darwin" }),
    ).toContain("com.ade.runtime.alpha");
  });

  it("prefers an explicit service name (launchd label) when recorded", () => {
    const command = buildQuitCommand({
      pid: 7,
      commandLine: null,
      appName: "ADE",
      packageChannel: null,
      adeHome: null,
      serviceName: "com.ade.runtime.custom",
      platform: "darwin",
    });
    expect(command).toContain("launchctl bootout gui/$(id -u)/com.ade.runtime.custom");
  });

  it("infers the channel from a worktree command line and never hardcodes /Applications", () => {
    const command = buildQuitCommand({
      pid: 35709,
      commandLine:
        "/Users/admin/Projects/ADE/.ade/worktrees/x/apps/desktop/release-alpha/mac-arm64/ADE Alpha.app/Contents/MacOS/ADE Alpha /…/cli.cjs serve",
      appName: "ADE Alpha",
      packageChannel: null,
      adeHome: null,
      platform: "darwin",
    });
    expect(command).toContain("launchctl bootout gui/$(id -u)/com.ade.runtime.alpha");
    expect(command).not.toContain("/Applications/");
  });
});

// `scanNativeSyncHostListeners` returned [] on every non-darwin host, so on
// Windows `detectSyncHostSingletonConflict` had NO listener-scan fallback at
// all: only the lock file protected the singleton, and a hard-killed brain is
// precisely the case that leaves that lock behind unreleased.
describe("Windows sync-host listener scan", () => {
  const beforeEachEnv = process.env.ADE_SYNC_HOST_LEGACY_SCAN;

  beforeEach(() => {
    process.env.ADE_SYNC_HOST_LEGACY_SCAN = "1";
  });

  afterEach(() => {
    if (beforeEachEnv == null) delete process.env.ADE_SYNC_HOST_LEGACY_SCAN;
    else process.env.ADE_SYNC_HOST_LEGACY_SCAN = beforeEachEnv;
  });

  it("recognises ADE brains in Windows-quoted command lines", () => {
    expect(looksLikeAdeWindowsSyncHostProcess(
      String.raw`"C:\Program Files\ADE\ade.exe" "C:\Program Files\ADE\resources\ade-cli\cli.cjs" "serve"`,
    )).toBe(true);
    expect(looksLikeAdeWindowsSyncHostProcess(
      String.raw`"C:\Program Files\ADE Beta\ADE Beta.exe" "C:\x\cli.cjs" "serve" "--socket" "\\.\pipe\ade-runtime-beta-1"`,
    )).toBe(true);
    expect(looksLikeAdeWindowsSyncHostProcess(String.raw`"C:\Users\me\.ade\bin\daex.exe" "serve"`)).toBe(true);
    expect(looksLikeAdeWindowsSyncHostProcess(String.raw`"C:\Windows\explorer.exe"`)).toBe(false);
    expect(looksLikeAdeWindowsSyncHostProcess(String.raw`"C:\node.exe" "C:\x\cli.cjs" "doctor"`)).toBe(false);
  });

  it("finds a listening Windows brain through Get-NetTCPConnection, not lsof", () => {
    const commands: string[] = [];
    const conflict = detectSyncHostSingletonConflict({
      lockPath: tempLockPath(),
      platform: "win32",
      pidAlive: () => true,
      processMatchesOwner: () => true,
      scanListenersReadText: (command, args) => {
        commands.push(command);
        expect(args).toEqual(buildWindowsListeningPortHolderQueryArgs(8787, 8999));
        return JSON.stringify([
          {
            pid: 4242,
            port: 8790,
            command: String.raw`"C:\Program Files\ADE\ade.exe" "C:\ADE\cli.cjs" "serve"`,
            startTime: "2026-08-01T04:00:00.0000000Z",
          },
          // Another user's process: no readable command line, so it must never
          // be named as an ADE sync host the user is told to quit.
          { pid: 4243, port: 8791, command: "", startTime: "" },
        ]);
      },
    });
    expect(commands.some((command) => /powershell\.exe$/i.test(command))).toBe(true);
    expect(commands).not.toContain("lsof");
    expect(conflict?.reason).toBe("listener");
    expect(conflict?.owner.pid).toBe(4242);
    expect(conflict?.owner.port).toBe(8790);
    // The Windows recovery command, not a launchctl invocation.
    expect(conflict?.owner.quitCommand).toContain("Stop-Process -Id 4242");
  });

  it("still shells out to lsof on darwin", () => {
    const commands: string[] = [];
    detectSyncHostSingletonConflict({
      lockPath: tempLockPath(),
      platform: "darwin",
      pidAlive: () => true,
      processMatchesOwner: () => true,
      scanListenersReadText: (command) => {
        commands.push(command);
        return "";
      },
    });
    expect(commands).toEqual(["lsof"]);
  });

  // The desktop launch gate runs before first paint, so on Windows it answers
  // from the lock file alone rather than paying a full-machine PowerShell
  // listener query on every launch. The scan must not run at all -- not "run
  // with a shorter timeout" -- or the spawn cost is still charged pre-paint.
  it("skips the listener scan entirely when the caller asks for a lock-only answer", () => {
    const commands: string[] = [];
    const conflict = detectSyncHostSingletonConflict({
      lockPath: tempLockPath(),
      platform: "win32",
      skipListenerScan: true,
      pidAlive: () => true,
      processMatchesOwner: () => true,
      scanListenersReadText: (command) => {
        commands.push(command);
        return "[]";
      },
    });
    expect(commands).toEqual([]);
    expect(conflict).toBeNull();
  });
});

// macOS reads listeners from `lsof`, whose COMMAND column holds the process
// name. The brain runs as `DAEX Brain` (`brainExecutable.ts`, mode `brain-copy`;
// `ADE Brain` before the rename, still running on a Mac mid-update): a name with
// a space, which a `(\S+)` token split drops.
describe("macOS sync-host listener scan", () => {
  const beforeEachEnv = process.env.ADE_SYNC_HOST_LEGACY_SCAN;

  beforeEach(() => {
    process.env.ADE_SYNC_HOST_LEGACY_SCAN = "1";
  });

  afterEach(() => {
    if (beforeEachEnv == null) delete process.env.ADE_SYNC_HOST_LEGACY_SCAN;
    else process.env.ADE_SYNC_HOST_LEGACY_SCAN = beforeEachEnv;
  });

  it.each(["DAEX Brain", "ADE Brain"])("finds the brain running as its own signed program (%s)", async (brainName) => {
    const conflict = await detectSyncHostSingletonConflictAsync(
      { platform: "darwin", lockPath: tempLockPath(), pidAlive: () => true },
      {
        runProbe: async (command) => ({
          stdout: command === "lsof"
            ? `${brainName} 4242 me   23u  IPv4 0x1      0t0  TCP *:8787 (LISTEN)`
            : `4242 /Applications/ADE.app/Contents/MacOS/${brainName} /Applications/ADE.app/Contents/Resources/ade-cli/cli.cjs serve`,
          failed: false,
        }),
      },
    );
    expect(conflict?.reason).toBe("listener");
    expect(conflict?.owner.pid).toBe(4242);
    expect(conflict?.owner.port).toBe(8787);
  });
});

// The desktop launch gate's async path on Windows. Only the identity probe is
// injected (the PowerShell child, the process boundary); the lock file and the
// verdict logic run for real. `pidAlive` is pinned so the recorded owner is live.
describe("detectSyncHostSingletonConflictAsync (Windows launch gate)", () => {
  const betaHome = path.join(os.homedir(), ".ade-beta");
  const betaEnv = { ADE_PACKAGE_CHANNEL: "beta", ADE_HOME: betaHome };

  // What the PowerShell owner check answers for a live PID: the recorded birth
  // time when the PID still belongs to the owner, an hour later when it was reused.
  function probeAnswer(recorded: SyncHostSingletonOwner, identity: "match" | "mismatch" | "failed") {
    if (identity === "failed") return { stdout: "", failed: true };
    return {
      stdout: JSON.stringify({
        executablePath: null,
        startedAt: identity === "match" ? recorded.processStartedAt : "2026-06-10T12:00:00.000Z",
      }),
      failed: false,
    };
  }

  function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  it.each([
    { name: "cross-channel owner, identity matches: blocks and keeps the lock", owner: "cross-channel", identity: "match", blocked: true, lockKept: true, handOff: false },
    { name: "cross-channel owner, identity mismatch: allows and unlinks the lock", owner: "cross-channel", identity: "mismatch", blocked: false, lockKept: false, handOff: false },
    { name: "cross-channel owner, probe fails: blocks and keeps the lock", owner: "cross-channel", identity: "failed", blocked: true, lockKept: true, handOff: false },
    { name: "same-channel owner, identity matches: allows and keeps the lock", owner: "same-channel", identity: "match", blocked: false, lockKept: true, handOff: false },
    { name: "same-channel owner, identity mismatch: allows at once, then unlinks the lock", owner: "same-channel", identity: "mismatch", blocked: false, lockKept: false, handOff: false },
    { name: "same-channel owner, probe fails: allows and keeps the lock", owner: "same-channel", identity: "failed", blocked: false, lockKept: true, handOff: false },
    { name: "same-channel owner, mismatch, lock handed to a newer owner: keeps the newer lock", owner: "same-channel", identity: "mismatch", blocked: false, lockKept: true, handOff: true },
  ] as const)("$name", async ({ owner: ownerKind, identity, blocked, lockKept, handOff }) => {
    const sameChannel = ownerKind === "same-channel";
    const lockPath = tempLockPath();
    const recorded = owner({
      id: "recorded-brain",
      pid: 4321,
      adeHome: sameChannel ? betaHome : path.join(os.homedir(), ".ade"),
    });
    writeLock(lockPath, recorded);

    const answer = deferred<{ stdout: string; failed: boolean }>();
    const launch = detectSyncHostSingletonConflictAsync(
      { lockPath, pidAlive: () => true, platform: "win32", skipListenerScan: true },
      {
        runProbe: () => answer.promise,
        ignoreOwner: (candidate) => isSameChannelSyncHostOwner(candidate, betaEnv),
      },
    );
    // A cross-channel verdict waits for the probe, so the probe answers before the launch resolves.
    if (!sameChannel) answer.resolve(probeAnswer(recorded, identity));

    const conflict = await launch;
    if (sameChannel) {
      // The launch answered while the probe was still pending: it neither waited
      // for the probe nor touched the lock. A newer owner may take the lock now.
      expect(fs.existsSync(lockPath)).toBe(true);
      if (handOff) writeLock(lockPath, owner({ id: "newer-brain", pid: 5555 }));
      answer.resolve(probeAnswer(recorded, identity));
    }
    // The background check is promise-only (the probe is injected, the unlink is
    // synchronous), so one macrotask turn lets it run to its end.
    await new Promise((done) => setImmediate(done));

    expect(conflict !== null).toBe(blocked);
    expect(fs.existsSync(lockPath)).toBe(lockKept);
  });
});
