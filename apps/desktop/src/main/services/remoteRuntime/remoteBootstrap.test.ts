import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { Client } from "ssh2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteRuntimeTarget } from "../../../shared/types/remoteRuntime";
import type { RemoteTargetRegistry } from "./remoteTargetRegistry";
import type { DesktopPairedMachineStore } from "./syncPairedMachineStore";
import {
  bootstrapRemoteRuntime,
  buildRemoteRuntimeEnvironmentPrefix,
  coerceProjects,
  formatOpenSshSpawnError,
  normalizeRemoteArch,
  parseWindowsRemoteDetection,
  normalizeRuntimeVersion,
  resolveRemoteRuntimeLayout,
  resolveRemoteRuntimeLayoutCandidates,
  resolveWindowsRemoteRuntimeLayout,
  selectRemoteRuntimeVersion,
  shouldUploadBundledRuntime,
  validateRemoteRuntimeInitializeResult,
  windowsPowerShellCommand,
  windowsRuntimeRpcCommand,
  windowsSftpPath,
} from "./remoteBootstrap";
import { RemoteConnectionPool } from "./remoteConnectionPool";

const connectSshWithRouteMock = vi.hoisted(() => vi.fn());
const execSshMock = vi.hoisted(() => vi.fn());
const execSshWithInputMock = vi.hoisted(() => vi.fn());
const openSshRuntimeTransportMock = vi.hoisted(() => vi.fn());
const spawnMock = vi.hoisted(() => vi.fn());
const initializeMock = vi.hoisted(() => vi.fn());
const callMock = vi.hoisted(() => vi.fn());
const runtimeRpcClientMock = vi.hoisted(() => vi.fn());

const guardedUploadCommandPattern = (remoteFilePattern: string): RegExp =>
  new RegExp(
    String.raw`^umask 077; cat >> ${remoteFilePattern} & ade_upload_pid=\$!; .*sleep 75; .*exit "\$ade_upload_status"$`,
  );

// The pool reads the app's path for bundled runtimes; there is none in these tests.
const electronAppPath = vi.hoisted(() => ({ value: "/nonexistent" }));
vi.mock("electron", () => ({ app: { getAppPath: () => electronAppPath.value } }));

vi.mock("node:child_process", () => ({
  spawn: spawnMock,
}));

vi.mock("./sshTransport", () => ({
  connectSshWithRoute: connectSshWithRouteMock,
  execSsh: execSshMock,
  execSshWithInput: execSshWithInputMock,
  openSshRuntimeTransport: openSshRuntimeTransportMock,
}));

vi.mock("./runtimeRpcClient", () => ({
  RuntimeRpcClient: runtimeRpcClientMock,
}));

// These flow tests describe a desktop with no sidecar for the remote's target
// and no reachable release, i.e. the pre-fetch-fallback behaviour. Release
// downloads are covered end to end in remoteSidecarCache.test.ts; stubbing them
// here keeps this suite offline.
vi.mock("./remoteSidecarCache", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./remoteSidecarCache")>();
  return {
    ...actual,
    resolveRemoteRuntimeSidecars: vi.fn(async (args: { archLabel: string }) => {
      throw new actual.RemoteSidecarFetchError(
        `No published ${args.archLabel} runtime in this test.`,
        { kind: "unavailable" },
      );
    }),
  };
});

describe("normalizeRemoteArch", () => {
  it("normalizes supported uname platform and architecture pairs", () => {
    expect(normalizeRemoteArch("Darwin arm64")).toEqual({
      platform: "darwin",
      arch: "arm64",
      label: "darwin-arm64",
    });
    expect(normalizeRemoteArch("Linux x86_64")).toEqual({
      platform: "linux",
      arch: "x64",
      label: "linux-x64",
    });
    expect(normalizeRemoteArch("Linux aarch64")).toEqual({
      platform: "linux",
      arch: "arm64",
      label: "linux-arm64",
    });
  });

  it("rejects unsupported remote ADE service targets instead of guessing", () => {
    expect(() => normalizeRemoteArch("FreeBSD riscv64")).toThrowError(
      expect.objectContaining({
        info: expect.objectContaining({
          kind: "unsupported_os",
          detail: "FreeBSD riscv64",
        }),
      }),
    );
    expect(() => normalizeRemoteArch("Linux riscv64")).toThrow(/unsupported remote daex service platform/i);
  });
});

describe("formatOpenSshSpawnError", () => {
  it("turns a missing Windows OpenSSH client into an actionable prerequisite diagnostic", () => {
    const error = Object.assign(new Error("spawn ssh ENOENT"), { code: "ENOENT" });
    expect(formatOpenSshSpawnError(error, "win32")).toMatch(
      /Windows OpenSSH Client is unavailable.*Optional Features.*Add-WindowsCapability.*restart DAEX/i,
    );
  });

  it("preserves ordinary OpenSSH spawn failures on other platforms", () => {
    expect(formatOpenSshSpawnError(new Error("permission denied"), "linux"))
      .toBe("SSH upload process failed: permission denied");
  });
});

describe("Windows remote runtime bootstrap contracts", () => {
  const detection = (overrides: Record<string, unknown> = {}) => JSON.stringify({
    platform: "win32",
    arch: "X64",
    productName: "Windows 11 Pro",
    displayVersion: "24H2",
    buildNumber: 26100,
    userProfile: "C:\\Users\\Ada Dev",
    sshdStatus: "Running",
    ...overrides,
  });

  it("accepts supported Windows 10/11 x64 metadata and rejects ARM64, Server, and pre-22H2", () => {
    expect(parseWindowsRemoteDetection(detection())).toMatchObject({
      platform: "win32",
      arch: "x64",
      label: "win32-x64",
      buildNumber: 26100,
    });
    expect(parseWindowsRemoteDetection(detection({
      productName: "Windows 10 Pro",
      displayVersion: "22H2",
      buildNumber: 19045,
    })).buildNumber).toBe(19045);
    expect(() => parseWindowsRemoteDetection(detection({ arch: "Arm64" }))).toThrow(/x64 only/i);
    expect(() => parseWindowsRemoteDetection(detection({ productName: "Windows Server 2025" }))).toThrow(/not Windows Server/i);
    expect(() => parseWindowsRemoteDetection(detection({ productName: "Windows 10 Pro", buildNumber: 19044 }))).toThrow(/build 19045/i);
  });

  it("builds channel-separated native paths and SFTP paths when the profile contains spaces", () => {
    const layout = resolveWindowsRemoteRuntimeLayout("C:\\Users\\Ada Dev", {
      ADE_PACKAGE_CHANNEL: "alpha",
    } as NodeJS.ProcessEnv);
    expect(layout.adeHome).toBe("C:\\Users\\Ada Dev\\.ade-alpha");
    expect(layout.binary).toBe("C:\\Users\\Ada Dev\\.ade-alpha\\bin\\ade.exe");
    expect(windowsSftpPath(layout.binary)).toBe("/C:/Users/Ada Dev/.ade-alpha/bin/ade.exe");
  });

  it("encodes PowerShell so profile spaces and metacharacters never appear in the SSH command", () => {
    const profile = "C:\\Users\\Ada Dev & Ops's [lab]";
    const layout = resolveWindowsRemoteRuntimeLayout(profile, {} as NodeJS.ProcessEnv);
    const command = windowsRuntimeRpcCommand({
      layout,
      nativeDepsReady: true,
      ptyHostWorkerReady: true,
    });
    expect(command).toMatch(/^powershell.exe .* -EncodedCommand [A-Za-z0-9+/=]+$/);
    expect(command).not.toContain(profile);
    expect(command).not.toContain("& Ops");
    const encoded = command.split(" ").at(-1) ?? "";
    const script = Buffer.from(encoded, "base64").toString("utf16le");
    expect(script).toContain("Ada Dev & Ops''s [lab]");
    expect(script).toContain("'rpc', '--stdio'");
    expect(script).toContain("$env:NODE_PATH");
  });

  it("uses a fixed encoded command for platform probes", () => {
    const command = windowsPowerShellCommand("Write-Output 'ok'");
    expect(command).toMatch(/^powershell.exe .* -EncodedCommand [A-Za-z0-9+/=]+$/);
    expect(Buffer.from(command.split(" ").at(-1) ?? "", "base64").toString("utf16le"))
      .toBe("Write-Output 'ok'");
  });
});

describe("normalizeRuntimeVersion", () => {
  it("normalizes plain and prefixed ADE version output", () => {
    expect(normalizeRuntimeVersion("1.0.0-beta.1\n")).toBe("1.0.0-beta.1");
    expect(normalizeRuntimeVersion("ade 1.0.0-beta.1\n")).toBe("1.0.0-beta.1");
    expect(normalizeRuntimeVersion("daex 1.0.0-beta.1\n")).toBe("1.0.0-beta.1");
  });

  it("returns null for empty version output", () => {
    expect(normalizeRuntimeVersion("\n")).toBeNull();
  });
});

describe("selectRemoteRuntimeVersion", () => {
  it("prefers executable output over the marker file", () => {
    expect(selectRemoteRuntimeVersion({
      markerVersion: "1.0.0",
      executableVersion: "1.0.1",
    })).toBe("1.0.1");
  });

  it("uses the marker when the executable cannot report a version", () => {
    expect(selectRemoteRuntimeVersion({
      markerVersion: "1.0.0",
      executableVersion: null,
    })).toBe("1.0.0");
  });

  it("uses the marker when the executable reports the placeholder version", () => {
    expect(selectRemoteRuntimeVersion({
      markerVersion: "1.0.0",
      executableVersion: "0.0.0",
    })).toBe("1.0.0");
  });
});

describe("shouldUploadBundledRuntime", () => {
  it("uploads when the marker matches but the remote executable is missing", () => {
    expect(shouldUploadBundledRuntime({
      localBinaryAvailable: true,
      executableVersion: null,
      appVersion: "1.0.0",
    })).toBe(true);
  });

  it("skips upload when the executable itself matches the desktop version", () => {
    expect(shouldUploadBundledRuntime({
      localBinaryAvailable: true,
      executableVersion: "1.0.0",
      appVersion: "1.0.0",
      localBinarySha256: "abc",
      remoteBinarySha256: "abc",
    })).toBe(false);
  });

  it("skips upload when a placeholder executable has a matching marker and binary identity", () => {
    expect(shouldUploadBundledRuntime({
      localBinaryAvailable: true,
      executableVersion: "0.0.0",
      markerVersion: "1.0.0",
      appVersion: "1.0.0",
      localBinarySha256: "abc",
      remoteBinarySha256: "abc",
      remoteBinaryMatchesLocal: true,
    })).toBe(false);
  });

  it("uploads when the executable version matches but the binary hash changed", () => {
    expect(shouldUploadBundledRuntime({
      localBinaryAvailable: true,
      executableVersion: "1.0.0",
      appVersion: "1.0.0",
      localBinarySha256: "new",
      remoteBinarySha256: "old",
    })).toBe(true);
  });

  it("uploads when marker files match but the actual remote binary does not", () => {
    expect(shouldUploadBundledRuntime({
      localBinaryAvailable: true,
      executableVersion: "1.0.0",
      appVersion: "1.0.0",
      localBinarySha256: "abc",
      remoteBinarySha256: "abc",
      remoteBinaryMatchesLocal: false,
    })).toBe(true);
  });

  it("does not upload when no bundled runtime exists for the remote architecture", () => {
    expect(shouldUploadBundledRuntime({
      localBinaryAvailable: false,
      executableVersion: null,
      appVersion: "1.0.0",
    })).toBe(false);
  });
});

describe("buildRemoteRuntimeEnvironmentPrefix", () => {
  it("adds ADE and user-install bins to the remote runtime PATH", () => {
    expect(buildRemoteRuntimeEnvironmentPrefix({
      archLabel: "linux-x64",
      nativeDepsReady: false,
      layout: resolveRemoteRuntimeLayout({} as NodeJS.ProcessEnv),
    })).toBe('ADE_HOME="$HOME/.ade" PATH="$HOME/.ade/bin:$HOME/.local/bin:$HOME/.npm-global/bin${PATH:+:$PATH}" ADE_DEFAULT_ROLE="cto" ');
  });

  it("adds the uploaded native dependency bundle to NODE_PATH", () => {
    expect(buildRemoteRuntimeEnvironmentPrefix({
      archLabel: "darwin-arm64",
      nativeDepsReady: true,
      layout: resolveRemoteRuntimeLayout({} as NodeJS.ProcessEnv),
    })).toContain('NODE_PATH="$HOME/.ade/runtime/darwin-arm64/node_modules${NODE_PATH:+:$NODE_PATH}"');
  });

  it("adds the uploaded PTY host worker path when the worker artifact is ready", () => {
    expect(buildRemoteRuntimeEnvironmentPrefix({
      archLabel: "darwin-arm64",
      nativeDepsReady: true,
      ptyHostWorkerReady: true,
      ptyHostWorkerNodePath: "/usr/local/bin/node",
      layout: resolveRemoteRuntimeLayout({} as NodeJS.ProcessEnv),
    })).toContain('ADE_PTY_HOST_WORKER_PATH="$HOME/.ade/runtime/ptyHostWorker.cjs" ADE_PTY_HOST_WORKER_NODE=\'/usr/local/bin/node\'');
  });

  it("can point the PTY host worker at the internal ADE runtime command", () => {
    expect(buildRemoteRuntimeEnvironmentPrefix({
      archLabel: "darwin-arm64",
      nativeDepsReady: true,
      ptyHostWorkerReady: true,
      ptyHostWorkerCommandExpr: "$HOME/.ade/bin/ade",
      layout: resolveRemoteRuntimeLayout({} as NodeJS.ProcessEnv),
    })).toContain('ADE_PTY_HOST_WORKER_COMMAND="$HOME/.ade/bin/ade"');
  });

  it("can suppress service installation for shared runtime fallback sessions", () => {
    expect(buildRemoteRuntimeEnvironmentPrefix({
      archLabel: "linux-x64",
      nativeDepsReady: false,
      layout: resolveRemoteRuntimeLayout({} as NodeJS.ProcessEnv),
      disableRuntimeServiceInstall: true,
    })).toBe('ADE_HOME="$HOME/.ade" PATH="$HOME/.ade/bin:$HOME/.local/bin:$HOME/.npm-global/bin${PATH:+:$PATH}" ADE_DEFAULT_ROLE="cto" ADE_DISABLE_RUNTIME_SERVICE_INSTALL=1 ');
  });

  it("uses an isolated remote path for Alpha, and the shared home for a leftover beta value", () => {
    const alphaLayout = resolveRemoteRuntimeLayout({ ADE_PACKAGE_CHANNEL: "alpha" } as NodeJS.ProcessEnv);
    const betaLayout = resolveRemoteRuntimeLayout({ ADE_PACKAGE_CHANNEL: "beta" } as NodeJS.ProcessEnv);

    expect(alphaLayout).toMatchObject({
      homeDirName: ".ade-alpha",
      binaryRelative: ".ade-alpha/bin/ade",
      versionExpr: "$HOME/.ade-alpha/bin/ade.version",
    });
    expect(buildRemoteRuntimeEnvironmentPrefix({
      archLabel: "darwin-arm64",
      nativeDepsReady: true,
      layout: alphaLayout,
    })).toBe('ADE_HOME="$HOME/.ade-alpha" PATH="$HOME/.ade-alpha/bin:$HOME/.local/bin:$HOME/.npm-global/bin${PATH:+:$PATH}" ADE_DEFAULT_ROLE="cto" ADE_PACKAGE_CHANNEL="alpha" ADE_DISABLE_RUNTIME_SERVICE_INSTALL=1 NODE_PATH="$HOME/.ade-alpha/runtime/darwin-arm64/node_modules${NODE_PATH:+:$NODE_PATH}" ');
    // Beta is an update track of the normal install, which lives in ~/.ade.
    expect(betaLayout).toMatchObject({
      homeDirName: ".ade",
      binaryRelative: ".ade/bin/ade",
      versionExpr: "$HOME/.ade/bin/ade.version",
    });
  });

  it("checks the selected channel first, then falls back to shared and other channel runtime homes", () => {
    expect(resolveRemoteRuntimeLayoutCandidates({} as NodeJS.ProcessEnv).map((layout) => layout.homeDirName)).toEqual([
      ".ade",
      ".ade-alpha",
    ]);
    expect(resolveRemoteRuntimeLayoutCandidates({ ADE_PACKAGE_CHANNEL: "alpha" } as NodeJS.ProcessEnv).map((layout) => layout.homeDirName)).toEqual([
      ".ade-alpha",
      ".ade",
    ]);
  });
});

describe("validateRemoteRuntimeInitializeResult", () => {
  it("accepts a multi-project runtime with the expected version and keeps the optional capabilities it reports", () => {
    const info = validateRemoteRuntimeInitializeResult({
      expectedVersion: "1.0.0",
      result: {
        runtimeInfo: { version: "1.0.0", multiProject: true },
        capabilities: {
          projects: true,
          machineProjects: {
            browseDirectories: true,
            getDetail: true,
            getWorkSummary: true,
            getDefaultParentDir: true,
            create: true,
            clone: true,
            listMyGitHubRepos: true,
            removeCopy: true,
            copySize: true,
          },
        },
      },
    });
    // An optional capability the brain reports must reach the desktop, or a
    // remote folder delete is refused and a remote copy's size reads "Update".
    expect(info.capabilities.machineProjects).toMatchObject({ removeCopy: true, copySize: true });
  });

  it("reads the far brain's update facts onto this computer's clock, and ignores sleep-blind uptime", () => {
    // These decide when another machine's update card gives up and what it names.
    vi.useFakeTimers();
    vi.setSystemTime(5_000_000);
    try {
      const read = (runtimeInfo: Record<string, unknown>) => validateRemoteRuntimeInitializeResult({
        expectedVersion: null,
        result: { runtimeInfo: { version: "1.2.131", multiProject: true, ...runtimeInfo }, capabilities: { projects: true } },
      });
      const info = read({
        uptimeMs: 1_000,
        startedAgoMs: 90_000,
        lastUpdateBlock: {
          ageMs: 20_000,
          targetVersion: " 1.2.132 ",
          holders: [{ pid: 7292, name: "node.exe", path: "C:\\dev\\node.exe" }, { pid: "x", name: "bad" }, { pid: 8, name: " " }],
        },
      });
      expect(info.hostStartedAt).toBe(5_000_000 - 90_000);
      expect(info.hostUpdateBlock).toEqual({
        at: 5_000_000 - 20_000,
        targetVersion: "1.2.132",
        holders: [{ pid: 7292, name: "node.exe", path: "C:\\dev\\node.exe" }],
      });
      // A brain from before `startedAgoMs` sends only uptime, which stops while a
      // Mac or Linux machine sleeps: no start time beats a wrong one.
      const older = read({ uptimeMs: 1_000, lastUpdateBlock: { targetVersion: "1.2.132", holders: [] } });
      expect(older.hostStartedAt).toBeNull();
      expect(older.hostUpdateBlock).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects a stale single-project runtime", () => {
    expect(() => validateRemoteRuntimeInitializeResult({
      expectedVersion: null,
      result: {
        runtimeInfo: { version: "0.9.0" },
        capabilities: { actions: { listChanged: true } },
      },
    })).toThrow(/multi-project/i);
  });

  it("accepts compatible older runtimes and records missing machine-level project capabilities", () => {
    const info = validateRemoteRuntimeInitializeResult({
      expectedVersion: "1.0.0",
      result: {
        runtimeInfo: { version: "0.9.0", multiProject: true },
        capabilities: { projects: true },
      },
    });
    expect(info.version).toBe("0.9.0");
    expect(info.capabilities.machineProjects.browseDirectories).toBe(false);
    expect(info.compatibilityWarnings.join("\n")).not.toMatch(/This machine is on ADE/i);
    expect(info.compatibilityWarnings.join("\n")).toMatch(/missing project capabilities/i);
  });

  it("does not reject a bundled runtime solely for reporting a different compatible version", () => {
    expect(validateRemoteRuntimeInitializeResult({
      expectedVersion: "1.0.0",
      result: {
        runtimeInfo: { version: "0.9.0", multiProject: true },
        capabilities: {
          projects: true,
          machineProjects: {
            browseDirectories: true,
            getDetail: true,
            getWorkSummary: true,
            getDefaultParentDir: true,
            create: true,
            clone: true,
            listMyGitHubRepos: true,
          },
        },
      },
    }).compatibilityWarnings.join("\n")).not.toMatch(/This machine is on ADE|Remote ADE service reported/i);
  });
});

const APP_VERSION = "2.0.0";
const USER_CONNECT = { initiatedBy: "user" as const, isAbandoned: () => false };

const uploadTarget: RemoteRuntimeTarget = {
  id: "target-1",
  name: "Build host",
  hostname: "build-host.local",
  sshUser: "ade",
  port: 22,
  sshKeyPath: null,
  lastSeenArch: null,
  runtimeBinaryVersion: null,
  lastConnectedAt: null,
};

const uploadRoute = {
  hostname: uploadTarget.hostname,
  port: uploadTarget.port,
  source: "manual" as const,
  lastSucceededAt: null,
};

function ok(stdout = "") {
  return { stdout, stderr: "", code: 0 };
}

const REMOTE_PREFLIGHT_MARKER_PREFIX = "__ade_remote_preflight_";

function remotePreflightOutput(fields: Record<string, string | null | undefined>): string {
  return Object.entries(fields)
    .map(([field, value]) => `\n${REMOTE_PREFLIGHT_MARKER_PREFIX}${field}__\n${value ?? ""}`)
    .join("");
}

function isRemoteRuntimeIdentityCommand(command: string, homeDirName = ".ade"): boolean {
  const home = `$HOME/${homeDirName}`;
  return (
    command.includes(`${REMOTE_PREFLIGHT_MARKER_PREFIX}marker_version__`) &&
    command.includes(`cat ${home}/bin/ade.version 2>/dev/null || true`) &&
    command.includes(`${REMOTE_PREFLIGHT_MARKER_PREFIX}marker_sha256__`) &&
    command.includes(`cat ${home}/bin/ade.sha256 2>/dev/null || true`) &&
    command.includes(`${REMOTE_PREFLIGHT_MARKER_PREFIX}executable_version__`) &&
    command.includes(`test -x ${home}/bin/ade && ${home}/bin/ade --version 2>/dev/null || true`)
  );
}

function remoteRuntimeIdentityOk(args: {
  markerVersion?: string | null;
  sha256?: string | null;
  executableVersion?: string | null;
}): ReturnType<typeof ok> {
  return ok(remotePreflightOutput({
    marker_version: args.markerVersion ?? "",
    marker_sha256: args.sha256 ?? "",
    executable_version: args.executableVersion ?? "",
  }));
}

function isRemoteRuntimeSupportCommand(command: string): boolean {
  return command.includes(`${REMOTE_PREFLIGHT_MARKER_PREFIX}node_path__`) &&
    command.includes("command -v node || true");
}

function remoteRuntimeSupportOk(args: {
  nodePath?: string | null;
  nativeDepsReady?: boolean;
  ptyHostWorkerReady?: boolean;
  macDesktopDriverReady?: boolean;
} = {}): ReturnType<typeof ok> {
  return ok(remotePreflightOutput({
    node_path: args.nodePath === undefined ? "/usr/local/bin/node" : args.nodePath,
    native_deps_ready: args.nativeDepsReady ? "ok" : "",
    pty_host_worker_ready: args.ptyHostWorkerReady ? "ok" : "",
    mac_desktop_driver_ready: args.macDesktopDriverReady ? "ok" : "",
  }));
}

function resolvedRemotePath(command: string): ReturnType<typeof ok> | null {
  if (!command.startsWith("printf '%s' ")) return null;
  return ok(command.slice("printf '%s' ".length).replace("$HOME", "/home/ade"));
}

function defaultRemoteBootstrapCommand(command: string): ReturnType<typeof ok> {
  if (isRemoteRuntimeSupportCommand(command)) return remoteRuntimeSupportOk();
  if (/^mkdir -p \$HOME\/\.ade(?:-alpha|-beta)? && df -kP \$HOME\/\.ade(?:-alpha|-beta)?$/u.test(command)) {
    return ok([
      "Filesystem 1024-blocks Used Available Capacity Mounted on",
      "/dev/test 10485760 1 10485759 1% /home/ade",
      "",
    ].join("\n"));
  }
  throw new Error(`Unexpected SSH command: ${command}`);
}

function createFakeSpawnProcess(options: { closeCode?: number; error?: Error; stderr?: string } = {}) {
  const child = new EventEmitter() as EventEmitter & {
    stdin: EventEmitter & {
      write: ReturnType<typeof vi.fn>;
      end: ReturnType<typeof vi.fn>;
      destroy: ReturnType<typeof vi.fn>;
    };
    stderr: EventEmitter;
    kill: ReturnType<typeof vi.fn>;
  };
  child.stderr = new EventEmitter();
  child.stdin = Object.assign(new EventEmitter(), {
    write: vi.fn(() => true),
    end: vi.fn(),
    destroy: vi.fn(),
  });
  child.kill = vi.fn();
  setImmediate(() => {
    if (options.error) {
      child.emit("error", options.error);
      return;
    }
    if (options.stderr) child.stderr.emit("data", Buffer.from(options.stderr));
    child.emit("close", options.closeCode ?? 0, null);
  });
  return child;
}

function createTempResources(
  archLabel = "linux-x64",
  options: { agentSkills?: boolean; nativeDeps?: boolean; ptyHostWorker?: boolean; macDesktopDriver?: boolean } = {},
): {
  resourcesPath: string;
  binaryPath: string;
  binarySha256: string;
  agentSkillPath: string | null;
  agentSkillSha256: string | null;
  ptyHostWorkerPath: string | null;
  ptyHostWorkerSha256: string | null;
  macDesktopDriverPath: string | null;
  macDesktopDriverSha256: string | null;
  cleanup: () => void;
} {
  const resourcesPath = fs.mkdtempSync(path.join(os.tmpdir(), "ade-remote-runtime-"));
  const runtimeDir = path.join(resourcesPath, "runtime");
  fs.mkdirSync(runtimeDir, { recursive: true });
  const binaryPath = path.join(runtimeDir, archLabel === "win32-x64"
    ? `ade-${archLabel}.exe`
    : `ade-${archLabel}`);
  fs.writeFileSync(binaryPath, "#!/bin/sh\n");
  if (options.nativeDeps) {
    fs.writeFileSync(path.join(runtimeDir, `ade-${archLabel}.native.tar.gz`), "native deps fixture\n");
  }
  let agentSkillPath: string | null = null;
  let agentSkillSha256: string | null = null;
  if (options.agentSkills) {
    const skillDir = path.join(resourcesPath, "agent-skills", "ade-cli-control-plane");
    fs.mkdirSync(skillDir, { recursive: true });
    agentSkillPath = path.join(skillDir, "SKILL.md");
    fs.writeFileSync(agentSkillPath, "# ADE CLI control plane\n");
    agentSkillSha256 = crypto.createHash("sha256").update(fs.readFileSync(agentSkillPath)).digest("hex");
  }
  let ptyHostWorkerPath: string | null = null;
  let ptyHostWorkerSha256: string | null = null;
  if (options.ptyHostWorker) {
    const adeCliDir = path.join(resourcesPath, "ade-cli");
    fs.mkdirSync(adeCliDir, { recursive: true });
    ptyHostWorkerPath = path.join(adeCliDir, "ptyHostWorker.cjs");
    fs.writeFileSync(ptyHostWorkerPath, "process.on('message', () => {});\n");
    ptyHostWorkerSha256 = crypto.createHash("sha256").update(fs.readFileSync(ptyHostWorkerPath)).digest("hex");
  }
  let macDesktopDriverPath: string | null = null;
  let macDesktopDriverSha256: string | null = null;
  if (options.macDesktopDriver) {
    const nativeDir = path.join(resourcesPath, "native");
    fs.mkdirSync(nativeDir, { recursive: true });
    macDesktopDriverPath = path.join(nativeDir, "ade-desktop-driver");
    fs.writeFileSync(macDesktopDriverPath, "driver fixture\n");
    macDesktopDriverSha256 = crypto.createHash("sha256").update(fs.readFileSync(macDesktopDriverPath)).digest("hex");
  }
  const binarySha256 = crypto.createHash("sha256").update(fs.readFileSync(binaryPath)).digest("hex");
  return {
    resourcesPath,
    binaryPath,
    binarySha256,
    agentSkillPath,
    agentSkillSha256,
    ptyHostWorkerPath,
    ptyHostWorkerSha256,
    macDesktopDriverPath,
    macDesktopDriverSha256,
    cleanup: () => fs.rmSync(resourcesPath, { recursive: true, force: true }),
  };
}

function createFakeSsh(options: {
  execError?: Error;
  channelError?: Error;
  closeCode?: number;
  stderr?: string;
  sftpError?: Error;
  sftpTransferError?: Error;
} = {}) {
  const exec = vi.fn((command: string, callback: (error: Error | null, channel?: PassThrough & { stderr: PassThrough }) => void) => {
    if (options.execError) {
      setImmediate(() => callback(options.execError!));
      return;
    }
    const channel = new PassThrough() as PassThrough & { stderr: PassThrough };
    channel.stderr = new PassThrough();
    channel.resume();
    channel.on("finish", () => {
      setImmediate(() => {
        if (options.channelError) {
          channel.emit("error", options.channelError);
          return;
        }
        if (options.stderr) channel.stderr.emit("data", Buffer.from(options.stderr));
        channel.emit("exit", options.closeCode ?? 0, null);
        channel.emit("close", options.closeCode ?? 0, null);
      });
    });
    callback(null, channel);
  });
  const sftpWrapper = Object.assign(new EventEmitter(), {
    fastPut: vi.fn((localPath: string, _remotePath: string, transferOptions: { step?: (total: number, nb: number, fsize: number) => void }, callback: (error?: Error) => void) => {
      const size = fs.statSync(localPath).size;
      transferOptions.step?.(size, size, size);
      setImmediate(() => callback(options.sftpTransferError));
    }),
    end: vi.fn(),
    destroy: vi.fn(),
  });
  const sftp = vi.fn((callback: (error: Error | undefined, wrapper?: typeof sftpWrapper) => void) => {
    setImmediate(() => {
      if (options.sftpError) {
        callback(options.sftpError);
        return;
      }
      callback(undefined, sftpWrapper);
    });
  });
  const end = vi.fn();
  const ssh = Object.assign(new EventEmitter(), { exec, sftp, end }) as unknown as Client;
  return { ssh, exec, sftp, sftpWrapper, end };
}

function createRegistry() {
  return {
    update: vi.fn((_id: string, patch: Partial<RemoteRuntimeTarget>) => ({
      ...uploadTarget,
      ...patch,
    })),
  } as unknown as RemoteTargetRegistry & { update: ReturnType<typeof vi.fn> };
}

describe("bootstrapRemoteRuntime upload flow", () => {
  let cleanupResources: (() => void) | null = null;
  const originalPackageChannel = process.env.ADE_PACKAGE_CHANNEL;

  beforeEach(() => {
    delete process.env.ADE_PACKAGE_CHANNEL;
    connectSshWithRouteMock.mockReset();
    execSshMock.mockReset();
    execSshWithInputMock.mockReset();
    openSshRuntimeTransportMock.mockReset();
    spawnMock.mockReset();
    initializeMock.mockReset();
    callMock.mockReset();
    runtimeRpcClientMock.mockReset();
    cleanupResources = null;

    runtimeRpcClientMock.mockImplementation(() => ({
      initialize: initializeMock,
      call: callMock,
      close: vi.fn(),
    }));
    openSshRuntimeTransportMock.mockResolvedValue({
      onData: vi.fn(),
      onError: vi.fn(),
      onClose: vi.fn(),
      write: vi.fn(),
      close: vi.fn(),
    });
    spawnMock.mockImplementation(() => createFakeSpawnProcess());
    initializeMock.mockResolvedValue({
      runtimeInfo: { version: APP_VERSION, multiProject: true },
      capabilities: {
        projects: true,
        machineProjects: {
          browseDirectories: true,
          getDetail: true,
          getWorkSummary: true,
          getDefaultParentDir: true,
          create: true,
          clone: true,
          listMyGitHubRepos: true,
        },
      },
    });
    callMock.mockImplementation(async (method: string) => {
      if (method === "projects.list") {
        return [{
          projectId: "project-1",
          rootPath: "/srv/ade",
          displayName: "ADE",
          addedAt: 1,
          lastOpenedAt: 2,
          gitOriginUrl: "git@github.com:example/ade.git",
        }];
      }
      throw new Error(`Unexpected RPC method: ${method}`);
    });
  });

  afterEach(() => {
    if (originalPackageChannel === undefined) delete process.env.ADE_PACKAGE_CHANNEL;
    else process.env.ADE_PACKAGE_CHANNEL = originalPackageChannel;
    cleanupResources?.();
  });

  it("bootstraps Windows x64 through encoded PowerShell and verified SFTP", async () => {
    const resources = createTempResources("win32-x64", {
      agentSkills: true,
      nativeDeps: true,
      ptyHostWorker: true,
    });
    cleanupResources = resources.cleanup;
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    const userProfile = "C:\\Users\\Ada Dev & Ops's [lab]";
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
      config: { host: uploadRoute.hostname, port: 22, username: "ada" },
    });
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      if (command === "uname -sm") return { code: 1, stdout: "", stderr: "'uname' is not recognized" };
      return ok(JSON.stringify({
        platform: "win32",
        arch: "X64",
        productName: "Windows 11 Pro",
        displayVersion: "24H2",
        buildNumber: 26100,
        userProfile,
        sshdStatus: "Running",
      }));
    });
    let identityReads = 0;
    execSshWithInputMock.mockImplementation(async (_client: Client, command: string, input: string) => {
      expect(command).toMatch(/^powershell.exe .* -EncodedCommand [A-Za-z0-9+/=]+$/);
      expect(command).not.toContain(userProfile);
      const script = Buffer.from(command.split(" ").at(-1) ?? "", "base64").toString("utf16le");
      const params = JSON.parse(input) as Record<string, unknown>;
      if (script.includes("selectedBinary = $selected")) {
        identityReads += 1;
        return ok(JSON.stringify(identityReads === 1 ? {
          selectedBinary: null,
          executableVersion: null,
          markerVersion: null,
          markerSha256: null,
          actualSha256: null,
        } : {
          selectedBinary: path.win32.join(userProfile, ".ade", "bin", "ade.exe"),
          executableVersion: `ade ${APP_VERSION}`,
          markerVersion: APP_VERSION,
          markerSha256: resources.binarySha256,
          actualSha256: resources.binarySha256,
        }));
      }
      if (script.includes("AvailableFreeSpace")) {
        return ok(JSON.stringify({ availableBytes: 2 * 1024 * 1024 * 1024 }));
      }
      if (script.includes("Uploaded file checksum mismatch") && params.destination === path.win32.join(userProfile, ".ade", "bin", "ade.exe")) {
        expect(params).toMatchObject({
          destination: path.win32.join(userProfile, ".ade", "bin", "ade.exe"),
          sha256: resources.binarySha256,
        });
      }
      return ok(JSON.stringify({ ok: true }));
    });

    const connected = await bootstrapRemoteRuntime({
      target: uploadTarget,
      registry,
      resourcesPath: resources.resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    });

    expect(connected.result).toMatchObject({ arch: "win32-x64", version: APP_VERSION });
    expect(identityReads).toBe(2);
    expect(fakeSsh.sftp).toHaveBeenCalledTimes(4);
    expect(fakeSsh.sftpWrapper.fastPut).toHaveBeenCalledWith(
      resources.binaryPath,
      expect.stringContaining("/C:/Users/Ada Dev & Ops's [lab]/.ade/bin/ade.exe.tmp-"),
      expect.objectContaining({ fileSize: fs.statSync(resources.binaryPath).size }),
      expect.any(Function),
    );
    expect(fakeSsh.sftpWrapper.fastPut).toHaveBeenCalledWith(
      expect.stringContaining("ade-win32-x64.native.tar.gz"),
      expect.stringContaining("/C:/Users/Ada Dev & Ops's [lab]/.ade/runtime/ade-win32-x64.native.tar.gz.tmp-"),
      expect.any(Object),
      expect.any(Function),
    );
    expect(fakeSsh.sftpWrapper.fastPut).toHaveBeenCalledWith(
      resources.ptyHostWorkerPath,
      expect.stringContaining("/C:/Users/Ada Dev & Ops's [lab]/.ade/runtime/ptyHostWorker.cjs.tmp-"),
      expect.any(Object),
      expect.any(Function),
    );
    expect(fakeSsh.sftpWrapper.fastPut.mock.calls.some((call) =>
      call[0] === resources.agentSkillPath
      && String(call[1]).includes("agent-skills.tmp-")
      && String(call[1]).includes("/ade-cli-control-plane/SKILL.md.tmp-"),
    )).toBe(true);
    const rpcCommand = openSshRuntimeTransportMock.mock.calls[0]?.[1] as string;
    expect(rpcCommand).not.toContain(userProfile);
    const rpcScript = Buffer.from(rpcCommand.split(" ").at(-1) ?? "", "base64").toString("utf16le");
    expect(rpcScript).toContain("Ada Dev & Ops''s [lab]");
    expect(rpcScript).toContain("'rpc', '--stdio'");
  });

  it("rejects a Windows runtime upload when remote checksum verification fails", async () => {
    const resources = createTempResources("win32-x64");
    cleanupResources = resources.cleanup;
    const fakeSsh = createFakeSsh();
    connectSshWithRouteMock.mockResolvedValue({ client: fakeSsh.ssh, route: uploadRoute, config: {} });
    execSshMock.mockImplementation(async (_client: Client, command: string) => command === "uname -sm"
      ? { code: 1, stdout: "", stderr: "not found" }
      : ok(JSON.stringify({
          platform: "win32",
          arch: "X64",
          productName: "Windows 10 Pro",
          displayVersion: "22H2",
          buildNumber: 19045,
          userProfile: "C:\\Users\\Ada",
          sshdStatus: "Running",
        })));
    execSshWithInputMock.mockImplementation(async (_client: Client, command: string) => {
      const script = Buffer.from(command.split(" ").at(-1) ?? "", "base64").toString("utf16le");
      if (script.includes("selectedBinary = $selected")) {
        return ok(JSON.stringify({ selectedBinary: null, executableVersion: null, markerVersion: null, markerSha256: null, actualSha256: null }));
      }
      if (script.includes("AvailableFreeSpace")) return ok(JSON.stringify({ availableBytes: 2 * 1024 * 1024 * 1024 }));
      if (script.includes("Uploaded file checksum mismatch")) {
        return { code: 1, stdout: "", stderr: "Uploaded file checksum mismatch." };
      }
      return ok(JSON.stringify({ ok: true }));
    });

    await expect(bootstrapRemoteRuntime({
      target: uploadTarget,
      registry: createRegistry(),
      resourcesPath: resources.resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    })).rejects.toThrow(/checksum mismatch/i);
    expect(fakeSsh.end).toHaveBeenCalled();
  });

  it("uploads a missing bundled runtime, verifies its version, and opens stdio RPC from ~/.ade/bin", async () => {
    const resources = createTempResources();
    cleanupResources = resources.cleanup;
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    const targetFromSshConfig: RemoteRuntimeTarget = {
      ...uploadTarget,
      sshUser: null,
      port: null,
    };
    const connectedRoute = {
      ...uploadRoute,
      port: null,
    };
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: connectedRoute,
      config: {
        host: "resolved-build-host.local",
        port: 2200,
        username: "admin",
      },
    });
    const commands: string[] = [];
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      commands.push(command);
      const remotePath = resolvedRemotePath(command);
      if (remotePath) return remotePath;
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command)) return remoteRuntimeIdentityOk({});
      if (command === "mkdir -p $HOME/.ade/bin && chmod 700 $HOME/.ade/bin") return ok("");
      if (command.match(/^rm -f \$HOME\/\.ade\/bin\/ade\.upload-.* && umask 077 && : > \$HOME\/\.ade\/bin\/ade\.upload-.* && chmod 600 \$HOME\/\.ade\/bin\/ade\.upload-/)) return ok("");
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade.upload-") &&
        !command.includes("shasum") &&
        !command.includes("mv -f")
      ) return ok(`${fs.statSync(resources.binaryPath).size}\n`);
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade.upload-") &&
        command.includes("shasum -a 256 $HOME/.ade/bin/ade.upload-") &&
        command.includes("mv -f $HOME/.ade/bin/ade.upload-") &&
        command.includes("printf '%s\\n' '2.0.0' > $HOME/.ade/bin/ade.version")
      ) return ok("");
      if (command.includes("$HOME/.ade/bin/ade --version")) return ok("ade 2.0.0\n");
      return defaultRemoteBootstrapCommand(command);
    });

    const connected = await bootstrapRemoteRuntime({
      target: targetFromSshConfig,
      registry,
      resourcesPath: resources.resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    });

    expect(connectSshWithRouteMock).toHaveBeenCalledWith(targetFromSshConfig);
    expect(fakeSsh.sftp).toHaveBeenCalledTimes(1);
    expect(fakeSsh.sftpWrapper.fastPut).toHaveBeenCalledWith(
      resources.binaryPath,
      expect.stringMatching(/^\/home\/ade\/\.ade\/bin\/ade\.upload-.*\.tmp$/),
      expect.objectContaining({ fileSize: fs.statSync(resources.binaryPath).size, mode: 0o600 }),
      expect.any(Function),
    );
    expect(fakeSsh.exec).not.toHaveBeenCalled();
    expect(spawnMock).not.toHaveBeenCalled();
    expect(commands.slice(0, 2)).toEqual([
      "uname -sm",
      expect.stringContaining("__ade_remote_preflight_executable_version__"),
    ]);
    expect(commands).toContain("mkdir -p $HOME/.ade/bin && chmod 700 $HOME/.ade/bin");
    expect(commands.some((command) =>
      command.includes("wc -c < $HOME/.ade/bin/ade.upload-") &&
      command.includes(`printf '%s\\n' '${resources.binarySha256}' > $HOME/.ade/bin/ade.sha256`) &&
      command.includes("mv -f $HOME/.ade/bin/ade.upload-"),
    )).toBe(true);
    expect(commands).toContain(
      'ADE_HOME="$HOME/.ade" PATH="$HOME/.ade/bin:$HOME/.local/bin:$HOME/.npm-global/bin${PATH:+:$PATH}" ADE_DEFAULT_ROLE="cto" $HOME/.ade/bin/ade --version',
    );
    expect(commands.some((command) => command.includes("runtime stop --text"))).toBe(false);
    expect(openSshRuntimeTransportMock).toHaveBeenCalledWith(
      fakeSsh.ssh,
      'ADE_HOME="$HOME/.ade" PATH="$HOME/.ade/bin:$HOME/.local/bin:$HOME/.npm-global/bin${PATH:+:$PATH}" ADE_DEFAULT_ROLE="cto" $HOME/.ade/bin/ade --socket $HOME/.ade/sock/ade.sock rpc --stdio',
    );
    expect(initializeMock.mock.calls[0]?.slice(0, 2)).toEqual(["ade-desktop-remote", APP_VERSION]);
    expect(callMock.mock.calls.map(([method]) => method)).toContain("projects.list");
    expect(registry.update).toHaveBeenCalledWith("target-1", {
      lastSeenArch: "linux-x64",
      runtimeBinaryVersion: APP_VERSION,
      lastConnectedAt: expect.any(Number),
      routes: [
        {
          hostname: "build-host.local",
          port: null,
          source: "manual",
          lastSucceededAt: expect.any(Number),
        },
      ],
    });
    expect(connected.result).toMatchObject({
      arch: "linux-x64",
      version: APP_VERSION,
      projects: [{ projectId: "project-1", rootPath: "/srv/ade" }],
    });
    expect(fakeSsh.end).not.toHaveBeenCalled();
  });

  it("fails before uploading when the remote install disk preflight is insufficient", async () => {
    const resources = createTempResources("linux-x64", { nativeDeps: true });
    cleanupResources = resources.cleanup;
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
    });
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command)) return remoteRuntimeIdentityOk({});
      if (isRemoteRuntimeSupportCommand(command)) return remoteRuntimeSupportOk();
      if (command === "mkdir -p $HOME/.ade && df -kP $HOME/.ade") {
        return ok([
          "Filesystem 1024-blocks Used Available Capacity Mounted on",
          "/dev/test 1000 999 1 100% /home/ade",
          "",
        ].join("\n"));
      }
      return defaultRemoteBootstrapCommand(command);
    });

    await expect(bootstrapRemoteRuntime({
      target: uploadTarget,
      registry,
      resourcesPath: resources.resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    })).rejects.toMatchObject({
      info: {
        kind: "disk_full",
        freeBytes: 1024,
        requiredBytes: expect.any(Number),
      },
    });

    expect(fakeSsh.sftp).not.toHaveBeenCalled();
    expect(fakeSsh.exec).not.toHaveBeenCalled();
    expect(openSshRuntimeTransportMock).not.toHaveBeenCalled();
    expect(fakeSsh.end).toHaveBeenCalledTimes(1);
  });

  it("continues uploading when the remote disk preflight command fails", async () => {
    const resources = createTempResources();
    cleanupResources = resources.cleanup;
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
    });
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      const remotePath = resolvedRemotePath(command);
      if (remotePath) return remotePath;
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command)) return remoteRuntimeIdentityOk({});
      if (isRemoteRuntimeSupportCommand(command)) return remoteRuntimeSupportOk();
      if (command === "mkdir -p $HOME/.ade && df -kP $HOME/.ade") {
        return { stdout: "", stderr: "df unavailable", code: 1 };
      }
      if (command === "mkdir -p $HOME/.ade/bin && chmod 700 $HOME/.ade/bin") return ok("");
      if (command.match(/^rm -f \$HOME\/\.ade\/bin\/ade\.upload-.* && umask 077 && : > \$HOME\/\.ade\/bin\/ade\.upload-.* && chmod 600 \$HOME\/\.ade\/bin\/ade\.upload-/)) return ok("");
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade.upload-") &&
        !command.includes("shasum") &&
        !command.includes("mv -f")
      ) return ok(`${fs.statSync(resources.binaryPath).size}\n`);
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade.upload-") &&
        command.includes("mv -f $HOME/.ade/bin/ade.upload-")
      ) return ok("");
      if (command.includes("$HOME/.ade/bin/ade --version")) return ok(`ade ${APP_VERSION}\n`);
      return defaultRemoteBootstrapCommand(command);
    });

    await expect(bootstrapRemoteRuntime({
      target: uploadTarget,
      registry,
      resourcesPath: resources.resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    })).resolves.toMatchObject({ result: { version: APP_VERSION } });

    expect(fakeSsh.sftpWrapper.fastPut).toHaveBeenCalledWith(
      resources.binaryPath,
      expect.any(String),
      expect.any(Object),
      expect.any(Function),
    );
  });

  it("maps extract ENOSPC to a bounded disk-full error and removes committed native artifacts", async () => {
    const resources = createTempResources("linux-x64", { nativeDeps: true });
    cleanupResources = resources.cleanup;
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    const nativePath = path.join(
      resources.resourcesPath,
      "runtime",
      "ade-linux-x64.native.tar.gz",
    );
    const extractDetail = `tar: No space left on device\n${"x".repeat(6_000)}TAIL`;
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
    });
    const commands: string[] = [];
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      commands.push(command);
      const remotePath = resolvedRemotePath(command);
      if (remotePath) return remotePath;
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command)) {
        return remoteRuntimeIdentityOk({
          markerVersion: APP_VERSION,
          sha256: resources.binarySha256,
          executableVersion: `ade ${APP_VERSION}`,
        });
      }
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade") &&
        command.includes("shasum -a 256 $HOME/.ade/bin/ade") &&
        command.includes("echo ok")
      ) return ok("ok\n");
      if (isRemoteRuntimeSupportCommand(command)) {
        return remoteRuntimeSupportOk({ nativeDepsReady: false });
      }
      if (command === "mkdir -p $HOME/.ade/runtime") return ok("");
      if (command.match(/^rm -f \$HOME\/\.ade\/runtime\/ade-linux-x64\.native\.tar\.gz\.upload-.* && umask 077/)) return ok("");
      if (
        command.includes("wc -c < $HOME/.ade/runtime/ade-linux-x64.native.tar.gz.upload-") &&
        !command.includes("shasum") &&
        !command.includes("mv -f")
      ) return ok(`${fs.statSync(nativePath).size}\n`);
      if (
        command.includes("mv -f $HOME/.ade/runtime/ade-linux-x64.native.tar.gz.upload-") &&
        command.includes("tar -xzf $HOME/.ade/runtime/ade-linux-x64.native.tar.gz")
      ) return { stdout: "", stderr: extractDetail, code: 1 };
      if (
        command.startsWith("rm -f $HOME/.ade/runtime/ade-linux-x64.native.tar.gz.upload-") &&
        command.includes("$HOME/.ade/runtime/ade-linux-x64.native.tar.gz; rm -rf $HOME/.ade/runtime/linux-x64")
      ) return ok("");
      return defaultRemoteBootstrapCommand(command);
    });

    let caught: unknown;
    try {
      await bootstrapRemoteRuntime({
        target: uploadTarget,
        registry,
        resourcesPath: resources.resourcesPath,
        appVersion: APP_VERSION,
        connect: USER_CONNECT,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toMatchObject({
      info: {
        kind: "disk_full",
        freeBytes: expect.any(Number),
        requiredBytes: expect.any(Number),
      },
    });
    const detail = (caught as { info: { detail: string } }).info.detail;
    expect(detail.length).toBeLessThanOrEqual(4_000);
    expect(detail).toContain("truncated");
    expect(detail).toContain("TAIL");
    expect(commands.some((command) =>
      command.startsWith("rm -f $HOME/.ade/runtime/ade-linux-x64.native.tar.gz.upload-") &&
      command.includes("$HOME/.ade/runtime/ade-linux-x64.native.tar.gz; rm -rf $HOME/.ade/runtime/linux-x64")
    )).toBe(true);
  });

  it("uploads the PTY host worker and points the remote runtime at it", async () => {
    const resources = createTempResources("linux-x64", { ptyHostWorker: true });
    cleanupResources = resources.cleanup;
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
      openSshConfig: {
        host: "resolved-build-host.local",
        port: 2222,
        username: "builder",
        identityFile: "/Users/ade/.ssh/id_ed25519",
        knownHostsPath: "/Users/ade/.ssh/known_hosts.ade",
        hostAliases: ["build-host.local", "resolved-build-host.local"],
      },
    });
    const commands: string[] = [];
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      commands.push(command);
      const remotePath = resolvedRemotePath(command);
      if (remotePath) return remotePath;
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command)) {
        return remoteRuntimeIdentityOk({
          markerVersion: APP_VERSION,
          sha256: resources.binarySha256,
          executableVersion: `ade ${APP_VERSION}`,
        });
      }
      if (isRemoteRuntimeSupportCommand(command)) return remoteRuntimeSupportOk({ ptyHostWorkerReady: false });
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade") &&
        command.includes("shasum -a 256 $HOME/.ade/bin/ade") &&
        command.includes("echo ok")
      ) return ok("ok\n");
      if (command.includes("test -f $HOME/.ade/runtime/ptyHostWorker.cjs")) return ok("");
      if (command === "mkdir -p $HOME/.ade/runtime") return ok("");
      if (command.match(/^rm -f \$HOME\/\.ade\/runtime\/ptyHostWorker\.cjs\.upload-.* && umask 077 && : > \$HOME\/\.ade\/runtime\/ptyHostWorker\.cjs\.upload-.* && chmod 600 \$HOME\/\.ade\/runtime\/ptyHostWorker\.cjs\.upload-/)) return ok("");
      if (
        command.includes("wc -c < $HOME/.ade/runtime/ptyHostWorker.cjs.upload-") &&
        !command.includes("shasum") &&
        !command.includes("mv -f")
      ) return ok(`${fs.statSync(resources.ptyHostWorkerPath!).size}\n`);
      if (
        command.includes("wc -c < $HOME/.ade/runtime/ptyHostWorker.cjs.upload-") &&
        command.includes("shasum -a 256 $HOME/.ade/runtime/ptyHostWorker.cjs.upload-") &&
        command.includes("mv -f $HOME/.ade/runtime/ptyHostWorker.cjs.upload-") &&
        command.includes(`printf '%s\\n' '${resources.ptyHostWorkerSha256}' > $HOME/.ade/runtime/ptyHostWorker.cjs.sha256`)
      ) return ok("");
      return defaultRemoteBootstrapCommand(command);
    });

    const connected = await bootstrapRemoteRuntime({
      target: uploadTarget,
      registry,
      resourcesPath: resources.resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    });

    expect(fakeSsh.sftpWrapper.fastPut).toHaveBeenCalledWith(
      resources.ptyHostWorkerPath,
      expect.stringMatching(/^\/home\/ade\/\.ade\/runtime\/ptyHostWorker\.cjs\.upload-.*\.tmp$/),
      expect.objectContaining({ fileSize: fs.statSync(resources.ptyHostWorkerPath!).size, mode: 0o600 }),
      expect.any(Function),
    );
    expect(commands.some((command) =>
      command.includes("wc -c < $HOME/.ade/runtime/ptyHostWorker.cjs.upload-") &&
      command.includes(`printf '%s\\n' '${resources.ptyHostWorkerSha256}' > $HOME/.ade/runtime/ptyHostWorker.cjs.sha256`) &&
      command.includes("mv -f $HOME/.ade/runtime/ptyHostWorker.cjs.upload-"),
    )).toBe(true);
    expect(openSshRuntimeTransportMock).toHaveBeenCalledWith(
      fakeSsh.ssh,
      'ADE_HOME="$HOME/.ade" PATH="$HOME/.ade/bin:$HOME/.local/bin:$HOME/.npm-global/bin${PATH:+:$PATH}" ADE_DEFAULT_ROLE="cto" ADE_PTY_HOST_WORKER_PATH="$HOME/.ade/runtime/ptyHostWorker.cjs" ADE_PTY_HOST_WORKER_NODE=\'/usr/local/bin/node\' $HOME/.ade/bin/ade --socket $HOME/.ade/sock/ade.sock rpc --stdio',
    );
    expect(connected.result).toMatchObject({
      arch: "linux-x64",
      version: APP_VERSION,
      projects: [{ projectId: "project-1", rootPath: "/srv/ade" }],
    });
  });

  describe("Mac Desktop driver on a macOS remote", () => {
    const DRIVER_TEMP = /\$HOME\/\.ade\/bin\/resources\/native\/ade-desktop-driver\.upload-/;

    async function connectToMac(args: {
      driverReady: boolean;
      failVerify?: boolean;
    }) {
      const resources = createTempResources("darwin-arm64", { macDesktopDriver: true });
      cleanupResources = resources.cleanup;
      const fakeSsh = createFakeSsh();
      const registry = createRegistry();
      connectSshWithRouteMock.mockResolvedValue({
        client: fakeSsh.ssh,
        route: uploadRoute,
        openSshConfig: {
          host: "resolved-build-host.local",
          port: 2222,
          username: "builder",
          identityFile: "/Users/ade/.ssh/id_ed25519",
          knownHostsPath: "/Users/ade/.ssh/known_hosts.ade",
          hostAliases: ["build-host.local", "resolved-build-host.local"],
        },
      });
      const commands: string[] = [];
      execSshMock.mockImplementation(async (_client: Client, command: string) => {
        commands.push(command);
        const remotePath = resolvedRemotePath(command);
        if (remotePath) return remotePath;
        if (command === "uname -sm") return ok("Darwin arm64\n");
        if (command.startsWith("codesign --verify $HOME/.ade/bin/ade")) return ok("ok\n");
        if (isRemoteRuntimeIdentityCommand(command)) {
          return remoteRuntimeIdentityOk({
            markerVersion: APP_VERSION,
            sha256: resources.binarySha256,
            executableVersion: `ade ${APP_VERSION}`,
          });
        }
        if (isRemoteRuntimeSupportCommand(command)) {
          return remoteRuntimeSupportOk({ macDesktopDriverReady: args.driverReady });
        }
        if (command === "mkdir -p $HOME/.ade/bin/resources/native") return ok("");
        if (command.startsWith("rm -f ") && DRIVER_TEMP.test(command)) return ok("");
        if (DRIVER_TEMP.test(command) && command.includes("wc -c <") && !command.includes("shasum")) {
          return ok(`${fs.statSync(resources.macDesktopDriverPath!).size}\n`);
        }
        if (DRIVER_TEMP.test(command) && command.includes("shasum -a 256") && command.includes("mv -f")) {
          return args.failVerify ? { stdout: "", stderr: "checksum mismatch", code: 1 } : ok("");
        }
        return defaultRemoteBootstrapCommand(command);
      });
      const connected = await bootstrapRemoteRuntime({
        target: uploadTarget,
        registry,
        resourcesPath: resources.resourcesPath,
        appVersion: APP_VERSION,
        connect: USER_CONNECT,
      });
      return { resources, fakeSsh, commands, connected };
    }

    it("installs the driver beside the remote brain when it is missing", async () => {
      const { resources, fakeSsh, commands } = await connectToMac({ driverReady: false });

      expect(fakeSsh.sftpWrapper.fastPut).toHaveBeenCalledWith(
        resources.macDesktopDriverPath,
        expect.stringMatching(/^\/home\/ade\/\.ade\/bin\/resources\/native\/ade-desktop-driver\.upload-.*\.tmp$/),
        expect.anything(),
        expect.any(Function),
      );
      expect(commands.some((command) =>
        command.includes("chmod 755 $HOME/.ade/bin/resources/native/ade-desktop-driver.upload-")
        && command.includes("mv -f $HOME/.ade/bin/resources/native/ade-desktop-driver.upload-")
        && command.includes(`printf '%s\\n' '${resources.macDesktopDriverSha256}' > $HOME/.ade/bin/resources/native/ade-desktop-driver.sha256`),
      )).toBe(true);
    });

    it("leaves a matching driver alone, so the remote Mac keeps its permission grants", async () => {
      const { resources, fakeSsh, commands } = await connectToMac({ driverReady: true });

      expect(fakeSsh.sftpWrapper.fastPut).not.toHaveBeenCalledWith(
        resources.macDesktopDriverPath,
        expect.anything(),
        expect.anything(),
        expect.anything(),
      );
      expect(commands.some((command) => command.includes(
        `test "$(cat $HOME/.ade/bin/resources/native/ade-desktop-driver.sha256 2>/dev/null)" = '${resources.macDesktopDriverSha256}'`,
      ))).toBe(true);
    });

    it("still connects when the driver cannot be installed, and says Mac Desktop is unavailable", async () => {
      const { connected } = await connectToMac({ driverReady: false, failVerify: true });

      expect((connected.result.compatibilityWarnings ?? []).join("\n")).toMatch(
        /Mac Desktop is not available on this machine: DAEX could not install its driver/,
      );
    });
  });

  it("uses the internal ADE PTY host worker command when remote node is unavailable", async () => {
    const resources = createTempResources("linux-x64");
    cleanupResources = resources.cleanup;
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
      openSshConfig: {
        host: "resolved-build-host.local",
        port: 2222,
        username: "builder",
        identityFile: "/Users/ade/.ssh/id_ed25519",
        knownHostsPath: "/Users/ade/.ssh/known_hosts.ade",
        hostAliases: ["build-host.local", "resolved-build-host.local"],
      },
    });
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      const remotePath = resolvedRemotePath(command);
      if (remotePath) return remotePath;
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command)) {
        return remoteRuntimeIdentityOk({
          markerVersion: APP_VERSION,
          sha256: resources.binarySha256,
          executableVersion: `ade ${APP_VERSION}`,
        });
      }
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade") &&
        command.includes("shasum -a 256 $HOME/.ade/bin/ade") &&
        command.includes("echo ok")
      ) return ok("ok\n");
      if (isRemoteRuntimeSupportCommand(command)) return remoteRuntimeSupportOk({ nodePath: null });
      return defaultRemoteBootstrapCommand(command);
    });

    const connected = await bootstrapRemoteRuntime({
      target: uploadTarget,
      registry,
      resourcesPath: resources.resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    });

    expect(fakeSsh.sftpWrapper.fastPut).not.toHaveBeenCalled();
    expect(openSshRuntimeTransportMock).toHaveBeenCalledWith(
      fakeSsh.ssh,
      'ADE_HOME="$HOME/.ade" PATH="$HOME/.ade/bin:$HOME/.local/bin:$HOME/.npm-global/bin${PATH:+:$PATH}" ADE_DEFAULT_ROLE="cto" ADE_PTY_HOST_WORKER_COMMAND="$HOME/.ade/bin/ade" $HOME/.ade/bin/ade --socket $HOME/.ade/sock/ade.sock rpc --stdio',
    );
    expect(connected.result).toMatchObject({
      arch: "linux-x64",
      version: APP_VERSION,
      projects: [{ projectId: "project-1", rootPath: "/srv/ade" }],
    });
  });

  it("reuses cached local runtime hashes across repeated bootstraps", async () => {
    const resources = createTempResources("linux-x64");
    cleanupResources = resources.cleanup;
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
      openSshConfig: {
        host: "resolved-build-host.local",
        port: 2222,
        username: "builder",
        identityFile: "/Users/ade/.ssh/id_ed25519",
        knownHostsPath: "/Users/ade/.ssh/known_hosts.ade",
        hostAliases: ["build-host.local", "resolved-build-host.local"],
      },
    });
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      const remotePath = resolvedRemotePath(command);
      if (remotePath) return remotePath;
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command)) {
        return remoteRuntimeIdentityOk({
          markerVersion: APP_VERSION,
          sha256: resources.binarySha256,
          executableVersion: `ade ${APP_VERSION}`,
        });
      }
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade") &&
        command.includes("shasum -a 256 $HOME/.ade/bin/ade") &&
        command.includes("echo ok")
      ) return ok("ok\n");
      if (isRemoteRuntimeSupportCommand(command)) return remoteRuntimeSupportOk({ nodePath: null });
      return defaultRemoteBootstrapCommand(command);
    });
    const readFileSyncSpy = vi.spyOn(fs, "readFileSync");
    let binaryReadCount = 0;
    try {
      await bootstrapRemoteRuntime({
        target: uploadTarget,
        registry,
        resourcesPath: resources.resourcesPath,
        appVersion: APP_VERSION,
        connect: USER_CONNECT,
      });
      await bootstrapRemoteRuntime({
        target: uploadTarget,
        registry,
        resourcesPath: resources.resourcesPath,
        appVersion: APP_VERSION,
        connect: USER_CONNECT,
      });
      binaryReadCount = readFileSyncSpy.mock.calls.filter(
        ([filePath]) => filePath === resources.binaryPath,
      ).length;
    } finally {
      readFileSyncSpy.mockRestore();
    }

    expect(binaryReadCount).toBe(1);
  });

  it("uploads a same-version runtime when the bundled binary hash changed", async () => {
    const resources = createTempResources();
    cleanupResources = resources.cleanup;
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
      openSshConfig: {
        host: "resolved-build-host.local",
        port: 2222,
        username: "builder",
        identityFile: "/Users/ade/.ssh/id_ed25519",
        knownHostsPath: "/Users/ade/.ssh/known_hosts.ade",
        hostAliases: ["build-host.local", "resolved-build-host.local"],
      },
    });
    const commands: string[] = [];
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      commands.push(command);
      const remotePath = resolvedRemotePath(command);
      if (remotePath) return remotePath;
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command)) {
        return remoteRuntimeIdentityOk({
          markerVersion: APP_VERSION,
          sha256: "previous-local-build-sha",
          executableVersion: `ade ${APP_VERSION}`,
        });
      }
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade") &&
        command.includes("shasum -a 256 $HOME/.ade/bin/ade") &&
        command.includes("echo ok")
      ) return ok("");
      if (command === "mkdir -p $HOME/.ade/bin && chmod 700 $HOME/.ade/bin") return ok("");
      if (command.match(/^rm -f \$HOME\/\.ade\/bin\/ade\.upload-.* && umask 077 && : > \$HOME\/\.ade\/bin\/ade\.upload-.* && chmod 600 \$HOME\/\.ade\/bin\/ade\.upload-/)) return ok("");
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade.upload-") &&
        !command.includes("shasum") &&
        !command.includes("mv -f")
      ) return ok(`${fs.statSync(resources.binaryPath).size}\n`);
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade.upload-") &&
        command.includes("shasum -a 256 $HOME/.ade/bin/ade.upload-") &&
        command.includes("mv -f $HOME/.ade/bin/ade.upload-") &&
        command.includes(`printf '%s\\n' '${APP_VERSION}' > $HOME/.ade/bin/ade.version`)
      ) return ok("");
      if (command.includes("$HOME/.ade/bin/ade --version")) return ok(`ade ${APP_VERSION}\n`);
      return defaultRemoteBootstrapCommand(command);
    });

    const connected = await bootstrapRemoteRuntime({
      target: uploadTarget,
      registry,
      resourcesPath: resources.resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    });

    expect(spawnMock).not.toHaveBeenCalled();
    expect(commands).toContain("mkdir -p $HOME/.ade/bin && chmod 700 $HOME/.ade/bin");
    expect(commands.some((command) =>
      command.includes("wc -c < $HOME/.ade/bin/ade.upload-") &&
      command.includes(`printf '%s\\n' '${resources.binarySha256}' > $HOME/.ade/bin/ade.sha256`) &&
      command.includes("mv -f $HOME/.ade/bin/ade.upload-"),
    )).toBe(true);
    expect(openSshRuntimeTransportMock).toHaveBeenCalledWith(
      fakeSsh.ssh,
      'ADE_HOME="$HOME/.ade" PATH="$HOME/.ade/bin:$HOME/.local/bin:$HOME/.npm-global/bin${PATH:+:$PATH}" ADE_DEFAULT_ROLE="cto" $HOME/.ade/bin/ade --socket $HOME/.ade/sock/ade.sock rpc --stdio',
    );
    expect(connected.result).toMatchObject({
      arch: "linux-x64",
      version: APP_VERSION,
      projects: [{ projectId: "project-1", rootPath: "/srv/ade" }],
    });
  });

  it("replaces a placeholder runtime even when its marker matches the desktop version", async () => {
    const resources = createTempResources();
    cleanupResources = resources.cleanup;
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
    });
    const commands: string[] = [];
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      commands.push(command);
      const remotePath = resolvedRemotePath(command);
      if (remotePath) return remotePath;
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command)) {
        return remoteRuntimeIdentityOk({
          markerVersion: APP_VERSION,
          sha256: "previous-local-build-sha",
          executableVersion: "ade 0.0.0",
        });
      }
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade") &&
        command.includes("shasum -a 256 $HOME/.ade/bin/ade") &&
        command.includes("echo ok")
      ) return ok("");
      if (command === "mkdir -p $HOME/.ade/bin && chmod 700 $HOME/.ade/bin") return ok("");
      if (command.match(/^rm -f \$HOME\/\.ade\/bin\/ade\.upload-.* && umask 077 && : > \$HOME\/\.ade\/bin\/ade\.upload-.* && chmod 600 \$HOME\/\.ade\/bin\/ade\.upload-/)) return ok("");
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade.upload-") &&
        !command.includes("shasum") &&
        !command.includes("mv -f")
      ) return ok(`${fs.statSync(resources.binaryPath).size}\n`);
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade.upload-") &&
        command.includes("shasum -a 256 $HOME/.ade/bin/ade.upload-") &&
        command.includes("mv -f $HOME/.ade/bin/ade.upload-") &&
        command.includes(`printf '%s\\n' '${APP_VERSION}' > $HOME/.ade/bin/ade.version`)
      ) return ok("");
      if (command.includes("$HOME/.ade/bin/ade --version")) return ok(`ade ${APP_VERSION}\n`);
      return defaultRemoteBootstrapCommand(command);
    });

    const connected = await bootstrapRemoteRuntime({
      target: uploadTarget,
      registry,
      resourcesPath: resources.resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    });

    expect(commands).toContain("mkdir -p $HOME/.ade/bin && chmod 700 $HOME/.ade/bin");
    expect(commands.some((command) =>
      command.includes("wc -c < $HOME/.ade/bin/ade.upload-") &&
      command.includes(`printf '%s\\n' '${resources.binarySha256}' > $HOME/.ade/bin/ade.sha256`) &&
      command.includes("mv -f $HOME/.ade/bin/ade.upload-"),
    )).toBe(true);
    expect(openSshRuntimeTransportMock).toHaveBeenCalledWith(
      fakeSsh.ssh,
      'ADE_HOME="$HOME/.ade" PATH="$HOME/.ade/bin:$HOME/.local/bin:$HOME/.npm-global/bin${PATH:+:$PATH}" ADE_DEFAULT_ROLE="cto" $HOME/.ade/bin/ade --socket $HOME/.ade/sock/ade.sock rpc --stdio',
    );
    expect(connected.result).toMatchObject({
      arch: "linux-x64",
      version: APP_VERSION,
      projects: [{ projectId: "project-1", rootPath: "/srv/ade" }],
    });
  });

  it("uploads bundled ADE agent skills into the selected remote runtime home", async () => {
    const resources = createTempResources("linux-x64", { agentSkills: true });
    cleanupResources = resources.cleanup;
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
    });
    const commands: string[] = [];
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      commands.push(command);
      const remotePath = resolvedRemotePath(command);
      if (remotePath) return remotePath;
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command)) return remoteRuntimeIdentityOk({});
      if (command === "mkdir -p $HOME/.ade/bin && chmod 700 $HOME/.ade/bin") return ok("");
      if (command.match(/^rm -f \$HOME\/\.ade\/bin\/ade\.upload-.* && umask 077 && : > \$HOME\/\.ade\/bin\/ade\.upload-.* && chmod 600 \$HOME\/\.ade\/bin\/ade\.upload-/)) return ok("");
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade.upload-") &&
        !command.includes("shasum") &&
        !command.includes("mv -f")
      ) return ok(`${fs.statSync(resources.binaryPath).size}\n`);
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade.upload-") &&
        command.includes("mv -f $HOME/.ade/bin/ade.upload-") &&
        command.includes("printf '%s\\n' '2.0.0' > $HOME/.ade/bin/ade.version")
      ) return ok("");
      if (command.includes("$HOME/.ade/bin/ade --version")) return ok("ade 2.0.0\n");
      if (command.includes("test -d $HOME/.ade/agent-skills") && command.includes("agent-skills.sha256")) return ok("");
      if (command.match(/^rm -rf \$HOME\/\.ade\/agent-skills\.upload-.* && mkdir -p \$HOME\/\.ade\/agent-skills\.upload-/)) return ok("");
      if (command.match(/^mkdir -p \$HOME\/\.ade\/agent-skills\.upload-.*\/ade-cli-control-plane$/)) return ok("");
      if (command.match(/^rm -f \$HOME\/\.ade\/agent-skills\.upload-.*\/ade-cli-control-plane\/SKILL\.md\.upload-.* && umask 077 && : > \$HOME\/\.ade\/agent-skills\.upload-.*\/ade-cli-control-plane\/SKILL\.md\.upload-.* && chmod 600 \$HOME\/\.ade\/agent-skills\.upload-.*\/ade-cli-control-plane\/SKILL\.md\.upload-/)) return ok("");
      if (
        command.includes("wc -c < $HOME/.ade/agent-skills.upload-") &&
        command.includes("/ade-cli-control-plane/SKILL.md.upload-") &&
        command.includes("shasum -a 256") &&
        command.includes("mv -f $HOME/.ade/agent-skills.upload-")
      ) return ok("");
      if (
        command.startsWith("rm -rf $HOME/.ade/agent-skills && mv -f $HOME/.ade/agent-skills.upload-") &&
        command.includes("> $HOME/.ade/agent-skills.sha256")
      ) return ok("");
      return defaultRemoteBootstrapCommand(command);
    });

    await bootstrapRemoteRuntime({
      target: uploadTarget,
      registry,
      resourcesPath: resources.resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    });

    expect(fakeSsh.sftp).toHaveBeenCalledTimes(2);
    expect(fakeSsh.sftpWrapper.fastPut).toHaveBeenCalledWith(
      resources.agentSkillPath,
      expect.stringMatching(/^\/home\/ade\/\.ade\/agent-skills\.upload-.*\/ade-cli-control-plane\/SKILL\.md\.upload-.*\.tmp$/),
      expect.objectContaining({ fileSize: fs.statSync(resources.agentSkillPath!).size, mode: 0o600 }),
      expect.any(Function),
    );
    expect(commands.some((command) =>
      command.includes("test -d $HOME/.ade/agent-skills") &&
      command.includes("agent-skills.sha256"),
    )).toBe(true);
    expect(commands.some((command) =>
      command.startsWith("rm -rf $HOME/.ade/agent-skills && mv -f $HOME/.ade/agent-skills.upload-") &&
      command.includes("> $HOME/.ade/agent-skills.sha256"),
    )).toBe(true);
    expect(openSshRuntimeTransportMock).toHaveBeenCalledWith(
      fakeSsh.ssh,
      'ADE_HOME="$HOME/.ade" PATH="$HOME/.ade/bin:$HOME/.local/bin:$HOME/.npm-global/bin${PATH:+:$PATH}" ADE_DEFAULT_ROLE="cto" $HOME/.ade/bin/ade --socket $HOME/.ade/sock/ade.sock rpc --stdio',
    );
  });

  it("fails closed when an uploaded runtime reports the wrong version", async () => {
    const resources = createTempResources();
    cleanupResources = resources.cleanup;
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
    });
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      const remotePath = resolvedRemotePath(command);
      if (remotePath) return remotePath;
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command)) return remoteRuntimeIdentityOk({});
      if (command === "mkdir -p $HOME/.ade/bin && chmod 700 $HOME/.ade/bin") return ok("");
      if (command.match(/^rm -f \$HOME\/\.ade\/bin\/ade\.upload-.* && umask 077 && : > \$HOME\/\.ade\/bin\/ade\.upload-.* && chmod 600 \$HOME\/\.ade\/bin\/ade\.upload-/)) return ok("");
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade.upload-") &&
        !command.includes("shasum") &&
        !command.includes("mv -f")
      ) return ok(`${fs.statSync(resources.binaryPath).size}\n`);
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade.upload-") &&
        command.includes("mv -f $HOME/.ade/bin/ade.upload-") &&
        command.includes("printf '%s\\n' '2.0.0' > $HOME/.ade/bin/ade.version")
      ) return ok("");
      if (command.includes("$HOME/.ade/bin/ade --version")) return ok("ade 1.9.0\n");
      return defaultRemoteBootstrapCommand(command);
    });

    await expect(bootstrapRemoteRuntime({
      target: uploadTarget,
      registry,
      resourcesPath: resources.resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    })).rejects.toThrow(/uploaded daex service version mismatch/i);

    expect(fakeSsh.sftp).toHaveBeenCalledTimes(1);
    expect(fakeSsh.sftpWrapper.fastPut).toHaveBeenCalledWith(
      resources.binaryPath,
      expect.stringMatching(/^\/home\/ade\/\.ade\/bin\/ade\.upload-.*\.tmp$/),
      expect.objectContaining({ fileSize: fs.statSync(resources.binaryPath).size, mode: 0o600 }),
      expect.any(Function),
    );
    expect(fakeSsh.exec).not.toHaveBeenCalled();
    expect(spawnMock).not.toHaveBeenCalled();
    expect(openSshRuntimeTransportMock).not.toHaveBeenCalled();
    expect(initializeMock).not.toHaveBeenCalled();
    expect(registry.update).not.toHaveBeenCalled();
    expect(fakeSsh.end).toHaveBeenCalledTimes(1);
  });

  it("falls back to OpenSSH only when the connected SSH upload fails before writing", async () => {
    const resources = createTempResources();
    cleanupResources = resources.cleanup;
    const fakeSsh = createFakeSsh({ sftpError: new Error("sftp denied"), execError: new Error("channel denied") });
    spawnMock.mockImplementation(() => createFakeSpawnProcess({ error: new Error("pipe broke") }));
    const registry = createRegistry();
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
      openSshConfig: {
        host: "resolved-build-host.local",
        port: 2222,
        username: "builder",
        identityFile: "/Users/ade/.ssh/id_ed25519",
        knownHostsPath: "/Users/ade/.ssh/known_hosts.ade",
        hostAliases: ["build-host.local", "resolved-build-host.local"],
      },
    });
    const commands: string[] = [];
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      commands.push(command);
      const remotePath = resolvedRemotePath(command);
      if (remotePath) return remotePath;
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command)) return remoteRuntimeIdentityOk({});
      if (command === "mkdir -p $HOME/.ade/bin && chmod 700 $HOME/.ade/bin") return ok("");
      if (command.match(/^rm -f \$HOME\/\.ade\/bin\/ade\.upload-.* && umask 077 && : > \$HOME\/\.ade\/bin\/ade\.upload-.* && chmod 600 \$HOME\/\.ade\/bin\/ade\.upload-/)) return ok("");
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade.upload-") &&
        !command.includes("shasum") &&
        !command.includes("mv -f")
      ) return ok("0\n");
      if (command.startsWith("rm -f $HOME/.ade/bin/ade.upload-")) return ok("");
      return defaultRemoteBootstrapCommand(command);
    });

    await expect(bootstrapRemoteRuntime({
      target: uploadTarget,
      registry,
      resourcesPath: resources.resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    })).rejects.toThrow(/sftp denied.*SSH stream fallback failed.*channel denied.*OpenSSH fallback failed.*pipe broke/i);

    expect(fakeSsh.sftp).toHaveBeenCalledTimes(1);
    expect(fakeSsh.exec).toHaveBeenCalledWith(
      expect.stringMatching(guardedUploadCommandPattern(String.raw`\$HOME/\.ade/bin/ade\.upload-.*\.tmp`)),
      expect.any(Function),
    );
    expect(spawnMock).toHaveBeenCalledWith(
      "ssh",
      expect.arrayContaining([
        "StrictHostKeyChecking=yes",
        `UserKnownHostsFile=/Users/ade/.ssh/known_hosts.ade`,
        "GlobalKnownHostsFile=/dev/null",
        "-i",
        "/Users/ade/.ssh/id_ed25519",
        "-p",
        "2222",
        "builder@resolved-build-host.local",
        expect.stringMatching(guardedUploadCommandPattern(String.raw`\$HOME/\.ade/bin/ade\.upload-.*\.tmp`)),
      ]),
      expect.objectContaining({ stdio: [expect.any(Number), "ignore", "pipe"] }),
    );
    expect(spawnMock.mock.calls[0]?.[1]).not.toContain(
      "StrictHostKeyChecking=accept-new",
    );
    expect(commands.some((command) => command.startsWith("rm -f $HOME/.ade/bin/ade.upload-"))).toBe(true);
    expect(openSshRuntimeTransportMock).not.toHaveBeenCalled();
    expect(initializeMock).not.toHaveBeenCalled();
    expect(registry.update).not.toHaveBeenCalled();
    expect(fakeSsh.end).toHaveBeenCalledTimes(1);
  });

  it("uses the matching isolated remote home for Alpha channel bootstrap", async () => {
    process.env.ADE_PACKAGE_CHANNEL = "alpha";
    const resources = createTempResources("darwin-arm64", { nativeDeps: true });
    cleanupResources = resources.cleanup;
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
    });
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      const remotePath = resolvedRemotePath(command);
      if (remotePath) return remotePath;
      if (command === "uname -sm") return ok("Darwin arm64\n");
      if (isRemoteRuntimeIdentityCommand(command, ".ade-alpha")) return remoteRuntimeIdentityOk({});
      if (command === "mkdir -p $HOME/.ade-alpha/bin && chmod 700 $HOME/.ade-alpha/bin") return ok("");
      if (command === "mkdir -p $HOME/.ade-alpha/runtime") return ok("");
      if (command.match(/^rm -f \$HOME\/\.ade-alpha\/bin\/ade\.upload-.* && umask 077 && : > \$HOME\/\.ade-alpha\/bin\/ade\.upload-.* && chmod 600 \$HOME\/\.ade-alpha\/bin\/ade\.upload-/)) return ok("");
      if (command.match(/^rm -f \$HOME\/\.ade-alpha\/runtime\/ade-darwin-arm64\.native\.tar\.gz\.upload-.* && umask 077 && : > \$HOME\/\.ade-alpha\/runtime\/ade-darwin-arm64\.native\.tar\.gz\.upload-.* && chmod 600 \$HOME\/\.ade-alpha\/runtime\/ade-darwin-arm64\.native\.tar\.gz\.upload-/)) return ok("");
      if (
        command.includes("wc -c < $HOME/.ade-alpha/bin/ade.upload-") &&
        !command.includes("shasum") &&
        !command.includes("mv -f")
      ) return ok(`${fs.statSync(resources.binaryPath).size}\n`);
      if (
        command.includes("wc -c < $HOME/.ade-alpha/runtime/ade-darwin-arm64.native.tar.gz.upload-") &&
        !command.includes("shasum") &&
        !command.includes("mv -f")
      ) return ok(`${fs.statSync(path.join(resources.resourcesPath, "runtime", "ade-darwin-arm64.native.tar.gz")).size}\n`);
      if (
        command.includes("wc -c < $HOME/.ade-alpha/bin/ade.upload-") &&
        command.includes("mv -f $HOME/.ade-alpha/bin/ade.upload-") &&
        command.includes("printf '%s\\n' '2.0.0' > $HOME/.ade-alpha/bin/ade.version")
      ) return ok("");
      if (isRemoteRuntimeSupportCommand(command)) return remoteRuntimeSupportOk({ nativeDepsReady: true });
      if (command.includes("test -d $HOME/.ade-alpha/runtime/darwin-arm64/node_modules")) return ok("ok\n");
      if (
        command.includes("wc -c < $HOME/.ade-alpha/runtime/ade-darwin-arm64.native.tar.gz.upload-") &&
        command.includes("mv -f $HOME/.ade-alpha/runtime/ade-darwin-arm64.native.tar.gz.upload-") &&
        command.includes("tar -xzf $HOME/.ade-alpha/runtime/ade-darwin-arm64.native.tar.gz")
      ) return ok("");
      if (command === "codesign --force --sign - $HOME/.ade-alpha/bin/ade") return ok("");
      if (command.includes("$HOME/.ade-alpha/bin/ade --version")) return ok("ade 2.0.0\n");
      return defaultRemoteBootstrapCommand(command);
    });

    await bootstrapRemoteRuntime({
      target: uploadTarget,
      registry,
      resourcesPath: resources.resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    });

    const nativeDepsPath = path.join(resources.resourcesPath, "runtime", "ade-darwin-arm64.native.tar.gz");
    expect(fakeSsh.sftp).toHaveBeenCalledTimes(2);
    expect(fakeSsh.sftpWrapper.fastPut).toHaveBeenCalledWith(
      resources.binaryPath,
      expect.stringMatching(/^\/home\/ade\/\.ade-alpha\/bin\/ade\.upload-.*\.tmp$/),
      expect.objectContaining({ fileSize: fs.statSync(resources.binaryPath).size, mode: 0o600 }),
      expect.any(Function),
    );
    expect(fakeSsh.sftpWrapper.fastPut).toHaveBeenCalledWith(
      nativeDepsPath,
      expect.stringMatching(/^\/home\/ade\/\.ade-alpha\/runtime\/ade-darwin-arm64\.native\.tar\.gz\.upload-.*\.tmp$/),
      expect.objectContaining({ fileSize: fs.statSync(nativeDepsPath).size, mode: 0o600 }),
      expect.any(Function),
    );
    expect(fakeSsh.exec).not.toHaveBeenCalled();
    expect(spawnMock).not.toHaveBeenCalled();
    expect(execSshMock).toHaveBeenCalledWith(fakeSsh.ssh, "codesign --force --sign - $HOME/.ade-alpha/bin/ade");
    expect(execSshMock).toHaveBeenCalledWith(
      fakeSsh.ssh,
      expect.stringContaining("tar -xzf $HOME/.ade-alpha/runtime/ade-darwin-arm64.native.tar.gz"),
      { timeoutMs: 10 * 60_000 },
    );
    expect(openSshRuntimeTransportMock).toHaveBeenCalledWith(
      fakeSsh.ssh,
      'ADE_HOME="$HOME/.ade-alpha" PATH="$HOME/.ade-alpha/bin:$HOME/.local/bin:$HOME/.npm-global/bin${PATH:+:$PATH}" ADE_DEFAULT_ROLE="cto" ADE_PACKAGE_CHANNEL="alpha" ADE_DISABLE_RUNTIME_SERVICE_INSTALL=1 NODE_PATH="$HOME/.ade-alpha/runtime/darwin-arm64/node_modules${NODE_PATH:+:$NODE_PATH}" $HOME/.ade-alpha/bin/ade --socket $HOME/.ade-alpha/sock/ade.sock rpc --stdio',
    );
  });

  it("falls back across channel homes when no bundled runtime is available in dev", async () => {
    const resourcesPath = fs.mkdtempSync(path.join(os.tmpdir(), "ade-remote-runtime-empty-"));
    cleanupResources = () => fs.rmSync(resourcesPath, { recursive: true, force: true });
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
    });
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command, ".ade")) return remoteRuntimeIdentityOk({});
      if (isRemoteRuntimeIdentityCommand(command, ".ade-alpha")) {
        return remoteRuntimeIdentityOk({
          markerVersion: "1.9.0-alpha.4",
          sha256: "old-sha",
          executableVersion: "ade 1.9.0-alpha.4",
        });
      }
      return defaultRemoteBootstrapCommand(command);
    });
    initializeMock.mockResolvedValueOnce({
      runtimeInfo: { version: "1.9.0-alpha.4", packageChannel: "alpha", multiProject: true },
      capabilities: {
        projects: true,
        machineProjects: {
          browseDirectories: true,
          getDetail: true,
          getWorkSummary: true,
          getDefaultParentDir: true,
          handoffStoragePreflight: true,
          create: true,
          clone: true,
          listMyGitHubRepos: true,
        },
      },
    });

    const connected = await bootstrapRemoteRuntime({
      target: uploadTarget,
      registry,
      resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    });

    expect(fakeSsh.exec).not.toHaveBeenCalled();
    expect(openSshRuntimeTransportMock).toHaveBeenCalledWith(
      fakeSsh.ssh,
      'ADE_HOME="$HOME/.ade-alpha" PATH="$HOME/.ade-alpha/bin:$HOME/.local/bin:$HOME/.npm-global/bin${PATH:+:$PATH}" ADE_DEFAULT_ROLE="cto" ADE_PACKAGE_CHANNEL="alpha" ADE_DISABLE_RUNTIME_SERVICE_INSTALL=1 ade --socket $HOME/.ade-alpha/sock/ade.sock rpc --stdio',
    );
    expect(connected.result.version).toBe("1.9.0-alpha.4");
    expect(connected.result.compatibilityWarnings).toEqual([
      expect.stringContaining("Using remote runtime home .ade-alpha"),
    ]);
  });

  it("tries another channel home when the preferred runtime cannot initialize compatible RPC", async () => {
    const resourcesPath = fs.mkdtempSync(path.join(os.tmpdir(), "ade-remote-runtime-empty-"));
    cleanupResources = () => fs.rmSync(resourcesPath, { recursive: true, force: true });
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
    });
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command, ".ade")) {
        return remoteRuntimeIdentityOk({
          markerVersion: "1.8.0",
          sha256: "old-stable-sha",
          executableVersion: "ade 1.8.0",
        });
      }
      if (command === "test -x $HOME/.ade-alpha/bin/ade && $HOME/.ade-alpha/bin/ade --version || true") return ok("ade 1.9.0-alpha.4\n");
      if (command === "test -d $HOME/.ade-alpha/runtime/linux-x64/node_modules && echo ok || true") return ok("ok\n");
      return defaultRemoteBootstrapCommand(command);
    });
    initializeMock
      .mockResolvedValueOnce({
        runtimeInfo: { version: "1.8.0" },
        capabilities: { actions: { listChanged: true } },
      })
      .mockResolvedValueOnce({
        runtimeInfo: { version: "1.9.0-alpha.4", packageChannel: "alpha", multiProject: true },
        capabilities: {
          projects: true,
          machineProjects: {
            browseDirectories: true,
            getDetail: true,
            getWorkSummary: true,
            getDefaultParentDir: true,
            handoffStoragePreflight: true,
            create: true,
            clone: true,
            listMyGitHubRepos: true,
          },
        },
      });

    const connected = await bootstrapRemoteRuntime({
      target: uploadTarget,
      registry,
      resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    });

    expect(openSshRuntimeTransportMock).toHaveBeenNthCalledWith(
      1,
      fakeSsh.ssh,
      'ADE_HOME="$HOME/.ade" PATH="$HOME/.ade/bin:$HOME/.local/bin:$HOME/.npm-global/bin${PATH:+:$PATH}" ADE_DEFAULT_ROLE="cto" ade --socket $HOME/.ade/sock/ade.sock rpc --stdio',
    );
    expect(openSshRuntimeTransportMock).toHaveBeenNthCalledWith(
      2,
      fakeSsh.ssh,
      'ADE_HOME="$HOME/.ade-alpha" PATH="$HOME/.ade-alpha/bin:$HOME/.local/bin:$HOME/.npm-global/bin${PATH:+:$PATH}" ADE_DEFAULT_ROLE="cto" ADE_PACKAGE_CHANNEL="alpha" ADE_DISABLE_RUNTIME_SERVICE_INSTALL=1 NODE_PATH="$HOME/.ade-alpha/runtime/linux-x64/node_modules${NODE_PATH:+:$NODE_PATH}" ade --socket $HOME/.ade-alpha/sock/ade.sock rpc --stdio',
    );
    expect(connected.result).toMatchObject({
      version: "1.9.0-alpha.4",
      compatibilityWarnings: [
        "This machine is using another installed DAEX version. Some features may behave differently.",
      ],
    });
  });

  it("falls back to Stable when the packaged Alpha helper closes", async () => {
    process.env.ADE_PACKAGE_CHANNEL = "alpha";
    const resources = createTempResources();
    cleanupResources = resources.cleanup;
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    connectSshWithRouteMock.mockResolvedValue({ client: fakeSsh.ssh, route: uploadRoute });
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command, ".ade-alpha")) {
        return remoteRuntimeIdentityOk({
          markerVersion: APP_VERSION,
          executableVersion: `ade ${APP_VERSION}`,
          sha256: resources.binarySha256,
        });
      }
      if (command.includes("wc -c < $HOME/.ade-alpha/bin/ade") && command.includes("echo ok")) return ok("ok\n");
      if (command === "test -x $HOME/.ade/bin/ade && $HOME/.ade/bin/ade --version || true") return ok("ade 1.2.27\n");
      if (command === "test -d $HOME/.ade/runtime/linux-x64/node_modules && echo ok || true") return ok("ok\n");
      return defaultRemoteBootstrapCommand(command);
    });
    initializeMock
      .mockRejectedValueOnce(new Error("Remote ADE service connection closed (exit code 1, stderr: alpha brain unavailable)."))
      .mockResolvedValueOnce({
        runtimeInfo: { version: "1.2.27", multiProject: true },
        capabilities: {
          projects: true,
          machineProjects: {
            browseDirectories: true,
            getDetail: true,
            getWorkSummary: true,
            getDefaultParentDir: true,
            create: true,
            clone: true,
            listMyGitHubRepos: true,
          },
        },
      });

    const connected = await bootstrapRemoteRuntime({
      target: uploadTarget,
      registry,
      resourcesPath: resources.resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    });

    expect(openSshRuntimeTransportMock).toHaveBeenCalledTimes(2);
    expect(openSshRuntimeTransportMock).toHaveBeenNthCalledWith(
      2,
      fakeSsh.ssh,
      expect.stringContaining("ade --socket $HOME/.ade/sock/ade.sock rpc --stdio"),
    );
    expect(connected.result.version).toBe("1.2.27");
    expect(connected.result.compatibilityWarnings).toEqual(expect.arrayContaining([
      "This machine is using another installed DAEX version. Some features may behave differently.",
    ]));
  });

  it("suppresses service installation when compatible RPC falls back to the shared runtime home", async () => {
    process.env.ADE_PACKAGE_CHANNEL = "alpha";
    const resourcesPath = fs.mkdtempSync(path.join(os.tmpdir(), "ade-remote-runtime-empty-"));
    cleanupResources = () => fs.rmSync(resourcesPath, { recursive: true, force: true });
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
    });
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command, ".ade-alpha")) {
        return remoteRuntimeIdentityOk({
          markerVersion: "1.8.0-beta.2",
          sha256: "old-beta-sha",
          executableVersion: "ade 1.8.0-beta.2",
        });
      }
      if (command === "test -x $HOME/.ade/bin/ade && $HOME/.ade/bin/ade --version || true") return ok("ade 1.9.0\n");
      if (command === "test -d $HOME/.ade/runtime/linux-x64/node_modules && echo ok || true") return ok("ok\n");
      return defaultRemoteBootstrapCommand(command);
    });
    initializeMock
      .mockResolvedValueOnce({
        runtimeInfo: { version: "1.8.0-beta.2" },
        capabilities: { actions: { listChanged: true } },
      })
      .mockResolvedValueOnce({
        runtimeInfo: { version: "1.9.0", packageChannel: null, multiProject: true },
        capabilities: {
          projects: true,
          machineProjects: {
            browseDirectories: true,
            getDetail: true,
            getWorkSummary: true,
            getDefaultParentDir: true,
            create: true,
            clone: true,
            listMyGitHubRepos: true,
          },
        },
      });

    await bootstrapRemoteRuntime({
      target: uploadTarget,
      registry,
      resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    });

    expect(openSshRuntimeTransportMock).toHaveBeenNthCalledWith(
      2,
      fakeSsh.ssh,
      'ADE_HOME="$HOME/.ade" PATH="$HOME/.ade/bin:$HOME/.local/bin:$HOME/.npm-global/bin${PATH:+:$PATH}" ADE_DEFAULT_ROLE="cto" ADE_DISABLE_RUNTIME_SERVICE_INSTALL=1 NODE_PATH="$HOME/.ade/runtime/linux-x64/node_modules${NODE_PATH:+:$NODE_PATH}" ade --socket $HOME/.ade/sock/ade.sock rpc --stdio',
    );
  });

  it("falls back from Alpha to Stable, upgrades SSH trust through stdin, and saves paired credentials", async () => {
    process.env.ADE_PACKAGE_CHANNEL = "alpha";
    const resourcesPath = fs.mkdtempSync(path.join(os.tmpdir(), "ade-remote-runtime-empty-"));
    cleanupResources = () => fs.rmSync(resourcesPath, { recursive: true, force: true });
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    const pairedStore = {
      save: vi.fn((credentials) => credentials),
    } as unknown as DesktopPairedMachineStore;
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
    });
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      if (command === "uname -sm") return ok("Darwin arm64\n");
      if (isRemoteRuntimeIdentityCommand(command, ".ade-alpha")) {
        return remoteRuntimeIdentityOk({ executableVersion: "ade 1.0.0-beta.1" });
      }
      if (command === "test -x $HOME/.ade/bin/ade && $HOME/.ade/bin/ade --version || true") {
        return ok("ade 1.2.27\n");
      }
      if (command === "test -d $HOME/.ade/runtime/darwin-arm64/node_modules && echo ok || true") return ok("ok\n");
      return defaultRemoteBootstrapCommand(command);
    });
    initializeMock
      .mockRejectedValueOnce(new Error("Remote ADE service connection closed (exit code 1, stderr: beta socket missing)."))
      .mockResolvedValueOnce({
        runtimeInfo: { version: "1.2.27", packageChannel: null, multiProject: true },
        capabilities: {
          projects: true,
          machineProjects: {
            browseDirectories: true,
            getDetail: true,
            getWorkSummary: true,
            getDefaultParentDir: true,
            handoffStoragePreflight: true,
            create: true,
            clone: true,
            listMyGitHubRepos: true,
          },
        },
      });
    execSshWithInputMock.mockImplementation(async (_client, command: string, input: string) => {
      const request = JSON.parse(input) as { device: { id: string; siteId: string } };
      expect(command).toContain("$HOME/.ade/bin/ade --socket $HOME/.ade/sock/ade.sock --json sync pair-device --json-stdin");
      expect(command).not.toContain(".ade-alpha");
      expect(command).not.toContain("secret");
      expect(request.device).toMatchObject({
        type: "desktop",
        dpopPublicKey: expect.any(String),
      });
      return ok(JSON.stringify({
        version: 1,
        machine: {
          deviceId: "mac-studio-device",
          siteId: "mac-studio-site",
          name: "Arul's Mac Studio",
          platform: "macOS",
          deviceType: "desktop",
        },
        pairing: {
          pairedDeviceId: request.device.id,
          secret: "paired-secret",
        },
        sync: {
          port: 8787,
          addressCandidates: [{ host: "100.75.20.63", kind: "tailscale" }],
        },
        runtime: { name: "Arul's Mac Studio", version: "1.2.27", channel: "stable" },
      }));
    });

    const connected = await bootstrapRemoteRuntime({
      target: uploadTarget,
      registry,
      resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
      pairedStore,
    });

    expect(execSshWithInputMock).toHaveBeenCalledTimes(1);
    expect((pairedStore.save as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith(expect.objectContaining({
      hostIdentity: expect.objectContaining({ deviceId: "mac-studio-device" }),
      secret: "paired-secret",
      dpopPrivateKey: expect.any(String),
      endpoints: expect.arrayContaining(["ws://100.75.20.63:8787/"]),
    }));
    expect(registry.update).toHaveBeenLastCalledWith(uploadTarget.id, expect.objectContaining({
      transport: "paired",
      pairedMachine: { hostIdentity: "mac-studio-device", machineKey: null },
    }));
    expect(connected.result.target).toMatchObject({
      transport: "paired",
      pairedMachine: { hostIdentity: "mac-studio-device" },
    });
    expect(connected.result.compatibilityWarnings).toEqual(expect.arrayContaining([
      "This machine is using another installed DAEX version. Some features may behave differently.",
    ]));
  });

  it("connects to a same-version runtime with missing optional project capabilities", async () => {
    const resources = createTempResources();
    cleanupResources = resources.cleanup;
    const fakeSsh = createFakeSsh();
    const registry = createRegistry();
    connectSshWithRouteMock.mockResolvedValue({
      client: fakeSsh.ssh,
      route: uploadRoute,
    });
    const commands: string[] = [];
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      commands.push(command);
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command)) {
        return remoteRuntimeIdentityOk({
          markerVersion: "2.0.0",
          sha256: resources.binarySha256,
          executableVersion: "ade 2.0.0",
        });
      }
      if (
        command.includes("wc -c < $HOME/.ade/bin/ade") &&
        command.includes("shasum -a 256 $HOME/.ade/bin/ade") &&
        command.includes("echo ok")
      ) return ok("ok\n");
      return defaultRemoteBootstrapCommand(command);
    });
    initializeMock.mockResolvedValueOnce({
      runtimeInfo: { version: APP_VERSION, multiProject: true },
      capabilities: { projects: true },
    });

    await expect(bootstrapRemoteRuntime({
      target: uploadTarget,
      registry,
      resourcesPath: resources.resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    })).resolves.toMatchObject({
      result: {
        arch: "linux-x64",
        version: APP_VERSION,
        capabilities: {
          projects: true,
          machineProjects: {
            browseDirectories: false,
          },
        },
        compatibilityWarnings: [
          expect.stringContaining("missing project capabilities"),
        ],
      },
    });

    expect(fakeSsh.exec).not.toHaveBeenCalled();
    expect(openSshRuntimeTransportMock).toHaveBeenCalledTimes(1);
    expect(commands.some((command) => command.includes("runtime stop --text"))).toBe(false);
  });

  it("returns structured phase details when every installed runtime is capability-incompatible", async () => {
    const resourcesPath = fs.mkdtempSync(path.join(os.tmpdir(), "ade-remote-runtime-empty-"));
    cleanupResources = () => fs.rmSync(resourcesPath, { recursive: true, force: true });
    const fakeSsh = createFakeSsh();
    connectSshWithRouteMock.mockResolvedValue({ client: fakeSsh.ssh, route: uploadRoute });
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      if (command === "uname -sm") return ok("Linux x86_64\n");
      if (isRemoteRuntimeIdentityCommand(command)) {
        return remoteRuntimeIdentityOk({ executableVersion: "ade 1.2.27" });
      }
      if (command.startsWith("test -x $HOME/.ade-alpha/") || command.startsWith("test -x $HOME/.ade-alpha/")) return ok("");
      return defaultRemoteBootstrapCommand(command);
    });
    initializeMock.mockResolvedValue({
      runtimeInfo: { version: "1.2.27", multiProject: false },
      capabilities: { projects: false },
    });

    await expect(bootstrapRemoteRuntime({
      target: uploadTarget,
      registry: createRegistry(),
      resourcesPath,
      appVersion: APP_VERSION,
      connect: USER_CONNECT,
    })).rejects.toMatchObject({
      info: {
        kind: "generic",
        message: "DAEX couldn't connect to this machine. Check that DAEX is open there, then press Try again.",
        detail: expect.stringMatching(/\.ade \[capability_negotiation\].*multi-project/is),
      },
    });
  });
});

/**
 * A remote brain the person stopped stays stopped: only a connect the person
 * asked for runs `ade brain start` on the machine, never a background
 * reconnect, never where the install rule forbids a service, and a target
 * given up mid-start stops dialing. A person's connect that joined a failed
 * background dial dials once more as theirs, only when that could start the
 * brain. Real pool and bootstrap; only SSH and the RPC transport are fakes.
 */
describe("starting a remote brain on connect", () => {
  const notRunning = () => new Error(
    "Remote ADE service connection closed (exit code 1, stderr: connect ENOENT /home/ade/.ade/sock/ade.sock).",
  );
  const originalChannel = process.env.ADE_PACKAGE_CHANNEL;

  afterEach(() => {
    if (originalChannel === undefined) delete process.env.ADE_PACKAGE_CHANNEL;
    else process.env.ADE_PACKAGE_CHANNEL = originalChannel;
  });

  it.each([
    { name: "a background connect never starts it", channel: null, connects: ["background"], removeOnStart: false,
      outcomes: ["failed"], brainStarts: 0, platformProbes: 1 },
    { name: "a person's connect starts it, then connects", channel: null, connects: ["user"], removeOnStart: false,
      outcomes: ["connected"], brainStarts: 1, platformProbes: 1 },
    { name: "an install that forbids a service never starts it, even for a person", channel: "alpha", connects: ["user"], removeOnStart: false,
      outcomes: ["failed"], brainStarts: 0, platformProbes: 1 },
    { name: "removing the machine during the start stops the retries", channel: null, connects: ["user"], removeOnStart: true,
      outcomes: ["failed"], brainStarts: 1, platformProbes: 1 },
    { name: "a person who joined a failed background dial dials once more and starts it", channel: null, connects: ["background", "user"], removeOnStart: false,
      outcomes: ["failed", "connected"], brainStarts: 1, platformProbes: 2 },
    { name: "a person who joined a failed background dial does not dial again where it cannot start", channel: "alpha", connects: ["background", "user"], removeOnStart: false,
      outcomes: ["failed", "failed"], brainStarts: 0, platformProbes: 1 },
  ] as const)("$name", async ({ channel, connects, removeOnStart, outcomes, brainStarts, platformProbes }) => {
    if (channel) process.env.ADE_PACKAGE_CHANNEL = channel;
    else delete process.env.ADE_PACKAGE_CHANNEL;
    const home = channel === "alpha" ? ".ade-alpha" : ".ade";
    for (const mock of [connectSshWithRouteMock, execSshMock, execSshWithInputMock, openSshRuntimeTransportMock, initializeMock, callMock, runtimeRpcClientMock]) {
      mock.mockReset();
    }
    electronAppPath.value = fs.mkdtempSync(path.join(os.tmpdir(), "ade-remote-brain-start-"));
    runtimeRpcClientMock.mockImplementation(() => ({
      initialize: initializeMock,
      call: callMock,
      close: vi.fn(),
      onDisconnect: vi.fn(() => () => {}),
      onNotification: vi.fn(() => () => {}),
      onQuietWhileWaiting: vi.fn(() => () => {}),
      isClosed: () => false,
      lastInboundAt: () => null,
    }));
    openSshRuntimeTransportMock.mockResolvedValue({ onData: vi.fn(), onError: vi.fn(), onClose: vi.fn(), write: vi.fn(), close: vi.fn() });
    connectSshWithRouteMock.mockImplementation(async () => ({ client: createFakeSsh().ssh, route: uploadRoute }));
    execSshWithInputMock.mockRejectedValue(new Error("pairing upgrade is not part of this test"));
    callMock.mockResolvedValue([]);
    let removed = false;
    const ran = { brainStarts: 0, platformProbes: 0 };
    execSshMock.mockImplementation(async (_client: Client, command: string) => {
      if (command === "uname -sm") {
        ran.platformProbes += 1;
        return ok("Linux x86_64\n");
      }
      if (isRemoteRuntimeIdentityCommand(command, home)) {
        return remoteRuntimeIdentityOk({ executableVersion: `ade ${APP_VERSION}`, markerVersion: APP_VERSION });
      }
      if (command.startsWith("test -x")) return ok("");
      if (command.includes(" brain start")) {
        ran.brainStarts += 1;
        removed = removeOnStart;
        return ok("ADE service installed.");
      }
      if (command === `mkdir -p $HOME/${home} && df -kP $HOME/${home}`) {
        return ok("Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/test 10485760 1 10485759 1% /home/ade\n");
      }
      return defaultRemoteBootstrapCommand(command);
    });
    // No brain answers until one is started (and none ever does once the machine is removed).
    initializeMock.mockImplementation(async () => {
      if (ran.brainStarts === 0 || removed) throw notRunning();
      return { runtimeInfo: { version: APP_VERSION, multiProject: true }, capabilities: { projects: true } };
    });
    const registry = {
      ...createRegistry(),
      get: vi.fn(() => (removed ? null : uploadTarget)),
    } as unknown as RemoteTargetRegistry;
    const pool = new RemoteConnectionPool(registry, APP_VERSION, {} as DesktopPairedMachineStore);

    const settled = await Promise.all(connects.map((initiatedBy) =>
      pool.connect(uploadTarget, { initiatedBy, bypassFailureBackoff: initiatedBy === "user" }).then(
        () => ({ outcome: "connected" as const, error: null }),
        (error: unknown) => ({ outcome: "failed" as const, error }),
      )));

    expect(settled.map(({ outcome }) => outcome)).toEqual(outcomes);
    expect(ran).toEqual({ brainStarts, platformProbes });
    for (const { error } of settled) {
      if (!error) continue;
      expect(error).toMatchObject({ info: { kind: "generic" }, adeExpected: "environment" });
    }
  });
});

describe("coerceProjects icon coercion", () => {
  const baseRecord = {
    projectId: "p1",
    rootPath: "/home/user/proj",
    displayName: "proj",
    addedAt: 1,
    lastOpenedAt: 2,
    gitOriginUrl: null,
  };

  it("coerces a well-formed icon from the wire into a ProjectIcon", () => {
    const [record] = coerceProjects([
      {
        ...baseRecord,
        icon: {
          dataUrl: "data:image/png;base64,AAA",
          sourcePath: "/home/user/proj/logo.png",
          mimeType: "image/png",
        },
      },
    ]);
    expect(record.icon).toEqual({
      dataUrl: "data:image/png;base64,AAA",
      sourcePath: "/home/user/proj/logo.png",
      mimeType: "image/png",
    });
  });

  it("defaults the icon to null when the host omits it (older brain)", () => {
    const [record] = coerceProjects([baseRecord]);
    expect(record.icon).toBeNull();
  });

  it("rejects malformed icon payloads, coercing each to null", () => {
    const [fromString, fromArray, fromWrongTypes] = coerceProjects([
      { ...baseRecord, projectId: "a", icon: "not-an-object" },
      { ...baseRecord, projectId: "b", icon: ["nope"] },
      { ...baseRecord, projectId: "c", icon: { dataUrl: 123, sourcePath: false } },
    ]);
    expect(fromString.icon).toBeNull();
    expect(fromArray.icon).toBeNull();
    expect(fromWrongTypes.icon).toBeNull();
  });
});
