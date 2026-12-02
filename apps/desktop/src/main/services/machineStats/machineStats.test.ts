import { describe, expect, it, vi } from "vitest";
import type { HostMemorySignals } from "./hostMemorySignals";
import { readMemoryHogs, stopProcessGroup } from "./memoryHogs";
import { createMemoryPressureReader, memoryStressOf } from "./memoryPressure";

const GB = 1024 * 1024 * 1024;
const SELF = 5000;

/** `ps -axo pid=,ppid=,uid=,rss=,comm=` and `ps -axww -o pid=,args=` for these rows (RSS in KB). */
function posixListing(rows: Array<{ pid: number; ppid?: number; uid?: number; rssGb?: number; comm: string; args?: string }>) {
  return {
    stat: rows.map((row) => `${row.pid} ${row.ppid ?? 1} ${row.uid ?? 501} ${Math.round((row.rssGb ?? 0.1) * 1024 * 1024)} ${row.comm}`).join("\n"),
    args: rows.map((row) => `${row.pid} ${row.args ?? row.comm}`).join("\n"),
  };
}

/** The Windows script's rows. */
function windowsListing(rows: Array<{ pid: number; ppid?: number; session?: number; name: string; path?: string; wsGb?: number; privGb?: number; cmd?: string }>) {
  return rows.map((row) => [
    row.pid, row.ppid ?? 1, row.session ?? 1, row.name, Math.round((row.wsGb ?? 0.1) * GB), Math.round((row.privGb ?? row.wsGb ?? 0.1) * GB),
    row.path ?? `C:\\Program Files\\${row.name}`, row.cmd ?? `"${row.path ?? row.name}"`,
  ].join("\t")).join("\n");
}

function posixRun(listing: { stat: string; args: string }) {
  return vi.fn(async (_command: string, args: string[]) => (args[0] === "-axo" ? listing.stat : listing.args));
}

const MAC_ROWS = posixListing([
  { pid: 1, ppid: 0, uid: 0, comm: "/sbin/launchd" },
  { pid: 90, uid: 0, comm: "/System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer", rssGb: 2 },
  { pid: 120, uid: 0, comm: "/usr/sbin/sshd" },
  { pid: 300, comm: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", rssGb: 3 },
  { pid: 301, ppid: 300, comm: "/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/1/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)", rssGb: 20 },
  { pid: 302, ppid: 300, comm: "/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/1/Helpers/Google Chrome Helper (GPU).app/Contents/MacOS/Google Chrome Helper (GPU)", rssGb: 30 },
  { pid: 400, comm: "/opt/homebrew/bin/node", args: "/opt/homebrew/bin/node /Users/me/app/node_modules/.bin/vite", rssGb: 1.5 },
  { pid: 410, comm: "/usr/local/bin/tailscaled" },
  { pid: 415, comm: "/Applications/Jump Desktop Connect.app/Contents/MacOS/Jump Desktop Connect" },
  { pid: 420, comm: "/Applications/Docker.app/Contents/MacOS/com.docker.backend", rssGb: 4 },
  { pid: 430, uid: 502, comm: "/Applications/Slack.app/Contents/MacOS/Slack", rssGb: 5 },
  { pid: SELF, comm: "/Applications/ADE.app/Contents/MacOS/ADE", args: "/Applications/ADE.app/Contents/MacOS/ADE /Applications/ADE.app/Contents/Resources/ade-cli/cli.cjs serve", rssGb: 1 },
  // A chat's agent: node, but the brain's child.
  { pid: 5100, ppid: SELF, comm: "/opt/homebrew/bin/node", args: "/opt/homebrew/bin/node /Users/me/.claude/local/claude", rssGb: 6 },
  { pid: 5200, comm: "/Applications/ADE.app/Contents/Frameworks/ADE Helper (Renderer).app/Contents/MacOS/ADE Helper (Renderer)", rssGb: 1 },
]);

describe("readMemoryHogs", () => {
  it("groups by app, biggest first, and offers Close only for the person's own apps", async () => {
    const hogs = await readMemoryHogs({ platform: "darwin", run: posixRun(MAC_ROWS), selfPid: SELF, selfUid: 501, limit: 20 });
    const byKey = new Map(hogs.groups.map((group) => [group.groupKey, group]));
    expect(hogs.groups[0]).toMatchObject({ groupKey: "user_app:chrome", displayName: "Chrome", processCount: 3, canStop: true });
    expect(hogs.groups[0]!.memoryBytes).toBeCloseTo(53 * GB, -6);
    expect(byKey.get("dev_tool:node")).toMatchObject({ processCount: 1, canStop: true });
    // DAEX, the brain's children (a chat's agent) and its helpers: never closable, one group.
    expect(byKey.get("daex")).toMatchObject({ category: "daex", processCount: 3, canStop: false });
    for (const key of ["system:windowserver", "system:sshd", "system:tailscaled", "system:jump desktop connect", "dev_tool:docker", "system:slack", "system:launchd"]) {
      expect(byKey.get(key), key).toMatchObject({ canStop: false });
      expect(byKey.get(key)!.cannotStopReason).toBeTruthy();
    }
  });

  it.each([
    ["win32", windowsListing([
      { pid: 4, name: "System", session: 0 },
      { pid: 700, name: "svchost.exe", session: 0, path: "C:\\Windows\\System32\\svchost.exe" },
      { pid: 710, name: "explorer.exe", path: "C:\\Windows\\explorer.exe" },
      { pid: 720, name: "csrss.exe", session: 1, path: "C:\\Windows\\System32\\csrss.exe" },
      { pid: 730, name: "vmmem", session: 1, path: "" },
      { pid: 740, name: "MsMpEng.exe", session: 0 },
      { pid: 750, name: "ScreenConnect.ClientService.exe" },
      { pid: 760, name: "openvpn-gui.exe" },
      { pid: 800, name: "chrome.exe", wsGb: 2, privGb: 107 },
      { pid: 801, ppid: 800, name: "chrome.exe", wsGb: 1, privGb: 50 },
      { pid: SELF, name: "ADE.exe", path: "C:\\Users\\me\\AppData\\Local\\Programs\\ADE\\ADE.exe" },
      { pid: 900, ppid: SELF, name: "node.exe", cmd: "node.exe claude" },
    ]), ["system:system", "system:svchost", "system:explorer", "system:csrss", "dev_tool:wsl", "system:msmpeng", "system:screenconnect.clientservice", "system:openvpn-gui"], "user_app:chrome"],
    ["linux", posixListing([
      { pid: 1, ppid: 0, uid: 0, comm: "systemd", args: "/sbin/init" },
      { pid: 2, ppid: 0, uid: 0, comm: "kthreadd", args: "[kthreadd]" },
      { pid: 50, ppid: 2, uid: 0, comm: "kworker/0:1", args: "[kworker/0:1]" },
      { pid: 60, comm: "tini", args: "/usr/bin/tini -- daex serve" },
      { pid: 70, uid: 0, comm: "sshd", args: "/usr/sbin/sshd -D" },
      { pid: 80, comm: "dockerd", args: "/usr/bin/dockerd" },
      { pid: 300, comm: "chrome", args: "/opt/google/chrome/chrome", rssGb: 9 },
      { pid: 301, ppid: 300, comm: "chrome", args: "/opt/google/chrome/chrome --type=renderer", rssGb: 9 },
      { pid: SELF, comm: "node", args: "node /home/me/.daex/runtime/ade-cli/cli.cjs serve" },
    ]), ["system:systemd", "system:kernel", "system:sshd", "dev_tool:docker", "daex"], "user_app:chrome"],
  ] as const)("on %s, the OS, WSL, security, remote access and DAEX are never closable", async (platform, listing, protectedKeys, stoppable) => {
    const run = typeof listing === "string" ? vi.fn(async () => listing) : posixRun(listing);
    const hogs = await readMemoryHogs({ platform, run, selfPid: SELF, selfUid: 501, limit: 20 });
    const byKey = new Map(hogs.groups.map((group) => [group.groupKey, group]));
    for (const key of protectedKeys) expect(byKey.get(key), key).toMatchObject({ canStop: false });
    expect(byKey.get(stoppable)).toMatchObject({ canStop: true, processCount: 2, displayName: "Chrome" });
    expect(hogs.groups.find((group) => group.canStop && group.category !== "user_app" && group.category !== "dev_tool")).toBeUndefined();
  });

  it("on Linux, reads the path from the command, protects session daemons, VNC and VPNs, and keeps Firefox one row", async () => {
    const listing = posixListing([
      { pid: 100, comm: "goa-daemon", args: "/usr/libexec/goa-daemon" },
      { pid: 110, comm: "gnome-keyring-d", args: "/usr/bin/gnome-keyring-daemon --start --foreground" },
      { pid: 120, comm: "xdg-desktop-por", args: "/usr/bin/xdg-desktop-portal-gnome" },
      { pid: 130, comm: "x11vnc", args: "/usr/bin/x11vnc -forever" },
      { pid: 140, comm: "wireguard-go", args: "/usr/bin/wireguard-go wg0" },
      { pid: 150, comm: "nxserver.bin", args: "/usr/NX/bin/nxserver.bin --daemon" },
      { pid: 200, comm: "firefox", args: "/usr/lib/firefox/firefox", rssGb: 2 },
      { pid: 201, ppid: 200, comm: "Isolated Web Co", args: "/usr/lib/firefox/firefox -contentproc -childID 1 -isForBrowser tab", rssGb: 3 },
      { pid: 202, ppid: 200, comm: "Web Content", args: "/usr/lib/firefox/firefox -contentproc -childID 2 tab", rssGb: 1 },
      { pid: 203, ppid: 200, comm: "RDD Process", args: "/usr/lib/firefox/firefox -contentproc -parentBuildID 1 rdd", rssGb: 1 },
      { pid: 300, comm: "My Editor", args: "/opt/My Editor/My Editor --no-sandbox", rssGb: 1 },
      { pid: SELF, comm: "node", args: "node /home/me/.daex/runtime/ade-cli/cli.cjs serve" },
    ]);
    const hogs = await readMemoryHogs({ platform: "linux", run: posixRun(listing), selfPid: SELF, selfUid: 501, limit: 20 });
    const byKey = new Map(hogs.groups.map((group) => [group.groupKey, group]));
    for (const key of ["system:goa-daemon", "system:gnome-keyring-daemon", "system:xdg-desktop-portal-gnome", "system:x11vnc", "system:wireguard-go", "system:nxserver.bin"]) {
      expect(byKey.get(key), key).toMatchObject({ canStop: false });
    }
    expect(byKey.get("user_app:firefox")).toMatchObject({ displayName: "Firefox", processCount: 4, canStop: true });
    // A path with a space in it still names its app.
    expect(byKey.get("user_app:my editor")).toMatchObject({ processCount: 1, canStop: true });
  });

  it("counts Windows' private commit and sorts by it", async () => {
    const listing = windowsListing([
      { pid: 800, name: "chrome.exe", wsGb: 2, privGb: 107 },
      { pid: 810, name: "Code.exe", wsGb: 6, privGb: 6 },
      { pid: SELF, name: "ADE.exe", path: "C:\\Programs\\ADE\\ADE.exe" },
    ]);
    const hogs = await readMemoryHogs({ platform: "win32", run: vi.fn(async () => listing), selfPid: SELF });
    expect(hogs.groups.map((group) => group.groupKey)).toEqual(["user_app:chrome", "dev_tool:vscode", "daex"]);
    expect(hogs.groups[0]!.commitBytes).toBeCloseTo(107 * GB, -6);
  });

  it("fails rather than answering an empty list when the listing can't be read", async () => {
    await expect(readMemoryHogs({ platform: "darwin", run: vi.fn(async () => null) })).rejects.toThrow(/Couldn't list/);
  });
});

describe("stopProcessGroup", () => {
  const pressure = (availableGb: number) => ({
    at: 1, platform: "darwin" as const, level: "warn" as const, reasons: ["available" as const], totalBytes: 64 * GB,
    availableBytes: availableGb * GB, commitUsedBytes: null, commitLimitBytes: null, swapUsedBytes: null, swapTotalBytes: null, osPressure: null,
  });

  function posixDeps(alive: Set<number>) {
    const signals: Array<[number, string | number]> = [];
    const kill = vi.fn((pid: number, signal: NodeJS.Signals | 0) => {
      if (signal === 0) {
        if (!alive.has(pid)) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
        return;
      }
      signals.push([pid, signal]);
    });
    return { signals, kill };
  }

  it("asks the app's top process to quit, waits, and answers what exited and the memory now", async () => {
    const alive = new Set([300, 301, 302]);
    const { signals, kill } = posixDeps(alive);
    const readPressure = vi.fn(async ({ fresh }: { fresh?: boolean }) => pressure(fresh ? 50 : 2));
    const wait = vi.fn(async () => { alive.clear(); });
    const result = await stopProcessGroup({ groupKey: "user_app:chrome" }, {
      platform: "darwin", run: posixRun(MAC_ROWS), selfPid: SELF, selfUid: 501, kill, wait, readPressure,
    });
    expect(signals).toEqual([[300, "SIGTERM"]]);
    expect(result).toMatchObject({ stoppedCount: 3, remainingCount: 0, stillRunning: false, force: false, notFound: false, displayName: "Chrome" });
    expect(result.freedBytesEstimate).toBeCloseTo(53 * GB, -6);
    expect(result.memoryBefore?.availableBytes).toBe(2 * GB);
    expect(result.memoryAfter?.availableBytes).toBe(50 * GB);
  });

  it("reads the memory before listing, so the listing comes right before the signals, and logs a failed reading", async () => {
    const order: string[] = [];
    const listing = posixRun(MAC_ROWS);
    const run = vi.fn(async (command: string, args: string[]) => {
      order.push("list");
      return await listing(command, args);
    });
    const { kill } = posixDeps(new Set());
    const warn = vi.fn();
    const readPressure = vi.fn(async ({ fresh }: { fresh?: boolean }) => {
      order.push(fresh ? "after" : "before");
      if (!fresh) throw new Error("vm_stat timed out");
      return pressure(40);
    });
    const result = await stopProcessGroup({ groupKey: "user_app:chrome" }, {
      platform: "darwin", run, selfPid: SELF, selfUid: 501, kill: (pid, signal) => { order.push(`kill:${signal}`); kill(pid, signal); },
      wait: async () => {}, readPressure, logger: { warn },
    });
    expect(order.filter((step) => !step.startsWith("kill:0"))).toEqual(["before", "list", "list", "kill:SIGTERM", "after"]);
    expect(result.memoryBefore).toBeNull();
    expect(result.memoryAfter?.availableBytes).toBe(40 * GB);
    expect(warn).toHaveBeenCalledWith("machine_stats.memory_pressure_read_failed", { error: "vm_stat timed out" });
  });

  it("force kills every listed process of the group, and reports what is left", async () => {
    const alive = new Set([300, 301, 302]);
    const { signals, kill } = posixDeps(alive);
    const result = await stopProcessGroup({ groupKey: "user_app:chrome", force: true }, {
      platform: "darwin", run: posixRun(MAC_ROWS), selfPid: SELF, selfUid: 501, kill, wait: async () => { alive.delete(301); }, exitWaitMs: 500,
    });
    expect(signals.map(([pid, signal]) => `${pid}:${signal}`).sort()).toEqual(["300:SIGKILL", "301:SIGKILL", "302:SIGKILL"]);
    expect(result).toMatchObject({ stoppedCount: 1, remainingCount: 2, stillRunning: true, force: true });
  });

  it.each([
    ["daex"],
    ["system:sshd"],
    ["system:windowserver"],
    ["dev_tool:docker"],
    ["system:slack"],
  ])("refuses %s on the machine, whatever the renderer says, and signals nothing", async (groupKey) => {
    const { signals, kill } = posixDeps(new Set());
    await expect(stopProcessGroup({ groupKey }, { platform: "darwin", run: posixRun(MAC_ROWS), selfPid: SELF, selfUid: 501, kill }))
      .rejects.toThrow();
    expect(signals).toEqual([]);
  });

  it("uses taskkill on Windows: a close request first, /F only when forced, and only the group's own PIDs", async () => {
    const listing = windowsListing([
      { pid: 800, name: "chrome.exe" },
      { pid: 801, ppid: 800, name: "chrome.exe" },
      { pid: SELF, name: "ADE.exe", path: "C:\\Programs\\ADE\\ADE.exe" },
      { pid: 900, ppid: SELF, name: "chrome.exe", cmd: "chrome.exe --remote-debugging-port=9222" },
    ]);
    const calls: string[][] = [];
    const commands: string[] = [];
    const run = vi.fn(async (command: string, args: string[]) => {
      if (/taskkill/i.test(command)) {
        commands.push(command);
        calls.push(args);
        return "";
      }
      return listing;
    });
    const kill = vi.fn(() => { throw Object.assign(new Error("ESRCH"), { code: "ESRCH" }); });
    await stopProcessGroup({ groupKey: "user_app:chrome" }, { platform: "win32", run, selfPid: SELF, kill });
    await stopProcessGroup({ groupKey: "user_app:chrome", force: true }, { platform: "win32", run, selfPid: SELF, kill });
    // 900 is the brain's own child (an agent's browser): never in the group.
    expect(calls).toEqual([["/PID", "800", "/PID", "801"], ["/F", "/PID", "800", "/PID", "801"]]);
    // By its System32 path, never a bare name a poisoned PATH could answer.
    expect(commands).toHaveLength(2);
    for (const command of commands) expect(command).toMatch(/^\\\\\?\\GLOBALROOT\\SystemRoot\\System32\\taskkill\.exe$/i);
  });

  it("answers notFound when the app already quit, and rejects a missing or malformed key", async () => {
    const result = await stopProcessGroup({ groupKey: "user_app:gone" }, { platform: "darwin", run: posixRun(MAC_ROWS), selfPid: SELF, selfUid: 501, kill: vi.fn() });
    expect(result).toMatchObject({ notFound: true, stoppedCount: 0, stillRunning: false });
    await expect(stopProcessGroup({}, { platform: "darwin", run: posixRun(MAC_ROWS) })).rejects.toThrow(/groupKey/);
    await expect(stopProcessGroup({ groupKey: "user_app:chrome", force: "yes" }, { platform: "darwin", run: posixRun(MAC_ROWS) })).rejects.toThrow(/force/);
  });
});

function signals(partial: Partial<HostMemorySignals>): HostMemorySignals {
  return {
    platform: "linux", totalMb: 65_536, availableMb: 32_000, pressure: null, swapTotalMb: null, swapUsedMb: null,
    commitUsedMb: null, commitLimitMb: null, psiSomeAvg10: null, pagingOutMbPerSec: null, ...partial,
  };
}

describe("memoryStressOf", () => {
  it.each([
    // The PC that locked up: 99.3% of its commit limit.
    ["Windows at 99.3% commit", signals({ platform: "win32", commitUsedMb: 99_300, commitLimitMb: 100_000, availableMb: 20_000 }), "critical", ["commit"]],
    ["Windows at 86% commit, RAM fine", signals({ platform: "win32", commitUsedMb: 86_000, commitLimitMb: 100_000 }), "warn", ["commit"]],
    ["Windows at 70% commit", signals({ platform: "win32", commitUsedMb: 70_000, commitLimitMb: 100_000 }), "ok", []],
    ["any OS under 10% free", signals({ availableMb: 6_000 }), "warn", ["available"]],
    ["any OS under 5% free", signals({ availableMb: 3_000 }), "critical", ["available"]],
    // macOS raises `warn` with plenty free: not counted until under a quarter.
    ["macOS warn with 40% free", signals({ platform: "darwin", pressure: "warn", availableMb: 26_000 }), "ok", []],
    ["macOS warn with 20% free", signals({ platform: "darwin", pressure: "warn", availableMb: 13_000 }), "warn", ["os"]],
    ["macOS critical", signals({ platform: "darwin", pressure: "critical", availableMb: 30_000 }), "critical", ["os"]],
    ["macOS heavy swap with plenty free", signals({ platform: "darwin", swapUsedMb: 30_000, availableMb: 30_000 }), "ok", []],
    ["Linux PSI warn", signals({ pressure: "warn" }), "warn", ["os"]],
    ["Linux swap nearly full", signals({ swapTotalMb: 8_000, swapUsedMb: 7_500 }), "warn", ["swap"]],
    ["nothing read", signals({ availableMb: null }), "ok", []],
  ] as const)("%s", (_name, input, level, reasons) => {
    expect(memoryStressOf(input)).toEqual({ level, reasons });
  });
});

describe("createMemoryPressureReader on Windows", () => {
  const GB = 1024 * 1024 * 1024;

  it("starts PowerShell only when memory looks short, the last commit was high, or the last read is old", async () => {
    let at = 0;
    let free = 40 * GB;
    let commit = 50_000;
    const readSignals = vi.fn(async () => signals({ platform: "win32", totalMb: 65_536, availableMb: free / (1024 * 1024), commitUsedMb: commit, commitLimitMb: 100_000 }));
    const reader = createMemoryPressureReader({ platform: "win32", now: () => at, readSignals, freeBytes: () => free, totalBytes: () => 64 * GB });

    await reader.get();
    expect(readSignals).toHaveBeenCalledTimes(1);
    at += 20_000;
    await reader.get();
    // Plenty free and the last commit low: no PowerShell, the last commit reused.
    expect(readSignals).toHaveBeenCalledTimes(1);

    at += 20_000;
    commit = 90_000;
    free = 10 * GB;
    const short = await reader.get();
    expect(readSignals).toHaveBeenCalledTimes(2);
    expect(short).toMatchObject({ level: "warn", reasons: ["commit"] });

    // The last commit read was high: read it every time now, even with RAM free again.
    at += 20_000;
    free = 40 * GB;
    await reader.get();
    expect(readSignals).toHaveBeenCalledTimes(3);

    // Within the 15 s answer cache: no read at all; `fresh` reads anyway.
    at += 1_000;
    await reader.get();
    expect(readSignals).toHaveBeenCalledTimes(3);
    await reader.get({ fresh: true });
    expect(readSignals).toHaveBeenCalledTimes(4);
  });
});
