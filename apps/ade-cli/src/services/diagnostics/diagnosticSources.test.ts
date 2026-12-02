import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { buildDiagnosticReport } from "./diagnosticReport";
import {
  collectMachineDiagnosticSources,
  collectMachineDiagnosticSourcesAsync,
  readFileHead,
  resolveMostRecentProjectRoot,
  type DiagnosticCommandRunner,
} from "./diagnosticSources";

/**
 * These cover the sources a report was missing when a user's decisive evidence
 * turned out to be two lines in a file the collector never read: the background
 * service's *stdout* stream, the service definition that says what the runtime
 * was told to be, and the project logs — which used to require a project to be
 * open on a machine where nothing opens.
 */

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A machine home with a runtime directory, and nothing else by default. */
function machineHome(): { home: string; adeDir: string; runtimeDir: string } {
  const home = tempDir("ade-diag-home-");
  const adeDir = path.join(home, ".ade");
  const runtimeDir = path.join(adeDir, "runtime");
  fs.mkdirSync(runtimeDir, { recursive: true });
  return { home, adeDir, runtimeDir };
}

/** A project with the two logs a report cares about. */
function project(home: string, name: string, logs: Record<string, string> = {}): string {
  const root = path.join(home, name);
  const logsDir = path.join(root, ".ade", "transcripts", "logs");
  fs.mkdirSync(logsDir, { recursive: true });
  for (const [file, contents] of Object.entries(logs)) {
    fs.writeFileSync(path.join(logsDir, file), contents, "utf8");
  }
  return root;
}

/** The unit file whose presence gates the journald query. */
function writeSystemdUnit(home: string, contents = "[Service]\nExecStart=/usr/bin/ade serve\n"): string {
  const unitDir = path.join(home, ".config", "systemd", "user");
  fs.mkdirSync(unitDir, { recursive: true });
  const unitPath = path.join(unitDir, "com.ade.runtime.service");
  fs.writeFileSync(unitPath, contents, "utf8");
  return unitPath;
}

function writeRegistry(adeDir: string, projects: unknown[]): void {
  fs.mkdirSync(adeDir, { recursive: true });
  fs.writeFileSync(
    path.join(adeDir, "projects.json"),
    JSON.stringify({ version: 2, projects }, null, 2),
    "utf8",
  );
}

/** Refuses to run anything: proves a path does not depend on a subprocess. */
const noCommands: DiagnosticCommandRunner = () => null;

function collect(args: {
  home: string;
  platform?: NodeJS.Platform;
  projectRoot?: string | null;
  runCommand?: DiagnosticCommandRunner;
}) {
  return collectMachineDiagnosticSources({
    env: { ADE_HOME: path.join(args.home, ".ade") },
    homeDir: args.home,
    platform: args.platform ?? "darwin",
    projectRoot: args.projectRoot ?? null,
    runCommand: args.runCommand ?? noCommands,
    // statfs on a temp dir is real and slow-ish; the figures are not under test.
    readVolume: () => null,
  });
}

// A runner's own XDG_CONFIG_HOME would move the unit away from the test's home.
beforeEach(() => { vi.stubEnv("XDG_CONFIG_HOME", ""); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("collectMachineDiagnosticSources — service output streams", () => {
  it("collects launchd stdout as well as stderr", () => {
    // The regression this exists for: the early-startup lines that name which
    // process ADE actually booted are written with `console.log` before the
    // structured logger exists, so they land in stdout and NOWHERE else.
    const { home, runtimeDir } = machineHome();
    fs.writeFileSync(path.join(runtimeDir, "launchd.err.log"), "boom\n", "utf8");
    fs.writeFileSync(
      path.join(runtimeDir, "launchd.out.log"),
      "[main] deeplink.scheme_claimed\n[main] deeplink.single_instance.lock_lost\n",
      "utf8",
    );

    const { logs } = collect({ home });
    const stdout = logs.find((log) => log.label === "Background service (stdout)");

    expect(stdout?.text).toContain("deeplink.single_instance.lock_lost");
    expect(logs.find((log) => log.label === "Background service (stderr)")?.text).toContain("boom");
  });

  it("notes an absent stdout stream instead of failing", () => {
    const { home, runtimeDir } = machineHome();
    fs.writeFileSync(path.join(runtimeDir, "launchd.err.log"), "boom\n", "utf8");

    const stdout = collect({ home }).logs.find(
      (log) => log.label === "Background service (stdout)",
    );

    expect(stdout?.error).toBe("(not present)");
    expect(stdout?.text).toBeUndefined();
  });

  it("reads the Windows supervisor log, which already merges both streams", () => {
    const { home } = machineHome();

    const { logs } = collect({ home, platform: "win32" });

    expect(logs.map((log) => log.label)).toContain("Background service supervisor");
    // No launchd paths on a platform that has no launchd: a report claiming to
    // have looked at `launchd.err.log` on Windows is worse than one that did not.
    expect(logs.some((log) => log.path.includes("launchd"))).toBe(false);
  });

  it("asks journald for the service's output on Linux, where there is no file", () => {
    const { home } = machineHome();
    writeSystemdUnit(home);
    const run = vi.fn((_command: string, _args: readonly string[]) => ({
      status: 0,
      stdout: "Aug 19 12:00:00 host ade[1]: brain.started\n",
    }));

    const journal = collect({ home, platform: "linux", runCommand: run }).logs.find(
      (log) => log.label === "Background service (journal)",
    );

    expect(journal?.text).toContain("brain.started");
    expect(run).toHaveBeenCalledWith(
      "journalctl",
      expect.arrayContaining(["--user-unit", "com.ade.runtime.service", "--no-pager"]),
    );
  });

  it("degrades to a noted absence when journalctl is not installed", () => {
    const { home } = machineHome();
    writeSystemdUnit(home);

    const journal = collect({ home, platform: "linux", runCommand: () => null }).logs.find(
      (log) => log.label === "Background service (journal)",
    );

    expect(journal?.error).toBe("(could not be read)");
  });

  it("does not spawn journalctl at all when no unit is installed", () => {
    const { home } = machineHome();
    const run = vi.fn((_command: string, _args: readonly string[]) => ({ status: 0, stdout: "" }));

    const journal = collect({ home, platform: "linux", runCommand: run }).logs.find(
      (log) => log.label === "Background service (journal)",
    );

    expect(run).not.toHaveBeenCalled();
    expect(journal?.error).toBe("(not present)");
  });
});

/**
 * The same report, gathered without stopping the process that asks for it.
 *
 * These commands are the only part of the collection that can take seconds — a
 * PowerShell `Export-ScheduledTask`, a `journalctl` — and the desktop runs the
 * collection on Electron's main process, where a synchronous spawn freezes
 * every window and every IPC call for the duration.
 */
describe("collectMachineDiagnosticSourcesAsync", () => {
  function collectAsync(args: {
    home: string;
    platform?: NodeJS.Platform;
    runCommandAsync?: (
      command: string,
      commandArgs: readonly string[],
    ) => Promise<{ status: number | null; stdout: string } | null>;
  }) {
    return collectMachineDiagnosticSourcesAsync({
      env: { ADE_HOME: path.join(args.home, ".ade") },
      homeDir: args.home,
      platform: args.platform ?? "darwin",
      projectRoot: null,
      readVolume: () => null,
      runCommandAsync: args.runCommandAsync
        ?? (async () => {
          throw new Error("no command was expected");
        }),
    });
  }

  it("renders a command's output from the answer it awaited, not a blocking spawn", async () => {
    const { home } = machineHome();
    writeSystemdUnit(home);
    const run = vi.fn(async (_command: string, _args: readonly string[]) => ({
      status: 0,
      stdout: "Aug 19 12:00:00 host ade[1]: brain.started\n",
    }));

    const sources = await collectAsync({ home, platform: "linux", runCommandAsync: run });
    const journal = sources.logs.find((log) => log.label === "Background service (journal)");

    // The prefetch and the collector have to agree on the exact command, or the
    // report would say "(could not be read)" about a source that read fine.
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(
      "journalctl",
      ["--user-unit", "com.ade.runtime.service", "--no-pager", "--lines", "200"],
    );
    expect(journal?.text).toContain("brain.started");
  });

  it("runs the Windows scheduled-task export ahead of the collection", async () => {
    const { home } = machineHome();
    const run = vi.fn(async (_command: string, _args: readonly string[]) => ({
      status: 0,
      stdout: "<Task><Actions><Exec><Command>powershell.exe</Command></Exec></Actions></Task>",
    }));

    const sources = await collectAsync({ home, platform: "win32", runCommandAsync: run });

    expect(run).toHaveBeenCalledTimes(1);
    expect(sources.serviceDefinition[1]?.text).toContain("<Command>powershell.exe</Command>");
  });

  it("spawns nothing on a platform or a machine with no command to run", async () => {
    // macOS keeps every source in a file, and a Linux box with no unit
    // installed has nothing to ask journald about. Either way the collection
    // must not pay for a subprocess — the seam above throws if one is started.
    const darwin = machineHome();
    await expect(collectAsync({ home: darwin.home })).resolves.toBeTruthy();

    const linux = machineHome();
    const sources = await collectAsync({ home: linux.home, platform: "linux" });
    expect(sources.logs.find((log) => log.label === "Background service (journal)")?.error)
      .toBe("(not present)");
  });

  it("degrades to a noted absence when the prefetched command could not run", async () => {
    const { home } = machineHome();
    writeSystemdUnit(home);

    const sources = await collectAsync({
      home,
      platform: "linux",
      runCommandAsync: async () => null,
    });

    expect(sources.logs.find((log) => log.label === "Background service (journal)")?.error)
      .toBe("(could not be read)");
  });
});

describe("collectMachineDiagnosticSources — service definition", () => {
  it("collects the launchd plist, from the front", () => {
    const { home } = machineHome();
    const agents = path.join(home, "Library", "LaunchAgents");
    fs.mkdirSync(agents, { recursive: true });
    fs.writeFileSync(
      path.join(agents, "com.ade.runtime.plist"),
      "<plist><key>ELECTRON_RUN_AS_NODE</key><string>1</string></plist>\n",
      "utf8",
    );

    const definition = collect({
      home,
      runCommand: (command, args) => command === "launchctl" && args[0] === "print-disabled"
        ? { status: 0, stdout: '{ "com.ade.runtime" => disabled }\n' }
        : null,
    }).serviceDefinition;

    expect(definition).toHaveLength(5);
    // The definition and launchd's own state give the reader the reason a
    // written plist is not running.
    expect(definition.map((entry) => entry.label)).toEqual([
      "launchd agent",
      "launchd job",
      "launchd disabled list",
      "Background Items",
      "launchd spawn log",
    ]);
    expect(definition.find((entry) => entry.label === "launchd disabled list")?.text)
      .toContain('"com.ade.runtime" => disabled');
    // The whole reason this section exists: a plist written without it boots the
    // desktop app as the background service.
    expect(definition[0]?.text).toContain("ELECTRON_RUN_AS_NODE");
  });

  // A job launchd loaded and never started is the case where every repair
  // fails the same way; the Notes line names it so a reader does not need to
  // know what `pended nondemand spawn` means. A brain that recovered keeps the
  // old log lines for ten minutes and must not be reported as stuck.
  it.each([
    {
      name: "domain in on-demand-only mode",
      print: "state = not running\n\truns = 0\n\tpended nondemand spawn = speculative\n",
      log: "launchd: [gui/501 [100016]:] pending spawn, domain in on-demand-only mode: com.ade.runtime\n",
      // The uid is the test process's own: Windows has none and reports -1.
      note: /on-demand-only mode.*launchctl kickstart gui\/-?\d+\/com\.ade\.runtime/,
    },
    {
      name: "loaded and never started",
      print: "state = not running\n\truns = 0\n\tpended nondemand spawn = speculative\n",
      log: "",
      note: /never started it \(runs = 0, pended nondemand spawn = speculative\).*launchctl kickstart/,
    },
    {
      name: "running after a kickstart, old log lines still present",
      print: "state = running\n\truns = 1\n\tpid = 416\n",
      log: "launchd: [gui/501 [100016]:] pending spawn, domain in on-demand-only mode: com.ade.runtime\n",
      note: null,
    },
    {
      name: "stopped after having run",
      print: "state = not running\n\truns = 3\n\tlast exit code = 1\n",
      log: "",
      note: null,
    },
  ])("names the launchd spawn state in Notes: $name", ({ print, log, note }) => {
    const { home } = machineHome();
    const runCommand: DiagnosticCommandRunner = (command) => {
      if (command === "launchctl") return { status: 0, stdout: print };
      if (command === "/usr/bin/log") return { status: 0, stdout: log };
      return { status: 0, stdout: "1\n" };
    };

    const sources = collect({ home, runCommand });
    const launchdNotes = sources.notes.filter((entry) => entry.startsWith("launchd:"));

    if (note) {
      expect(launchdNotes).toHaveLength(1);
      expect(launchdNotes[0]).toMatch(note);
    } else {
      expect(launchdNotes).toEqual([]);
    }
    expect(sources.serviceDefinition.find((entry) => entry.label === "launchd spawn log")?.text ?? "")
      .toBe(log.trim());
  });

  it("follows the channel's service name rather than the frozen default", () => {
    const { home } = machineHome();
    const agents = path.join(home, "Library", "LaunchAgents");
    fs.mkdirSync(agents, { recursive: true });
    fs.writeFileSync(path.join(agents, "com.ade.runtime.alpha.plist"), "<plist/>\n", "utf8");

    const definition = collectMachineDiagnosticSources({
      env: { ADE_HOME: path.join(home, ".ade-alpha"), ADE_PACKAGE_CHANNEL: "alpha" },
      homeDir: home,
      platform: "darwin",
      runCommand: noCommands,
      readVolume: () => null,
    }).serviceDefinition;

    expect(definition[0]?.path).toContain("com.ade.runtime.alpha.plist");
    expect(definition[0]?.text).toContain("<plist/>");
  });

  it("notes a missing plist rather than throwing", () => {
    const { home } = machineHome();

    const definition = collect({ home }).serviceDefinition;

    expect(definition[0]?.error).toBe("(not present)");
  });

  it("reads the systemd unit on Linux", () => {
    const { home } = machineHome();
    writeSystemdUnit(home);

    const definition = collect({ home, platform: "linux" }).serviceDefinition;

    expect(definition[0]?.label).toBe("systemd user unit");
    expect(definition[0]?.text).toContain("ExecStart=");
  });

  it("reads both halves of the Windows definition — launcher and scheduled task", () => {
    const { home } = machineHome();
    const run = vi.fn((_command: string, _args: readonly string[]) => ({
      status: 0,
      stdout: "<Task><Actions><Exec><Command>powershell.exe</Command></Exec></Actions></Task>",
    }));

    const definition = collect({ home, platform: "win32", runCommand: run }).serviceDefinition;

    expect(definition.map((entry) => entry.label)).toEqual([
      "Background service launcher",
      "Scheduled task",
    ]);
    expect(definition[1]?.text).toContain("<Command>powershell.exe</Command>");
  });

  it("notes an unreadable scheduled task without failing the report", () => {
    const { home } = machineHome();

    const definition = collect({ home, platform: "win32", runCommand: () => null }).serviceDefinition;

    expect(definition[1]?.error).toBe("(could not be read)");
    expect(definition[0]?.error).toBe("(not present)");
  });

  it("marks a definition that was truncated, so a short read is not read as a short file", () => {
    const dir = tempDir("ade-diag-head-");
    const file = path.join(dir, "big.ps1");
    fs.writeFileSync(file, "x".repeat(200), "utf8");

    const entry = readFileHead("launcher", file, 50);

    expect(entry.text?.startsWith("x".repeat(50))).toBe(true);
    expect(entry.text).toContain("truncated: 200 bytes on disk");
  });
});

describe("collectMachineDiagnosticSources — project logs with no project open", () => {
  it("falls back to the most recently opened project and says that it did", () => {
    const { home, adeDir } = machineHome();
    const stale = project(home, "stale", { "main.jsonl": '{"event":"old"}\n' });
    const recent = project(home, "recent", {
      "main.jsonl": '{"event":"ade_cli.auto_install"}\n',
      "ade-cli.jsonl": '{"event":"cli.started"}\n',
    });
    writeRegistry(adeDir, [
      { rootPath: stale, lastOpenedAt: 1_000, catalogVisibility: "recent" },
      { rootPath: recent, lastOpenedAt: 9_000, catalogVisibility: "recent" },
    ]);

    const sources = collect({ home, projectRoot: null });

    expect(sources.projectRoot).toBe(recent);
    expect(sources.projectRootIsFallback).toBe(true);
    // The machine-level event that was unreachable without a project open.
    expect(sources.logs.find((log) => log.label === "Desktop main (project)")?.text).toContain(
      "ade_cli.auto_install",
    );
    expect(sources.logs.find((log) => log.label === "DAEX CLI")?.text).toContain("cli.started");
    // An absence the reader was never told about is worse than no fallback.
    expect(sources.notes.join("\n")).toContain("no project was open");
  });

  it("prefers the open project and does not mark it as a fallback", () => {
    const { home, adeDir } = machineHome();
    const other = project(home, "other", { "main.jsonl": '{"event":"other"}\n' });
    const open = project(home, "open", { "main.jsonl": '{"event":"open"}\n' });
    writeRegistry(adeDir, [{ rootPath: other, lastOpenedAt: 9_000, catalogVisibility: "recent" }]);

    const sources = collect({ home, projectRoot: open });

    expect(sources.projectRoot).toBe(open);
    expect(sources.projectRootIsFallback).toBe(false);
    expect(sources.logs.find((log) => log.label === "Desktop main (project)")?.text).toContain('"open"');
    expect(sources.notes.join("\n")).not.toContain("no project was open");
  });

  it("skips a registered project whose directory is gone", () => {
    const { home, adeDir } = machineHome();
    const alive = project(home, "alive", { "main.jsonl": '{"event":"alive"}\n' });
    writeRegistry(adeDir, [
      { rootPath: path.join(home, "deleted"), lastOpenedAt: 9_999, catalogVisibility: "recent" },
      { rootPath: alive, lastOpenedAt: 1, catalogVisibility: "recent" },
    ]);

    expect(collect({ home }).projectRoot).toBe(alive);
  });

  it("says so when the machine has no project at all", () => {
    const { home } = machineHome();

    const sources = collect({ home });

    expect(sources.projectRoot).toBeNull();
    expect(sources.notes.join("\n")).toContain("no project is registered");
    expect(sources.logs.map((log) => log.label)).not.toContain("Desktop main (project)");
  });

  // The fallback above is a mitigation: it still needs SOME project to have
  // been opened, and to guess the right one. The machine log needs neither.
  it("carries the desktop's machine log with no project on the machine at all", () => {
    const { home, runtimeDir } = machineHome();
    fs.writeFileSync(
      path.join(runtimeDir, "desktop-main.jsonl"),
      '{"event":"desktop.main_started"}\n{"event":"ade_cli.auto_install"}\n',
      "utf8",
    );

    const sources = collect({ home });

    expect(sources.projectRoot).toBeNull();
    const machineLog = sources.logs.find((log) => log.label === "Desktop main (machine)");
    expect(machineLog?.text).toContain("desktop.main_started");
    // The machine-scoped fact that used to be filed under whichever project
    // happened to open, and was therefore unreachable from a report like this.
    expect(machineLog?.text).toContain("ade_cli.auto_install");
  });

  it("notes an absent machine log rather than omitting the section", () => {
    const { home } = machineHome();

    const machineLog = collect({ home }).logs.find(
      (log) => log.label === "Desktop main (machine)",
    );

    expect(machineLog?.error).toBe("(not present)");
  });

  it("never writes to or throws on a registry it cannot understand", () => {
    // `ProjectRegistry` migrates a v1 file by writing it back and throws on an
    // unknown version. A collector that runs on a damaged machine may do
    // neither: the report is the last thing that still works there.
    const { home, adeDir } = machineHome();
    const registryPath = path.join(adeDir, "projects.json");
    fs.mkdirSync(adeDir, { recursive: true });
    fs.writeFileSync(registryPath, '{"version":99,"projects":[', "utf8");
    const before = fs.readFileSync(registryPath, "utf8");

    expect(() => collect({ home })).not.toThrow();
    expect(collect({ home }).projectRoot).toBeNull();
    expect(fs.readFileSync(registryPath, "utf8")).toBe(before);
  });

  it("treats a legacy v1 record with no visibility as usable", () => {
    const { home, adeDir } = machineHome();
    const root = project(home, "legacy", { "main.jsonl": '{"event":"legacy"}\n' });
    fs.writeFileSync(
      path.join(adeDir, "projects.json"),
      JSON.stringify({ version: 1, projects: [{ rootPath: root }] }),
      "utf8",
    );

    expect(resolveMostRecentProjectRoot(path.join(adeDir, "projects.json"))).toBe(root);
  });

  it("prefers a recent entry over a system one even when the system one is newer", () => {
    const { home, adeDir } = machineHome();
    const system = project(home, "system", {});
    const recent = project(home, "recent", {});
    writeRegistry(adeDir, [
      { rootPath: system, lastOpenedAt: 9_999, catalogVisibility: "system" },
      { rootPath: recent, lastOpenedAt: 1, catalogVisibility: "recent" },
    ]);

    expect(resolveMostRecentProjectRoot(path.join(adeDir, "projects.json"))).toBe(recent);
  });
});

describe("the new sources go through redaction", () => {
  it("redacts a token and the user's home out of the service definition", () => {
    const { home } = machineHome();
    const agents = path.join(home, "Library", "LaunchAgents");
    fs.mkdirSync(agents, { recursive: true });
    // Assembled from segments so the working tree never carries a
    // secret-shaped literal (same convention as diagnosticReport.test.ts).
    const fakeKey = ["sk", "live", "abcdefghijklmnopqrstuvwxyz012345"].join("-");
    fs.writeFileSync(
      path.join(agents, "com.ade.runtime.plist"),
      [
        "<plist><dict>",
        "<key>ANTHROPIC_API_KEY</key>",
        `<string>${fakeKey}</string>`,
        "<key>ADE_HOME</key>",
        `<string>${path.join(home, ".ade")}</string>`,
        "</dict></plist>",
      ].join("\n"),
      "utf8",
    );
    const sources = collect({ home });

    const report = buildDiagnosticReport({
      generatedAt: "2026-08-19T00:00:00.000Z",
      app: { version: "1.2.61", platform: "darwin", arch: "arm64" },
      identity: { installId: "ade_test" },
      context: { surface: "cli" },
      serviceDefinition: sources.serviceDefinition,
      logs: sources.logs,
      notes: sources.notes,
      redaction: { ...sources.redaction, homeDir: home, username: "ada" },
    });

    expect(report).toContain("## Background service definition");
    expect(report).not.toContain(fakeKey);
    expect(report).toContain("<token>");
    expect(report).not.toContain(home);
  });

  it("redacts the fallback project's path out of the log tails it added", () => {
    const { home, adeDir } = machineHome();
    const root = project(home, "photon", {
      "main.jsonl": '{"event":"open_failed","projectRoot":"__ROOT__"}\n',
    });
    fs.writeFileSync(
      path.join(root, ".ade", "transcripts", "logs", "main.jsonl"),
      `{"event":"open_failed","projectRoot":"${root}"}\n`,
      "utf8",
    );
    writeRegistry(adeDir, [{ rootPath: root, lastOpenedAt: 5, catalogVisibility: "recent" }]);
    const sources = collect({ home });

    const report = buildDiagnosticReport({
      generatedAt: "2026-08-19T00:00:00.000Z",
      app: { version: "1.2.61", platform: "darwin", arch: "arm64" },
      identity: { installId: "ade_test" },
      // No project open: the fallback root reaches the report only through the
      // collector's redaction context, so if that is not wired the project's
      // absolute path ships in a document the user pastes into a public issue.
      context: { surface: "cli", projectRoot: null },
      logs: sources.logs,
      redaction: { ...sources.redaction, homeDir: home },
    });

    expect(report).toContain("open_failed");
    expect(report).not.toContain(root);
    expect(report).toContain("<project:photon#");
  });

  /**
   * The section that would have named the friend's problem on line one: a
   * project in iCloud Drive whose files are not on the disk. It is collected
   * with pure `fs` calls, so it is there on the machine where the brain will
   * not start — which is the only machine that ever needs it.
   */
  describe("storage environment", () => {
    it("classifies both roots and counts the files it sampled", () => {
      const { home, adeDir } = machineHome();
      const root = project(home, "photon");
      // Big enough to own disk blocks everywhere: NTFS keeps a file of a few
      // hundred bytes inside its MFT record, which reads as zero blocks.
      fs.writeFileSync(path.join(root, "README.md"), "hello\n".repeat(1000), "utf8");
      const sources = collect({ home, projectRoot: root });

      expect(sources.storageEnvironment.roots.map((entry) => entry.label))
        .toEqual(["DAEX home", "Project"]);
      for (const entry of sources.storageEnvironment.roots) {
        expect(entry.location).toBe("local");
        expect(entry.datalessFiles).toBe(0);
        expect(entry.error).toBeUndefined();
      }
      expect(sources.storageEnvironment.roots[1]?.sampledFiles).toBeGreaterThan(0);
      expect(sources.storageEnvironment.process.platform).toBe("darwin");
      expect(adeDir).toContain(".ade");
    });

    it("collects without running a single command", () => {
      const { home } = machineHome();
      // `noCommands` refuses every subprocess, so a section that needed one
      // could not have been built. Nothing here starts or dials the brain.
      const sources = collect({ home, runCommand: noCommands });
      expect(sources.storageEnvironment.roots).toHaveLength(1);
      expect(sources.storageEnvironment.limitations[0]).toContain("materialization policy");
    });

    it("reads the materialization policy off this machine's own launch agent", () => {
      const { home } = machineHome();
      const agentDir = path.join(home, "Library", "LaunchAgents");
      fs.mkdirSync(agentDir, { recursive: true });
      fs.writeFileSync(
        path.join(agentDir, "com.ade.runtime.plist"),
        "<dict>\n<key>MaterializeDatalessFiles</key>\n<true/>\n</dict>\n",
        "utf8",
      );

      const sources = collect({ home });
      expect(sources.storageEnvironment.process.materializeDatalessFiles).toBe(true);
    });

    it("reports no policy at all when no launch agent is installed", () => {
      const { home } = machineHome();
      const sources = collect({ home });
      expect(sources.storageEnvironment.process.materializeDatalessFiles).toBeNull();
    });

    it("renders the section as enums and counts, with no path in it", () => {
      const { home } = machineHome();
      const root = project(home, "photon");
      // Owns disk blocks on NTFS too (see above).
      fs.writeFileSync(path.join(root, "README.md"), "hello\n".repeat(1000), "utf8");
      const agentDir = path.join(home, "Library", "LaunchAgents");
      fs.mkdirSync(agentDir, { recursive: true });
      // A launch agent that names the key and denies it: the case where reads
      // fail inside ADE and succeed in Terminal on the very same files.
      fs.writeFileSync(
        path.join(agentDir, "com.ade.runtime.plist"),
        "<dict>\n<key>MaterializeDatalessFiles</key>\n<false/>\n</dict>\n",
        "utf8",
      );
      const sources = collect({ home, projectRoot: root });

      const report = buildDiagnosticReport({
        generatedAt: "2026-08-21T00:00:00.000Z",
        app: { version: "1.2.63", platform: "darwin", arch: "arm64" },
        identity: { installId: "ade_test" },
        context: { surface: "cli", projectRoot: root },
        storageEnvironment: sources.storageEnvironment,
        redaction: { ...sources.redaction, homeDir: home },
      });

      expect(report).toContain("## Storage environment");
      expect(report).toContain("- Project: local — 0 of");
      expect(report).toContain("sampled files not downloaded");
      expect(report).toContain("NOT allowed to download evicted files");
      expect(report).not.toContain(root);
      expect(report).not.toContain("README.md");
    });
  });
});
