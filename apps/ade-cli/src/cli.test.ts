import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import { createServer } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import stringWidth from "string-width";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PAIRING_REAUTHENTICATION_REQUIRED_MESSAGE } from "./services/account/accountMachinePublisherService";
import {
  accountReconnectNeedsFreshSignIn,
  applySyncWebPairingFlags,
  automaticProjectRegistrationParams,
  buildCliPlan,
  checkLinearReadiness,
  detectAccountLoginMode,
  describeLastFailureForStartupLog,
  findProjectRoots,
  formatChatResumeNow,
  formatChatContinueOnAccount,
  formatChatLaunch,
  formatChatLaunches,
  formatChatResumeRelativeDelta,
  formatChatStatus,
  formatDiagnosticError,
  formatOutput,
  formatUsageSnapshot,
  graphWaitState,
  inferFormatter,
  includeHostProjectInCatalog,
  iosSimulatorErrorHint,
  iosSimulatorSubcommandFromArgv,
  IOS_SIM_ALIAS_DEPRECATION,
  resetIosSimAliasDeprecationForTests,
  isEphemeralRuntimeSocketPath,
  isFailedServiceManagerResult,
  machineRuntimeMismatchReason,
  monitorBrainSocketOwnership,
  unlinkOwnedRuntimeSocket,
  CliUsageError,
  parseCliArgs,
  parseSnoozeDurationMs,
  readRuntimeIdleExitMs,
  resolveSnoozeUntilIso,
  renderLaneGraph,
  resolveWindowsDesktopExecutable,
  resolveRoots,
  runCli,
  startHeadlessRpcSocketServer,
  startHeadlessRpcTcpServer,
  shouldAutoRegisterProjectForPlan,
  formatBrainStatus,
  formatGithubAppUserAuth,
  readProjectHostReadiness,
  shouldBlockManualMachineRuntimeSpawn,
  shouldProbeBrainStartupState,
  shouldEnforceMachineRuntimeBuildCompatibility,
  shouldAttemptDesktopSocketConnection,
  summarizeExecution,
  unwrapToolResult,
  findFlagName,
} from "./cli";
import {
  DEVELOPMENT_ADE_CLERK_ISSUER,
  DEVELOPMENT_ADE_CLERK_OAUTH_CLIENT_ID,
} from "../../desktop/src/shared/accountDirectory";
import { isAdeRuntimeNamedPipePath } from "../../desktop/src/shared/adeRuntimeIpc";
import { RUNTIME_COMPAT_LEVEL } from "../../desktop/src/shared/adeRuntimeProtocol";
import { PI_LOGIN_IPC_TIMEOUT_MS } from "../../desktop/src/main/services/localRuntime/localRuntimeTimeoutPolicy";
import { resolveMachineAdeLayout } from "./services/projects/machineLayout";
import { parseChatLaunchArgs } from "../../desktop/src/main/services/chat/chatLaunchArgs";
import { generateRpcAuthToken } from "./rpcAuth";
import { JsonRpcClient } from "./lib/jsonRpcClient";
import { EncryptedFileCredentialStore } from "./services/credentials/credentialStore";
import { readBrainHeartbeat } from "./services/runtime/brainHeartbeat";
import { localIpcListenOptions } from "./services/runtime/localIpcListenOptions";
import { extractMachineTargeting } from "./cliMachineTargeting";
import { SDK_WORKER_COMMANDS } from "../../desktop/src/main/services/chat/sdkWorkerProcess";

type ResolveRootsOptions = Parameters<typeof resolveRoots>[0];

process.env.ADE_ENABLE_AUTOMATIONS = "1";
process.env.ADE_ENABLE_MACOS_VM = "1";

const crdtHostIt = process.platform === "darwin" ? it : it.skip;

/**
 * Waits for a DETACHED test brain to leave, and kills it if it will not.
 *
 * A brain owns its ADE_HOME for as long as it runs: it writes the credential
 * store, that store's lock file, and the relay configuration under
 * `secrets/`, plus its heartbeat under `runtime/`. `ade runtime stop` returns
 * when the shutdown request is answered, not when the process is gone, and it
 * reports rather than throws when it never reached a brain at all. A teardown
 * that removes ADE_HOME on that signal alone races those writes: one file
 * created between `rmSync`'s readdir and its rmdir fails the whole teardown
 * with ENOTEMPTY.
 */
async function waitForDetachedProcessExit(
  pid: number | null,
  timeoutMs = 10_000,
): Promise<void> {
  if (pid === null || !Number.isInteger(pid) || pid <= 0) return;
  // Same rule as the brain's "self" heartbeat verdict: never signal your own
  // process. A stale heartbeat naming this pid would SIGKILL the test runner.
  if (pid === process.pid) return;
  const isRunning = (): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error: unknown) {
      // EPERM means the process exists and belongs to somebody else, which is
      // still "running" for this purpose. Only ESRCH means it is gone.
      return (error as NodeJS.ErrnoException | null)?.code !== "ESRCH";
    }
  };
  const waitUntilGone = async (deadline: number): Promise<boolean> => {
    while (Date.now() < deadline) {
      if (!isRunning()) return true;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return !isRunning();
  };
  if (await waitUntilGone(Date.now() + timeoutMs)) return;
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone, or not ours to signal.
  }
  // SIGKILL is not synchronous either: the process still has to be reaped.
  await waitUntilGone(Date.now() + 2_000);
}

/**
 * `withEnv` restores the environment as soon as `run` RETURNS, so an async
 * callback would have its env pulled out from under it before the awaited work
 * ever starts. Anything that reads process.env asynchronously needs this one.
 */
async function withEnvAsync<T>(
  updates: Record<string, string | undefined>,
  run: () => Promise<T>,
): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const key of Object.keys(updates)) {
    previous.set(key, process.env[key]);
    const value = updates[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function withEnv<T>(updates: Record<string, string | undefined>, run: () => T): T {
  const previous = new Map<string, string | undefined>();
  for (const key of Object.keys(updates)) {
    previous.set(key, process.env[key]);
    const value = updates[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  try {
    return run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

function baseResolveOpts(): Omit<
  ResolveRootsOptions,
  "projectRoot" | "workspaceRoot"
> {
  return {
    role: "external",
    headless: true,
    requireSocket: false,
    socketPath: null,
    pretty: false,
    text: false,
    json: false,
    timeoutMs: 15_000,
  };
}

function expectExecutePlan(
  plan: ReturnType<typeof buildCliPlan>,
): Extract<ReturnType<typeof buildCliPlan>, { kind: "execute" }> {
  expect(plan.kind).toBe("execute");
  if (plan.kind !== "execute") {
    throw new Error(`Expected execute plan, got ${plan.kind}`);
  }
  return plan;
}

function expectStaticPlan(
  plan: ReturnType<typeof buildCliPlan>,
): Extract<ReturnType<typeof buildCliPlan>, { kind: "static" }> {
  expect(plan.kind).toBe("static");
  if (plan.kind !== "static") {
    throw new Error(`Expected static plan, got ${plan.kind}`);
  }
  return plan;
}

/**
 * Run the enclosing block with no ambient `ADE_CHAT_SESSION_ID`.
 *
 * Plan builders read the spawn-lineage flags before anything else, so a suite
 * that runs inside an ADE-tracked agent shell would otherwise get the lineage
 * default (or its usage error) instead of the behaviour under test. Captures
 * the value inside `beforeEach` so nested blocks that set their own id still
 * see it restored.
 */
function useNoAmbientChatSession(): void {
  let ambientChatSessionId: string | undefined;
  beforeEach(() => {
    ambientChatSessionId = process.env.ADE_CHAT_SESSION_ID;
    delete process.env.ADE_CHAT_SESSION_ID;
  });
  afterEach(() => {
    if (ambientChatSessionId === undefined) delete process.env.ADE_CHAT_SESSION_ID;
    else process.env.ADE_CHAT_SESSION_ID = ambientChatSessionId;
  });
}

function writeSyncHostSingletonLock(args: {
  lockPath: string;
  pid: number;
  port: number;
  packageChannel: string | null;
  adeHome: string;
}): void {
  const now = "2026-06-11T00:00:00.000Z";
  fs.mkdirSync(path.dirname(args.lockPath), { recursive: true });
  fs.writeFileSync(args.lockPath, `${JSON.stringify({
    version: 1,
    owner: {
      id: "other-channel-brain",
      pid: args.pid,
      port: args.port,
      appName: args.packageChannel === "beta" ? "ADE Beta" : "ADE",
      packageChannel: args.packageChannel,
      adeHome: args.adeHome,
      serviceName: args.packageChannel === "beta" ? "com.ade.runtime.beta" : "com.ade.runtime",
      socketPath: path.join(args.adeHome, "sock", "ade.sock"),
      projectRoot: "/Users/admin/Projects/ADE",
      commandLine: null,
      quitCommand: `ADE_HOME='${args.adeHome}' ade brain stop --text`,
      createdAt: now,
      updatedAt: now,
    },
  }, null, 2)}\n`, "utf8");
}

function withTsxNodeOptions(value: string | undefined): string {
  const existing = value?.trim();
  return existing ? `${existing} --import tsx` : "--import tsx";
}

/**
 * A sync-host singleton lock owned by a SAME-channel brain (same ADE_HOME),
 * which the startup loop retries against forever rather than failing the brain
 * outright the way a cross-channel owner does.
 */
function writeSameChannelSyncHostLock(args: {
  lockPath: string;
  pid: number;
  port: number;
  adeHome: string;
}): void {
  const now = new Date().toISOString();
  fs.mkdirSync(path.dirname(args.lockPath), { recursive: true });
  fs.writeFileSync(args.lockPath, `${JSON.stringify({
    version: 1,
    owner: {
      id: "sync-host-squatter",
      pid: args.pid,
      port: args.port,
      appName: "ADE",
      packageChannel: null,
      adeHome: args.adeHome,
      serviceName: "com.ade.runtime",
      socketPath: path.join(args.adeHome, "sock", "ade.sock"),
      projectRoot: null,
      commandLine: null,
      quitCommand: `ADE_HOME='${args.adeHome}' ade brain stop --text`,
      createdAt: now,
      updatedAt: now,
    },
  }, null, 2)}\n`, "utf8");
}

function readSyncHostLockOwnerPid(lockPath: string): number | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, "utf8")) as {
      owner?: { pid?: unknown };
    };
    return typeof parsed.owner?.pid === "number" ? parsed.owner.pid : null;
  } catch {
    return null;
  }
}

function killChildQuietly(child: ChildProcess | null, signal: NodeJS.Signals): void {
  if (!child || child.exitCode != null || child.signalCode != null) return;
  try {
    child.kill(signal);
  } catch {
    // Already gone.
  }
}

describe("ADE CLI", () => {
  useNoAmbientChatSession();

  it("includes the system host in the mobile catalog without exposing other system projects", () => {
    const projects = [
      { projectId: "project_recent", catalogVisibility: "recent" as const },
      { projectId: "project_system_host", catalogVisibility: "system" as const },
      { projectId: "project_system_other", catalogVisibility: "system" as const },
    ];
    const recentProjects = projects.filter(
      (project) => project.catalogVisibility === "recent",
    );
    const hostProject = projects.find(
      (project) => project.projectId === "project_system_host",
    )!;

    expect(
      includeHostProjectInCatalog(recentProjects, hostProject).map(
        (project) => project.projectId,
      ),
    ).toEqual(["project_recent", "project_system_host"]);
    expect(
      includeHostProjectInCatalog(
        [...recentProjects, hostProject],
        hostProject,
      ).map((project) => project.projectId),
    ).toEqual(["project_recent", "project_system_host"]);
  });

  it("builds projectless account commands and reports the signed-out local-first message", () => {
    const statusPlan = expectExecutePlan(buildCliPlan(["auth", "status"]));
    expect(statusPlan).toMatchObject({
      label: "auth status",
      formatter: "account-auth",
      machineOnly: true,
      machineAutoStart: true,
      connectRole: "cto",
      steps: [{
        method: "account.call",
        params: { action: "status", args: {} },
      }, {
        // A signed-in computer the account removed must not read as healthy.
        key: "thisComputer",
        method: "sync.getStatus",
        optional: true,
      }],
    });
    expect(shouldAutoRegisterProjectForPlan(statusPlan)).toBe(false);

    const logoutPlan = expectExecutePlan(buildCliPlan(["logout"]));
    expect(logoutPlan.steps[0]).toMatchObject({
      method: "account.call",
      params: { action: "signOut", args: {} },
    });
    expect(shouldAutoRegisterProjectForPlan(logoutPlan)).toBe(false);

    // `ade notify` is machine-wide: it never registers the current folder as a
    // project (the home folder cannot be one), and it refuses what it cannot
    // send before connecting at all.
    const notifyPlan = expectExecutePlan(buildCliPlan([
      "notify", "--title", "Deploy finished", "--open", "https://ade-app.dev/open?type=pr&number=12&repo=arul28/ADE",
    ]));
    expect(notifyPlan.steps[0]).toMatchObject({
      method: "notify.send",
      params: { args: { title: "Deploy finished", open: "https://ade-app.dev/open?type=pr&number=12&repo=arul28/ADE" } },
    });
    expect(shouldAutoRegisterProjectForPlan(notifyPlan)).toBe(false);
    expect(() => buildCliPlan(["notify", "--body", "no title"])).toThrow(/needs a title/);
    expect(() => buildCliPlan(["notify", "--title", "x", "--open", "ade://pr/"])).toThrow(/can't open/);

    expect(buildCliPlan(["login", "--max-wait", "42"])).toEqual({
      kind: "account-login",
      maxWaitSec: 42,
      explicitHeadless: false,
    });
    expect(buildCliPlan(["login", "--headless"])).toEqual({
      kind: "account-login",
      maxWaitSec: null,
      explicitHeadless: true,
    });
    const tokenPlan = expectExecutePlan(buildCliPlan(["account", "token", "create"]));
    expect(tokenPlan).toMatchObject({
      label: "account token create",
      formatter: "account-token",
      machineOnly: true,
      machineAutoStart: true,
      connectRole: "cto",
      steps: [{
        method: "account.call",
        params: { action: "createToken", args: {} },
        injectProjectRootIntoArgs: true,
      }],
    });
    const machines = expectExecutePlan(buildCliPlan(["machines", "list"]));
    expect(machines).toMatchObject({
      label: "account machines list",
      formatter: "account-machines",
      machineOnly: true,
      machineAutoStart: true,
      connectRole: "cto",
    });
    // The account's list, then an optional ADE Cloud read that marks which
    // machines are ADE Cloud computers (a signed-out or cloudless account
    // still lists its machines).
    expect(machines.steps[0]).toMatchObject({
      method: "account.call",
      params: { action: "listMachines", args: {} },
    });
    expect(machines.steps.slice(1).every((step) => step.method === "cloud.call" && step.optional === true)).toBe(true);
    expect(shouldAutoRegisterProjectForPlan(machines)).toBe(false);
    const rename = expectExecutePlan(buildCliPlan([
      "machines",
      "rename",
      "mk_studio",
      "Build Mac",
    ]));
    expect(rename).toMatchObject({
      label: "account machine rename",
      formatter: "account-machine-rename",
      machineOnly: true,
      machineAutoStart: true,
      connectRole: "cto",
      steps: [{
        method: "account.call",
        params: {
          action: "renameMachine",
          args: { machine: "mk_studio", customName: "Build Mac" },
        },
      }],
    });
    expect(shouldAutoRegisterProjectForPlan(rename)).toBe(false);
    expect(expectExecutePlan(buildCliPlan([
      "machines",
      "rename",
      "mk_studio",
      "--clear",
    ])).steps[0]).toMatchObject({
      params: {
        action: "renameMachine",
        args: { machine: "mk_studio", customName: null },
      },
    });
    expect(() => buildCliPlan(["machines", "rename", "mk_studio"])).toThrow(
      /requires a non-empty name or --clear/,
    );
    // Removal is the destructive half of the machine lifecycle: it revokes the
    // machine and purges its Activity, and only a fresh interactive sign-in on
    // that machine undoes it. Confirmation is required, like reclaim.
    const remove = expectExecutePlan(buildCliPlan([
      "machines",
      "remove",
      "mk_studio",
      "--confirm",
      "REMOVE",
    ]));
    expect(remove).toMatchObject({
      label: "account machine remove",
      formatter: "account-machine-remove",
      machineOnly: true,
      machineAutoStart: true,
      connectRole: "cto",
      steps: [{
        method: "account.call",
        // The action refuses without the token, so the command forwards it.
        params: { action: "deleteMachine", args: { machine: "mk_studio", confirmation: "REMOVE" } },
      }],
    });
    expect(shouldAutoRegisterProjectForPlan(remove)).toBe(false);
    expect(() => buildCliPlan(["machines", "remove", "mk_studio"])).toThrow(
      /requires --confirm REMOVE/,
    );
    expect(() => buildCliPlan(["machines", "rm", "--confirm", "REMOVE"])).toThrow(
      /requires a stable machine key/,
    );
    // The way back from an account-side removal. It re-pairs THIS machine, so a
    // machine selector would be a lie — reject it rather than silently ignore.
    const reconnect = expectExecutePlan(buildCliPlan(["machines", "reconnect"]));
    expect(reconnect).toMatchObject({
      label: "account machine reconnect",
      machineOnly: true,
      machineAutoStart: true,
      connectRole: "cto",
      steps: [{
        method: "account.call",
        params: { action: "repairMachinePairing", args: {} },
      }],
    });
    expect(shouldAutoRegisterProjectForPlan(reconnect)).toBe(false);
    // The directory refuses a re-pair without proof of a fresh interactive
    // sign-in, and only its own device flow can produce that proof — so the
    // command carries the recovery rather than dead-ending on advice the user
    // just tried to follow by running it.
    expect(typeof reconnect.retryAfterRecovery).toBe("function");
    expect(() => buildCliPlan(["machines", "reconnect", "mk_studio"])).toThrow(
      /does not accept a machine selector/,
    );
    // --text says what happened in the desktop's words, including the partial
    // success where the machine is back but Activity is still gated.
    const reconnectText = (value: unknown) =>
      formatOutput(value, { text: true } as any, inferFormatter(reconnect));
    expect(reconnectText({
      repaired: true, wasRevoked: true, published: true, pushRestored: true, state: "published", reason: null,
    })).toBe("This computer is back on your account. Activity and alerts are delivering again.\n");
    expect(reconnectText({
      repaired: true, wasRevoked: true, published: true, pushRestored: false, state: "published", reason: null,
    })).toContain("isn't delivering Activity yet");
    expect(reconnectText({
      repaired: false, wasRevoked: true, published: false, pushRestored: false, state: "http_error",
      reason: "The account directory is unreachable", reasonCode: null,
    })).toBe(
      "Couldn't reconnect this computer: The account directory is unreachable. It's still disconnected from your account.\n",
    );
    expect(() => buildCliPlan([
      "machines",
      "rename",
      "mk_studio",
      "Build Mac",
      "--clear",
    ])).toThrow(/either a name or --clear/);
    expect(buildCliPlan([
      "machines",
      "connect",
      "mk_studio",
    ])).toEqual({
      kind: "account-machine-connect",
      machine: "mk_studio",
    });
    expect(buildCliPlan([
      "machine",
      "connect",
      "--machine",
      "device_studio",
    ])).toEqual({
      kind: "account-machine-connect",
      machine: "device_studio",
    });
    expect(() => buildCliPlan(["machines", "connect", "--project", "ADE"]))
      .toThrow(/requires a stable machine key/i);
    expect(formatOutput(
      { state: "signed_out", machines: [], message: null },
      { ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true },
      "account-machines",
    )).toContain("run `daex login`");
    expect(formatOutput(
      {
        state: "ok",
        message: null,
        machines: [{
          machineKey: "lan-only",
          deviceId: "device-lan",
          name: "LAN only",
          platform: "macOS",
          deviceType: "desktop",
          reachableEndpoints: [{ kind: "lan", host: "192.168.1.8", port: 8787 }],
          lastSeenAt: 1,
          online: true,
        }],
      },
      { ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true },
      "account-machines",
    )).toContain("unreachable");
    // A machine that announced its own suspend must read "Asleep" here, not
    // "online" — the whole point of publishing the announcement is that the
    // heartbeat window alone cannot tell a shut lid from a live machine. The
    // battery slot is absent for a machine that reported none, so a desktop
    // never renders as one at 0%.
    const sleeping = formatOutput(
      {
        state: "ok",
        message: null,
        machines: [{
          machineKey: "laptop",
          deviceId: "device-laptop",
          name: "MacBook Pro",
          platform: "macOS",
          deviceType: "desktop",
          reachableEndpoints: [],
          lastSeenAt: Date.now(),
          online: true,
          sleepState: "asleep",
          sleepStateAt: Date.now(),
          power: { batteryPercent: 82, charging: false, onExternalPower: false },
        }],
      },
      { ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true },
      "account-machines",
    );
    expect(sleeping).toContain("Asleep · 82% battery");
    expect(sleeping).toContain("wakes when you connect to it");
    const rawActionPlan = expectExecutePlan(buildCliPlan(["actions", "run", "account.status"]));
    expect(rawActionPlan.steps[0]).toMatchObject({
      method: "account.call",
      params: { action: "status", args: {} },
    });
    expect(rawActionPlan.connectRole).toBeUndefined();

    const connection = {
      mode: "runtime-socket" as const,
      projectRoot: "/unused",
      workspaceRoot: "/unused",
      socketPath: "/tmp/ade.sock",
      request: async () => null,
      close: () => {},
    };
    const summarized = summarizeExecution({
      plan: statusPlan,
      connection,
      values: {
        result: {
          domain: "account",
          action: "status",
          result: {
            signedIn: false,
            userId: null,
            email: null,
            name: null,
            expiresAt: null,
          },
          statusHints: {},
        },
      },
    });
    expect(formatOutput(summarized, {
      ...baseResolveOpts(),
      projectRoot: null,
      workspaceRoot: null,
      text: true,
    }, inferFormatter(statusPlan))).toBe(
      "Not signed in — run `daex login`.\n",
    );

    // Signed in, but the directory refuses this computer: the answer names the
    // removal date and the command, as the desktop banner does.
    const removed = summarizeExecution({
      plan: statusPlan,
      connection,
      values: {
        result: { signedIn: true, email: "person@example.com", source: "device" },
        thisComputer: {
          routeHealth: {
            accountDirectory: {
              state: "http_error",
              lastHttpStatus: 403,
              lastHttpReason: "machine_revoked",
              revokedAt: "2026-08-14T10:00:00.000Z",
              recoveryGaveUpAt: Date.parse("2026-08-15T10:00:00.000Z"),
            },
          },
        },
      },
    });
    expect(removed).toMatchObject({
      signedIn: true,
      thisComputerRefusal: {
        code: "machine_revoked",
        revokedAt: "2026-08-14T10:00:00.000Z",
        recoveryGaveUpAt: Date.parse("2026-08-15T10:00:00.000Z"),
      },
    });
    expect(formatOutput(removed, { text: true } as any, "account-auth")).toBe(
      "Signed in as person@example.com (device)\n"
        + "This computer was removed from your DAEX account on 2026-08-14. "
        + "DAEX stopped trying to reconnect it on its own. Run `daex machines reconnect` to rejoin.\n",
    );
    // A failed sync read (the step is optional) leaves the answer as it was.
    const unknown = summarizeExecution({
      plan: statusPlan,
      connection,
      values: { result: { signedIn: true, email: "person@example.com", source: "device" } },
    });
    expect(unknown).toMatchObject({ thisComputerRefusal: null });
    expect(formatOutput(unknown, { text: true } as any, "account-auth")).toBe(
      "Signed in as person@example.com (device)\n",
    );
  });

  it("auto-detects env-token, headless, SSH, browser-open failure, and browser-capable login modes", () => {
    expect(detectAccountLoginMode({
      env: { ADE_ACCOUNT_TOKEN: "secret" } as NodeJS.ProcessEnv,
      platform: "linux",
    })).toBe("env-token");
    expect(detectAccountLoginMode({
      explicitHeadless: true,
      env: { ADE_ACCOUNT_TOKEN: "inherited", DISPLAY: ":0" } as NodeJS.ProcessEnv,
      platform: "linux",
    })).toBe("device");
    expect(detectAccountLoginMode({
      explicitHeadless: true,
      env: { DISPLAY: ":0" } as NodeJS.ProcessEnv,
      platform: "linux",
    })).toBe("device");
    expect(detectAccountLoginMode({
      env: { SSH_CONNECTION: "host details", DISPLAY: ":0" } as NodeJS.ProcessEnv,
      platform: "linux",
    })).toBe("device");
    expect(detectAccountLoginMode({ env: {} as NodeJS.ProcessEnv, platform: "linux" }))
      .toBe("device");
    expect(detectAccountLoginMode({
      browserOpenFailed: true,
      env: { DISPLAY: ":0" } as NodeJS.ProcessEnv,
      platform: "linux",
    })).toBe("device");
    expect(detectAccountLoginMode({
      env: { DISPLAY: ":0" } as NodeJS.ProcessEnv,
      platform: "linux",
    })).toBe("loopback");
    expect(detectAccountLoginMode({ env: {} as NodeJS.ProcessEnv, platform: "darwin" }))
      .toBe("loopback");
  });

  it("routes a reconnect refusal to a sign-in, and leaves every other failure alone", () => {
    // Both refusals reach the CLI as `state: "http_error"`; only the sentence
    // separates "prove a fresh sign-in" from "the directory said no".
    expect(accountReconnectNeedsFreshSignIn({
      repaired: false,
      wasRevoked: true,
      state: "http_error",
      reason: PAIRING_REAUTHENTICATION_REQUIRED_MESSAGE,
    })).toBe(true);
    // Fails closed: no browser sign-in for a failure a sign-in would not fix.
    expect(accountReconnectNeedsFreshSignIn({
      repaired: false,
      state: "http_error",
      reason: "The account directory did not accept this machine.",
    })).toBe(false);
    expect(accountReconnectNeedsFreshSignIn({
      repaired: true,
      reason: PAIRING_REAUTHENTICATION_REQUIRED_MESSAGE,
    })).toBe(false);
    expect(accountReconnectNeedsFreshSignIn(null)).toBe(false);
  });

  // On a Mac with a browser, `detectAccountLoginMode` picks the loopback PKCE
  // flow — which goes straight to the issuer, so the account directory never
  // sees it and can never mint a pairing grant. Forcing `explicitHeadless` is
  // how the reconnect recovery asks `ade login` for the device flow instead.
  it("reaches the directory-observed device flow even where a browser is available", () => {
    expect(detectAccountLoginMode({
      explicitHeadless: true,
      env: { DISPLAY: ":0" } as NodeJS.ProcessEnv,
      platform: "darwin",
    })).toBe("device");
    expect(detectAccountLoginMode({
      env: { DISPLAY: ":0" } as NodeJS.ProcessEnv,
      platform: "darwin",
    })).toBe("loopback");
  });

  it("treats rejected packaged development env credentials as absent when selecting login mode", () => {
    const developmentAccessToken = [
      Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url"),
      Buffer.from(JSON.stringify({
        iss: DEVELOPMENT_ADE_CLERK_ISSUER,
        sub: "development-user",
        exp: Math.floor(Date.now() / 1000) + 3_600,
      })).toString("base64url"),
      "signature",
    ].join(".");
    const developmentRefreshToken = `ade_account_v1.${Buffer.from(JSON.stringify({
      version: 1,
      refreshToken: "development-refresh-token",
      issuer: DEVELOPMENT_ADE_CLERK_ISSUER,
      clientId: DEVELOPMENT_ADE_CLERK_OAUTH_CLIENT_ID,
    }), "utf8").toString("base64url")}`;

    for (const credential of [developmentAccessToken, developmentRefreshToken]) {
      const env = {
        ADE_RUNTIME_PACKAGED: "1",
        ADE_ACCOUNT_TOKEN: credential,
        DISPLAY: ":0",
      } as NodeJS.ProcessEnv;
      expect(detectAccountLoginMode({ env, platform: "linux" })).toBe("loopback");
      expect(detectAccountLoginMode({
        env: { ...env, SSH_CONNECTION: "host details" },
        platform: "linux",
      })).toBe("device");
      expect(detectAccountLoginMode({
        env: { ...env, ADE_ALLOW_DEVELOPMENT_CLERK: "1" },
        platform: "linux",
      })).toBe("env-token");
    }
  });

  it("formats account auth sources and durable-token provisioning guidance", () => {
    expect(formatOutput({
      signedIn: true,
      email: "person@example.com",
      source: "device",
    }, { text: true } as any, "account-auth")).toBe("Signed in as person@example.com (device)\n");
    const tokenOutput = formatOutput({
      token: "refresh-token-once",
      source: "refresh_token",
    }, { text: true } as any, "account-token");
    expect(tokenOutput.match(/refresh-token-once/g)).toHaveLength(1);
    expect(tokenOutput).toContain("DAEX_ACCOUNT_TOKEN");
    expect(tokenOutput).toContain("secret manager");

    const rejectedMachineDirectory = formatOutput({
      state: "auth_expired",
      machines: [],
      message: "The machine directory rejected your ADE account session. Sign in again. Reason: invalid issuer",
    }, { text: true } as any, "account-machines");
    expect(rejectedMachineDirectory).toContain("Reason: invalid issuer");
    expect(rejectedMachineDirectory).toContain("Local and explicit remote paths still work.");
    expect(rejectedMachineDirectory).not.toContain("DAEX account session expired —");
  });

  it("parses global options without stealing command flags", () => {
    const parsed = parseCliArgs([
      "--project-root",
      "/tmp/project",
      "--role",
      "cto",
      "actions",
      "run",
      "git.stageFile",
      "--arg",
      "laneId=lane-1",
    ]);

    expect(parsed.options.projectRoot).toBe(path.resolve("/tmp/project"));
    expect(parsed.options.role).toBe("cto");
    expect(parsed.options.roleExplicit).toBe(true);
    expect(parsed.command).toEqual([
      "actions",
      "run",
      "git.stageFile",
      "--arg",
      "laneId=lane-1",
    ]);
  });

  // `ade secrets list --project-root <dir>` and `ade chat send <id>
  // --project-root <dir>` used to drop the flag silently and answer from the
  // session's project. Other commands read the flag as their own.
  it.each([
    { argv: ["secrets", "list", "--project-root", "/tmp/crumb"], root: "/tmp/crumb", command: ["secrets", "list"] },
    { argv: ["secret", "get", "API_KEY", "--project-root=/tmp/crumb"], root: "/tmp/crumb", command: ["secret", "get", "API_KEY"] },
    {
      argv: ["secrets", "set", "WEIRD", "--value", "--project-root"],
      root: null,
      command: ["secrets", "set", "WEIRD", "--value", "--project-root"],
    },
    {
      argv: ["chat", "send", "chat-1", "--project-root", "/tmp/other", "--text", "go"],
      root: "/tmp/other",
      command: ["chat", "send", "chat-1", "--text", "go"],
    },
    { argv: ["chats", "list", "--project-root=/tmp/other"], root: "/tmp/other", command: ["chats", "list"] },
    {
      argv: ["lanes", "create", "--project-root", "/tmp/other", "--name", "x", "--base", "origin/main"],
      root: "/tmp/other",
      command: ["lanes", "create", "--name", "x", "--base", "origin/main"],
    },
    {
      argv: ["lanes", "create", "--description", "--project-root"],
      root: null,
      command: ["lanes", "create", "--description", "--project-root"],
    },
    {
      argv: ["chat", "create", "--lane", "l1", "--prompt", "--project-root"],
      root: null,
      command: ["chat", "create", "--lane", "l1", "--prompt", "--project-root"],
    },
    {
      argv: ["app-control", "launch", "--project-root", "/tmp/app"],
      root: null,
      command: ["app-control", "launch", "--project-root", "/tmp/app"],
    },
  ])("routes a trailing --project-root for $argv.0 $argv.1", ({ argv, root, command }) => {
    const parsed = parseCliArgs(argv);
    expect(parsed.options.projectRoot).toBe(root === null ? null : path.resolve(root));
    expect(parsed.command).toEqual(command);
  });

  // A target flag quoted into one word with its value was ignored, so the
  // command ran on this machine, lane or device: for device-delete, the lane's own.
  it.each([
    { argv: ["apple", "device-delete", "--device iPhone 17 Pro"], refused: true },
    { argv: ["lanes", "list", "--text", "--machine studio --lane l1"], refused: true },
    { argv: ["--machine Arul's Mac Studio", "lanes", "list"], refused: true },
    { argv: ["apple", "device-delete", "--lane=l1", "--device X"], refused: true },
    { argv: ["chat", "create", "--lane", "l1", "--prompt", "--machine studio --lane l2"], refused: false },
    { argv: ["lanes", "list", "--machine=Arul's Mac Studio"], refused: false },
  ])("refuses fused target flags in $argv", ({ argv, refused }) => {
    const parse = () => parseCliArgs(argv);
    if (refused) {
      expect(parse).toThrow(CliUsageError);
      expect(parse).toThrow(/one argument/);
    } else {
      expect(parse().command).toEqual(argv);
    }
  });

  it("defaults ordinary CLI calls to the agent runtime role", () => {
    const previousRole = process.env.ADE_DEFAULT_ROLE;
    delete process.env.ADE_DEFAULT_ROLE;
    try {
      const parsed = parseCliArgs(["lanes", "list"]);
      expect(parsed.options.role).toBe("agent");
      expect(parsed.options.roleExplicit).toBeUndefined();

      process.env.ADE_DEFAULT_ROLE = "cto";
      const inherited = parseCliArgs(["serve"]);
      expect(inherited.options.role).toBe("cto");
      expect(inherited.options.roleExplicit).toBeUndefined();

      const explicit = parseCliArgs(["--role", "agent", "serve"]);
      expect(explicit.options.role).toBe("agent");
      expect(explicit.options.roleExplicit).toBe(true);
    } finally {
      if (previousRole === undefined) delete process.env.ADE_DEFAULT_ROLE;
      else process.env.ADE_DEFAULT_ROLE = previousRole;
    }
  });

  it("parses socket mode with an optional socket path override", () => {
    const spaced = parseCliArgs([
      "--socket",
      "/tmp/ade-runtime.sock",
      "--project-root",
      "/tmp/project",
      "linear",
      "graphql",
      "--query",
      "query { viewer { id } }",
    ]);
    expect(spaced.options.requireSocket).toBe(true);
    expect(spaced.options.headless).toBe(false);
    expect(spaced.options.socketPath).toBe("/tmp/ade-runtime.sock");
    expect(spaced.command.slice(0, 2)).toEqual(["linear", "graphql"]);

    const joined = parseCliArgs([
      "--socket=tcp://127.0.0.1:8787",
      "linear",
      "issue",
      "ADE-69",
    ]);
    expect(joined.options.requireSocket).toBe(true);
    expect(joined.options.socketPath).toBe("tcp://127.0.0.1:8787");
    expect(joined.command).toEqual(["linear", "issue", "ADE-69"]);

    const flagOnly = parseCliArgs(["--socket", "linear", "issue", "ADE-69"]);
    expect(flagOnly.options.requireSocket).toBe(true);
    expect(flagOnly.options.socketPath).toBeNull();
    expect(flagOnly.command).toEqual(["linear", "issue", "ADE-69"]);

    // Windows absolute paths do not start with "/", so they used to be dropped
    // and left behind as a stray positional.
    const windowsPath = parseCliArgs([
      "--socket",
      "C:\\Users\\me\\.ade\\runtime",
      "lanes",
      "list",
    ]);
    expect(windowsPath.options.requireSocket).toBe(true);
    expect(windowsPath.options.socketPath).toBe("C:\\Users\\me\\.ade\\runtime");
    expect(windowsPath.command).toEqual(["lanes", "list"]);
  });

  it("names the import roots this platform actually has in proof help", () => {
    // `resolveTempImportRoots` adds `/tmp` only off Windows and `$TMPDIR` is
    // not the Windows spelling, so unconditional POSIX guidance sends a Windows
    // agent to a directory that is not a root — it retries and fails again.
    const plan = buildCliPlan(["proof", "--help"]);
    expect(plan.kind).toBe("help");
    if (plan.kind !== "help") return;
    expect(plan.text).toContain("$TMPDIR");
    expect(plan.text).toContain("%TEMP%");
    expect(plan.text).toContain("not a root on\n  Windows");
  });

  it("hides internal Automations commands when disabled", () => {
    withEnv(
      {
        ADE_DISABLE_AUTOMATIONS: "1",
        ADE_ENABLE_AUTOMATIONS: undefined,
      },
      () => {
        const plan = buildCliPlan(["--help"]);
        expect(plan.kind).toBe("help");
        if (plan.kind !== "help") return;
        expect(plan.text).not.toContain("daex automations");
      },
    );
  });

  it("reports internal feature availability instead of planning production-only commands", () => {
    withEnv(
      {
        ADE_DISABLE_AUTOMATIONS: "1",
        ADE_ENABLE_AUTOMATIONS: undefined,
      },
      () => {
        expect(() => buildCliPlan(["automations", "list"])).toThrow(/disabled on this build/);

        const automationHelp = buildCliPlan(["help", "automations"]);
        expect(automationHelp.kind).toBe("help");
        if (automationHelp.kind === "help") {
          expect(automationHelp.text).toContain("ADE_ENABLE_AUTOMATIONS=1");
        }
      },
    );
  });

  it("keeps global version on the version surface", () => {
    const version = buildCliPlan(["--version"]);
    expect(version.kind).toBe("help");
    if (version.kind !== "help") return;
    expect(version.text).toMatch(/^ade \S+\n$/);
    expect(buildCliPlan(["-v"])).toEqual(version);
  });

  it("builds brain, runtime, and stdio RPC commands", () => {
    expect(buildCliPlan(["brain", "status"])).toEqual({
      kind: "brain",
      rest: ["status"],
    });
    expect(buildCliPlan(["brain", "restart"])).toEqual({
      kind: "brain",
      rest: ["restart"],
    });
    expect(buildCliPlan(["brain", "--socket", "/tmp/ade.sock", "status"])).toEqual({
      kind: "brain",
      rest: ["--socket", "/tmp/ade.sock", "status"],
    });
    expect(buildCliPlan(["brain", "pin", "generate"])).toEqual({
      kind: "execute",
      label: "brain pin generate",
      formatter: "sync-pin",
      steps: [{ key: "result", method: "sync.generatePin" }],
    });
    expect(buildCliPlan(["brain", "pin", "set", "123456"])).toEqual({
      kind: "execute",
      label: "brain pin set",
      formatter: "sync-pin",
      steps: [
        { key: "result", method: "sync.setPin", params: { pin: "123456" } },
      ],
    });
    expect(buildCliPlan(["brain", "pin", "clear"])).toEqual({
      kind: "execute",
      label: "brain pin clear",
      formatter: "sync-pin",
      steps: [{ key: "result", method: "sync.clearPin" }],
    });
    expect(buildCliPlan(["runtime", "status"])).toEqual({
      kind: "runtime",
      rest: ["status"],
    });
    expect(() => buildCliPlan(["runtime", "run"])).toThrow(
      "daex runtime run requires --socket <path>.",
    );
    // One parser for --profile. There used to be two with different
    // strictness: the router rejected unknown values while runServe silently
    // coerced them back to the FULL profile — so a value reaching runServe by
    // any other route started a full machine brain when a sandboxed guest was
    // asked for.
    expect(() =>
      buildCliPlan(["runtime", "run", "--socket", "/tmp/ade.sock", "--profile", "full"]),
    ).toThrow(/Unknown runtime profile 'full'/);
    expect(() =>
      buildCliPlan(["runtime", "run", "--socket", "/tmp/ade.sock", "--profile", "Embedded"]),
    ).toThrow(/Unknown runtime profile/);
    expect(
      buildCliPlan(["runtime", "run", "--socket", "/tmp/ade.sock", "--profile", "embedded"]),
    ).toEqual({
      kind: "serve",
      rest: ["--socket", "/tmp/ade.sock", "--profile", "embedded", "--no-sync"],
    });
    expect(
      buildCliPlan(["runtime", "run", "--socket", "/tmp/ade.sock"]),
    ).toEqual({
      kind: "serve",
      rest: ["--socket", "/tmp/ade.sock", "--no-sync"],
    });
    expect(
      buildCliPlan(["runtime", "--socket", "/tmp/ade.sock", "run", "--no-sync"]),
    ).toEqual({
      kind: "serve",
      rest: ["--socket", "/tmp/ade.sock", "--no-sync"],
    });
    const parsedRuntimeRun = parseCliArgs([
      "--socket",
      "/tmp/global.sock",
      "runtime",
      "run",
    ]);
    expect(buildCliPlan(parsedRuntimeRun.command, parsedRuntimeRun.options)).toEqual({
      kind: "serve",
      rest: ["--socket", "/tmp/global.sock", "--no-sync"],
    });
    expect(
      buildCliPlan(["runtime", "start", "--socket", "/tmp/ade.sock"]),
    ).toEqual({
      kind: "runtime",
      rest: ["start", "--socket", "/tmp/ade.sock"],
    });
    expect(buildCliPlan(["desktop"])).toEqual({
      kind: "desktop",
      rest: [],
    });
    expect(
      buildCliPlan(["serve", "--socket", "/tmp/ade.sock", "--port", "7777"]),
    ).toEqual({
      kind: "serve",
      rest: ["--socket", "/tmp/ade.sock", "--port", "7777"],
    });
    expect(buildCliPlan(["serve", "--service-status"])).toEqual({
      kind: "serve",
      rest: ["--service-status"],
    });
    expect(buildCliPlan(["rpc", "--stdio"])).toEqual({
      kind: "rpc-stdio",
      rest: [],
    });
    expect(buildCliPlan(["rpc", "stdio", "--trace"])).toEqual({
      kind: "rpc-stdio",
      rest: ["--trace"],
    });
  });

  // Spawns a real owner process, writes a lock, then boots `serve`. The
  // conflict is classified on the first attempt with no retry budget, so this
  // costs about a second in isolation; 30s is headroom over that, not a
  // schedule to fill. It inherited the 5s default and only ever passed on a
  // favourable worker layout, so a 173rd file in the pool was enough to time
  // it out. Deliberately NOT the sibling's 150s: that number is sized by the
  // sibling's own 60s + 45s polling budget, which this test does not have, and
  // copying it would let a 100s regression pass green.
  crdtHostIt("serve fails instead of exiting successfully when another channel owns mobile sync", async () => {
    const adeHome = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-serve-conflict-"));
    const projectRoot = path.join(adeHome, "project");
    const lockPath = path.join(adeHome, "sync-host-lock.json");
    const socketPath = path.join(adeHome, "sock", "ade.sock");
    fs.mkdirSync(projectRoot, { recursive: true });
    const originalEnv = {
      ADE_HOME: process.env.ADE_HOME,
      ADE_PROJECT_ROOT: process.env.ADE_PROJECT_ROOT,
      ADE_PACKAGE_CHANNEL: process.env.ADE_PACKAGE_CHANNEL,
      ADE_SYNC_HOST_LOCK_PATH: process.env.ADE_SYNC_HOST_LOCK_PATH,
      ADE_SYNC_HOST_SINGLETON_TEST_MODE: process.env.ADE_SYNC_HOST_SINGLETON_TEST_MODE,
      ADE_DISABLE_RUNTIME_SERVICE_INSTALL: process.env.ADE_DISABLE_RUNTIME_SERVICE_INSTALL,
      ADE_DISABLE_TOOLS_FETCH: process.env.ADE_DISABLE_TOOLS_FETCH,
      ADE_DEV_TEST_MACHINE: process.env.ADE_DEV_TEST_MACHINE,
    };
    const ownerProcess = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], {
      stdio: "ignore",
    });
    ownerProcess.on("error", () => {});
    ownerProcess.unref();
    if (!ownerProcess.pid) {
      throw new Error("Failed to start fake sync-host owner process.");
    }

    try {
      process.env.ADE_HOME = adeHome;
      process.env.ADE_PROJECT_ROOT = projectRoot;
      delete process.env.ADE_PACKAGE_CHANNEL;
      process.env.ADE_SYNC_HOST_LOCK_PATH = lockPath;
      process.env.ADE_SYNC_HOST_SINGLETON_TEST_MODE = "1";
      process.env.ADE_DISABLE_RUNTIME_SERVICE_INSTALL = "1";
      process.env.ADE_DISABLE_TOOLS_FETCH = "1";
      // Its own machine on this computer: a scratch home may host sync, and an
      // installed ADE brain running here does not switch sync off.
      process.env.ADE_DEV_TEST_MACHINE = "1";
      writeSyncHostSingletonLock({
        lockPath,
        pid: ownerProcess.pid,
        port: 8801,
        packageChannel: "alpha",
        adeHome: path.join(os.homedir(), ".ade-alpha"),
      });

      await expect(runCli(["serve", "--socket", socketPath])).rejects.toThrow(
        "DAEX brain refusing to run without mobile sync.",
      );
      expect(fs.existsSync(socketPath)).toBe(false);
    } finally {
      if (originalEnv.ADE_HOME === undefined) delete process.env.ADE_HOME;
      else process.env.ADE_HOME = originalEnv.ADE_HOME;
      if (originalEnv.ADE_PROJECT_ROOT === undefined) delete process.env.ADE_PROJECT_ROOT;
      else process.env.ADE_PROJECT_ROOT = originalEnv.ADE_PROJECT_ROOT;
      if (originalEnv.ADE_PACKAGE_CHANNEL === undefined) delete process.env.ADE_PACKAGE_CHANNEL;
      else process.env.ADE_PACKAGE_CHANNEL = originalEnv.ADE_PACKAGE_CHANNEL;
      if (originalEnv.ADE_SYNC_HOST_LOCK_PATH === undefined) delete process.env.ADE_SYNC_HOST_LOCK_PATH;
      else process.env.ADE_SYNC_HOST_LOCK_PATH = originalEnv.ADE_SYNC_HOST_LOCK_PATH;
      if (originalEnv.ADE_SYNC_HOST_SINGLETON_TEST_MODE === undefined) delete process.env.ADE_SYNC_HOST_SINGLETON_TEST_MODE;
      else process.env.ADE_SYNC_HOST_SINGLETON_TEST_MODE = originalEnv.ADE_SYNC_HOST_SINGLETON_TEST_MODE;
      if (originalEnv.ADE_DISABLE_RUNTIME_SERVICE_INSTALL === undefined) delete process.env.ADE_DISABLE_RUNTIME_SERVICE_INSTALL;
      else process.env.ADE_DISABLE_RUNTIME_SERVICE_INSTALL = originalEnv.ADE_DISABLE_RUNTIME_SERVICE_INSTALL;
      if (originalEnv.ADE_DISABLE_TOOLS_FETCH === undefined) delete process.env.ADE_DISABLE_TOOLS_FETCH;
      else process.env.ADE_DISABLE_TOOLS_FETCH = originalEnv.ADE_DISABLE_TOOLS_FETCH;
      if (originalEnv.ADE_DEV_TEST_MACHINE === undefined) delete process.env.ADE_DEV_TEST_MACHINE;
      else process.env.ADE_DEV_TEST_MACHINE = originalEnv.ADE_DEV_TEST_MACHINE;
      ownerProcess.kill("SIGKILL");
      fs.rmSync(adeHome, { recursive: true, force: true });
    }
  }, 30_000);

  /**
   * `ade serve` publishes its RPC socket BEFORE the mobile sync host is up.
   *
   * The brain used to bind `ade.sock` only after `runSyncHostStartupLoop`
   * returned, which coupled desktop reachability to phone-sync hosting: a busy
   * sync port band, a stale lease from a just-killed predecessor, a slow
   * project scope — anything that loop retried kept the socket unpublished,
   * and the desktop's service handover budget expired against a brain that was
   * alive and healthy ("the background service couldn't be set up — click
   * Repair", then "ADE couldn't open this project").
   *
   * This drives a real `ade serve` child with the machine-wide sync-host lease
   * held by a live same-channel pid, so the startup loop can never finish, and
   * proves the socket is nonetheless bound, listening, and answering RPC.
   * Verified to fail against the pre-reorder `cli.ts` (socket never appears).
   *
   * A child process rather than an in-process `runCli`: a fully started brain
   * owns background services (ingress pollers, sync status refreshers) whose
   * teardown races surface as unhandled rejections in the runner, and killing
   * a child is the only way to end a brain the way the OS does.
   */
  // DARWIN-GATE: booting a real brain needs the cr-sqlite extension, which ships
  // only for macOS, so this can run nowhere else.
  crdtHostIt(
    "binds and serves the RPC socket while the mobile sync host is still retrying",
    async () => {
      const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
      const cliPath = path.join(packageRoot, "src", "cli.ts");
      const adeHome = fs.mkdtempSync(path.join(os.tmpdir(), "ade-serve-order-"));
      const projectRoot = path.join(adeHome, "project");
      const lockPath = path.join(adeHome, "sync-host-lock.json");
      // Deliberately NOT `<adeHome>/sock/ade.sock`: that is the machine layout
      // socket, which would make this brain the "primary" one and start the
      // freshness-monitor / service-reinstall paths this test has no business
      // in.
      const socketPath = path.join(adeHome, "sock", "ade-order.sock");
      fs.mkdirSync(projectRoot, { recursive: true });

      // A live pid the sync-host singleton must treat as a real owner.
      const squatter = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], {
        stdio: "ignore",
      });
      squatter.on("error", () => {});
      if (!squatter.pid) throw new Error("Failed to start the fake sync-host owner process.");
      writeSameChannelSyncHostLock({ lockPath, pid: squatter.pid, port: 8802, adeHome });

      let brain: ChildProcess | null = null;
      let brainExit: { code: number | null; signal: NodeJS.Signals | null } | null = null;
      let stderr = "";
      try {
        brain = spawn(process.execPath, [cliPath, "serve", "--socket", socketPath], {
          cwd: packageRoot,
          env: {
            ...process.env,
            ADE_HOME: adeHome,
            ADE_PROJECT_ROOT: projectRoot,
            ADE_PACKAGE_CHANNEL: "",
            ADE_SYNC_HOST_LOCK_PATH: lockPath,
            ADE_SYNC_HOST_SINGLETON_TEST_MODE: "1",
            ADE_DISABLE_RUNTIME_SERVICE_INSTALL: "1",
            ADE_DISABLE_TOOLS_FETCH: "1",
            // Its own machine on this computer: a scratch home may host sync,
            // and an installed ADE brain running here does not switch sync off.
            ADE_DEV_TEST_MACHINE: "1",
            ADE_TAILSCALE_SERVE: "0",
            NODE_OPTIONS: withTsxNodeOptions(process.env.NODE_OPTIONS),
          },
          stdio: ["ignore", "ignore", "pipe"],
        });
        brain.stderr?.setEncoding("utf8");
        brain.stderr?.on("data", (chunk: string) => { stderr += chunk; });
        brain.on("exit", (code, signal) => { brainExit = { code, signal }; });

        let client: JsonRpcClient | null = null;
        // 60s + 45s worst case leaves headroom inside the 150s test timeout, so
        // a stuck brain fails with the diagnostic below and still runs `finally`
        // (which kills the squatter) instead of being cut off by the runner.
        const deadline = Date.now() + 60_000;
        for (;;) {
          if (brainExit) {
            throw new Error(
              `ADE brain exited (${JSON.stringify(brainExit)}) instead of serving:\n${stderr}`,
            );
          }
          if (fs.existsSync(socketPath)) {
            try {
              client = await JsonRpcClient.connect(socketPath);
              break;
            } catch {
              // Not listening yet.
            }
          }
          if (Date.now() >= deadline) {
            throw new Error(`Timed out waiting for ${socketPath} to accept connections:\n${stderr}`);
          }
          await new Promise((resolve) => setTimeout(resolve, 150));
        }

        try {
          // Bound is not enough: it has to be serving desktop RPC.
          await client.request("ade/initialize", {
            protocolVersion: "2025-06-18",
            clientName: "serve-socket-ordering-test",
            identity: { role: "external", callerId: "serve-socket-ordering-test" },
          });
          await expect(client.request("ping")).resolves.toMatchObject({ pong: true });
        } finally {
          client.close();
        }

        // ...and the sync host is provably still down: the squatter keeps the
        // machine-wide lease, so the startup loop is still retrying. This is
        // the assertion the old ordering could not satisfy — the socket did
        // not exist until that loop returned.
        expect(readSyncHostLockOwnerPid(lockPath)).toBe(squatter.pid);

        // The loop is genuinely running and losing, not silently skipped. Not
        // asserted at the moment of connect on purpose: the socket can be (and
        // routinely is) reachable before the first attempt has even failed
        // once, which is the whole point of the reorder.
        const logDeadline = Date.now() + 45_000;
        while (!stderr.includes("sync.host_start_failed")) {
          if (Date.now() >= logDeadline) {
            throw new Error(`ADE brain never reported a sync host failure:\n${stderr}`);
          }
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        // A sync host that never starts must not take the brain down with it,
        // and must not hand the lease over either.
        expect(brainExit).toBeNull();
        expect(readSyncHostLockOwnerPid(lockPath)).toBe(squatter.pid);
      } finally {
        // SIGKILL, not SIGTERM: a graceful brain shutdown spends seconds
        // tearing down scopes, and the next test in this file spawns its own
        // brain — leaving this one competing for CPU is how neighbouring
        // startup waits start timing out.
        const exited = brain ? new Promise<void>((resolve) => {
          if (brain?.exitCode != null || brain?.signalCode != null) resolve();
          else brain?.once("exit", () => resolve());
        }) : null;
        killChildQuietly(brain, "SIGKILL");
        if (exited) await exited;
        killChildQuietly(squatter, "SIGKILL");
        fs.rmSync(adeHome, { recursive: true, force: true });
      }
    },
    150_000,
  );

  const posixIt = process.platform === "win32" ? it.skip : it;
  posixIt(
    "creates the headless RPC unix socket with 0600 perms and parent dir 0700",
    async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-headless-sock-"));
      const socketPath = path.join(root, "sock", "ade.sock");
      const stop = await startHeadlessRpcSocketServer({
        socketPath,
        createHandler: () => (async () => ({})) as never,
      });
      try {
        expect(stop).not.toBeNull();
        const dirMode = fs.statSync(path.dirname(socketPath)).mode & 0o777;
        const sockMode = fs.statSync(socketPath).mode & 0o777;
        expect(dirMode).toBe(0o700);
        expect(sockMode).toBe(0o600);
      } finally {
        stop?.();
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("declares intended-user-only access when listening on a Windows named pipe", () => {
    expect(localIpcListenOptions("\\\\.\\pipe\\ade-headless-security-test")).toEqual({
      path: "\\\\.\\pipe\\ade-headless-security-test",
      readableAll: false,
      writableAll: false,
    });
    expect(localIpcListenOptions("/tmp/ade.sock")).toBe("/tmp/ade.sock");
  });

  (process.platform === "win32" ? it : it.skip)("hosts headless RPC on a Windows named pipe", async () => {
    const socketPath = `\\\\.\\pipe\\ade-headless-${process.pid}-${Date.now()}`;
    const stop = await startHeadlessRpcSocketServer({
      socketPath,
      createHandler: () => (async () => ({})) as never,
    });
    try {
      expect(stop).not.toBeNull();
      const client = await JsonRpcClient.connect(socketPath);
      try {
        await expect(client.request("ping")).resolves.toEqual({});
      } finally {
        client.close();
      }
    } finally {
      stop?.();
    }
  });

  it("requires the per-boot bearer token on the headless TCP RPC listener", async () => {
    const { url, stop } = await startHeadlessRpcTcpServer({
      createHandler: () => (async () => ({ pong: true })) as never,
    });
    try {
      const parsed = new URL(url);
      const token = parsed.searchParams.get("token");
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

      // (a) no token → policy denied, handler never reached.
      const tokenless = await JsonRpcClient.connect(
        `tcp://${parsed.hostname}:${parsed.port}`,
      );
      try {
        await expect(tokenless.request("ping")).rejects.toThrow(
          /authentication failed/i,
        );
      } finally {
        tokenless.close();
      }

      // (b) wrong token of the right shape → still denied.
      const wrongUrl = new URL(url);
      wrongUrl.searchParams.set("token", generateRpcAuthToken());
      const wrongToken = await JsonRpcClient.connect(wrongUrl.href);
      try {
        await expect(wrongToken.request("ping")).rejects.toThrow(
          /authentication failed/i,
        );
      } finally {
        wrongToken.close();
      }

      // (c) the URL as emitted (token included) → request succeeds.
      const authed = await JsonRpcClient.connect(url);
      try {
        await expect(authed.request("ping")).resolves.toEqual({ pong: true });
      } finally {
        authed.close();
      }
    } finally {
      stop();
    }
  });

  it("recognizes the hidden PTY host worker entrypoint", () => {
    expect(buildCliPlan(["__ade-pty-host-worker"])).toEqual({
      kind: "pty-host-worker",
    });
  });

  it("recognizes the hidden usage ledger worker entrypoint", () => {
    expect(buildCliPlan(["__ade-usage-ledger-worker"])).toEqual({
      kind: "usage-ledger-worker",
    });
  });

  // The standalone runtime starts every SDK worker through these commands
  // (sdkWorkerProcess.ts); one the CLI does not recognise is an "Unknown
  // command" and a provider that cannot start on a headless machine.
  it.each(Object.entries(SDK_WORKER_COMMANDS))("recognizes the hidden %s SDK worker entrypoint", (worker, command) => {
    expect(buildCliPlan([command, "--ade-owner-pid=42"])).toEqual({ kind: "sdk-worker", worker });
  });

  it("passes the project root to the hidden icon worker entrypoint", () => {
    expect(buildCliPlan([
      "__ade-project-icon-worker",
      "/tmp/project with spaces",
    ])).toEqual({
      kind: "project-icon-worker",
      rootPath: "/tmp/project with spaces",
    });
  });

  it("classifies only ADE temp runtime sockets as ephemeral", () => {
    const tempSocket = path.join(os.tmpdir(), "ade-stdio-rpc-test", "sock", "ade.sock");

    expect(isEphemeralRuntimeSocketPath(tempSocket)).toBe(true);
    expect(isEphemeralRuntimeSocketPath(path.join(os.tmpdir(), "other-app", "ade.sock"))).toBe(false);
    expect(isEphemeralRuntimeSocketPath(path.join(os.homedir(), ".ade", "sock", "ade.sock"))).toBe(false);
    expect(isEphemeralRuntimeSocketPath("tcp://127.0.0.1:8765")).toBe(false);
  });

  // Only a Windows runner can exercise this: `resolveMachineAdeLayout` yields a
  // named pipe there and a filesystem socket everywhere else, so off win32
  // there is no pipe endpoint to classify. Gated by the "Test Windows CLI
  // contracts" step, which already runs this file natively.
  (process.platform === "win32" ? it : it.skip)(
    "classifies a scratch-home named pipe as ephemeral",
    () => {
      const scratchHome = fs.mkdtempSync(path.join(os.tmpdir(), "ade-stdio-rpc-"));
      try {
        withEnv({ ADE_HOME: scratchHome }, () => {
          const scratchPipe = resolveMachineAdeLayout().socketPath;
          expect(isAdeRuntimeNamedPipePath(scratchPipe)).toBe(true);
          expect(isEphemeralRuntimeSocketPath(scratchPipe)).toBe(true);
          // Win32 treats `/` and `\` interchangeably in a pipe path and matches
          // pipe names case-insensitively, so every spelling of this endpoint
          // has to classify the same way.
          expect(
            isEphemeralRuntimeSocketPath(scratchPipe.replace(/\\/g, "/").toUpperCase()),
          ).toBe(true);
          // A pipe that is not this home's own endpoint stays non-ephemeral,
          // so the scratch-home check cannot leak onto a real machine brain.
          expect(
            isEphemeralRuntimeSocketPath("\\\\.\\pipe\\ade-runtime-stable-0123456789abcdef"),
          ).toBe(false);
        });
        withEnv({ ADE_HOME: path.join(os.homedir(), ".ade") }, () => {
          expect(
            isEphemeralRuntimeSocketPath(resolveMachineAdeLayout().socketPath),
          ).toBe(false);
        });
      } finally {
        fs.rmSync(scratchHome, { recursive: true, force: true });
      }
    },
  );

  it("blocks manual service-socket runtime spawn when service mutation is disabled", () => {
    expect(shouldBlockManualMachineRuntimeSpawn("/Users/example/.ade-beta/sock/ade.sock", {
      ADE_DISABLE_RUNTIME_SERVICE_INSTALL: "1",
    })).toBe(true);
    expect(shouldBlockManualMachineRuntimeSpawn("/Users/example/.ade-beta/sock/ade.sock", {})).toBe(false);
    expect(shouldBlockManualMachineRuntimeSpawn("tcp://127.0.0.1:9999", {
      ADE_DISABLE_RUNTIME_SERVICE_INSTALL: "1",
    })).toBe(false);
    expect(shouldBlockManualMachineRuntimeSpawn("\\\\.\\pipe\\ade-runtime-stable-test", {
      ADE_DISABLE_RUNTIME_SERVICE_INSTALL: "1",
    })).toBe(true);
    expect(shouldBlockManualMachineRuntimeSpawn(path.join(os.tmpdir(), "ade-stdio-rpc-test", "ade.sock"), {
      ADE_DISABLE_RUNTIME_SERVICE_INSTALL: "1",
    })).toBe(false);
  });

  it("renders the brain starting verdict in --text next to the last-failure line", () => {
    const text = formatBrainStatus({
      ok: false,
      starting: true,
      runtime: { running: false, starting: true, socketPath: "/Users/example/.ade/sock/ade.sock" },
      service: { message: "ADE login service is loaded." },
      lastFailure: "brain serve failed 2x",
    });
    expect(text).toContain("nothing to repair");
    expect(text).toContain("brain serve failed 2x");
    // The same output has to read as a plain failure when nothing is coming up.
    expect(formatBrainStatus({ ok: false, starting: false, runtime: { running: false } }))
      .not.toContain("nothing to repair");
  });

  it("never calls this machine's own brain a blocking runtime", async () => {
    // `detectSyncHostSingletonConflict` reports every owner that is not THIS
    // process, and `ade brain status` is a short-lived process that never holds
    // the lease. Without the pid exclusion every healthy machine would claim it
    // was blocked by the very brain serving it.
    const ownLock = {
      reason: "lock" as const,
      owner: {
        id: "own",
        pid: 4242,
        port: 8787,
        appName: "ADE",
        packageChannel: null,
        adeHome: null,
        serviceName: "com.ade.runtime",
        socketPath: null,
        projectRoot: null,
        commandLine: "/Applications/ADE.app/Contents/MacOS/ADE",
        processStartedAt: "2026-01-01T00:00:00.000Z",
        quitCommand: "/bin/kill 4242",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    };
    const ready = await readProjectHostReadiness({
      runtime: { running: true, pid: 4242 },
      sync: { routeHealth: { listener: { listenerBound: true } } },
      scanListeners: false,
      detectConflict: () => ownLock,
    });
    expect(ready.state).toBe("ready");
    expect(ready.conflict).toBeNull();
  });

  it("names the blocking runtime in --text when another ADE owns the sync host", async () => {
    const snapshot = await readProjectHostReadiness({
      runtime: { running: true, pid: 4242 },
      sync: { routeHealth: { listener: { listenerBound: false } } },
      scanListeners: false,
      detectConflict: () => ({
        reason: "lock" as const,
        owner: {
          id: "rival",
          pid: 9001,
          port: 8787,
          appName: "ADE",
          packageChannel: null,
          adeHome: null,
          serviceName: null,
          socketPath: "/tmp/rival.sock",
          projectRoot: "/Users/example/.ade/worktrees/some-lane",
          commandLine: "node /Users/example/.ade/worktrees/some-lane/apps/ade-cli/dist/cli.cjs serve",
          processStartedAt: "2026-01-01T00:00:00.000Z",
          quitCommand: "/bin/kill 9001",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      }),
    });
    expect(snapshot.state).toBe("conflict");
    expect(snapshot.conflict?.ownerLabel).toBe("Development runtime");

    const text = formatBrainStatus({
      ok: true,
      runtime: { running: true, pid: 4242 },
      projectHost: snapshot,
    });
    expect(text).toContain("project host");
    expect(text).toContain("Another DAEX is blocking this machine");
    expect(text).toContain("Development runtime");
    expect(text).toContain("some-lane lane");
    // The multi-line technical detail gets its own block instead of being
    // truncated into one key/value cell.
    expect(text).toContain("Project host");
    expect(text).toContain("pid: 9001");
    expect(text).toContain("socket: /tmp/rival.sock");
  });

  it("reports a down brain as unavailable rather than 'still starting'", async () => {
    const snapshot = await readProjectHostReadiness({
      runtime: { running: false },
      sync: null,
      scanListeners: false,
      detectConflict: () => null,
    });
    expect(snapshot.state).toBe("unavailable");
    expect(snapshot.recoveryEligible).toBe(false);
    expect(snapshot.body).toContain("daex brain start");
  });

  it("reports the GitHub App credential state, not the access-token expiry", () => {
    // A lapsed 8-hour access token behind a live refresh token is healthy. An
    // agent that reads `expiresAt` re-authorizes a working credential, so the
    // printed verdict has to come from `credentialState`.
    const authorized = formatGithubAppUserAuth({
      configured: true,
      tokenStored: true,
      userLogin: "octocat",
      expiresAt: "2026-08-20T01:00:00.000Z",
      refreshTokenExpiresAt: "2026-11-18T01:00:00.000Z",
      credentialState: "authorized",
      refreshBlockedUntil: null,
      lastRefreshError: null,
      checkedAt: "2026-08-20T12:00:00.000Z",
      error: null,
    });
    expect(authorized).toContain("Authorized as octocat");
    expect(authorized).not.toContain("app-auth login");

    // "blocked" must never read as a request to re-authorize, and the reason
    // must survive whole — the generic record renderer truncates it as JSON.
    const blocked = formatGithubAppUserAuth({
      configured: true,
      tokenStored: true,
      userLogin: "octocat",
      expiresAt: null,
      refreshTokenExpiresAt: "2026-11-18T01:00:00.000Z",
      credentialState: "blocked",
      refreshBlockedUntil: "2026-08-20T12:05:00.000Z",
      lastRefreshError: {
        kind: "rate_limited",
        message: "GitHub is rate-limiting ADE's sign-in requests right now. Try again in a few minutes.",
        status: 429,
        at: "2026-08-20T12:00:00.000Z",
      },
      checkedAt: "2026-08-20T12:00:00.000Z",
      error: null,
    });
    expect(blocked).toContain("do not re-authorize");
    expect(blocked).toContain("2026-08-20T12:05:00.000Z");
    expect(blocked).toContain("rate_limited (HTTP 429)");
    expect(blocked).toContain("Try again in a few minutes.");

    // Only a dead refresh token may ask for a login.
    expect(formatGithubAppUserAuth({
      configured: true,
      tokenStored: true,
      userLogin: "octocat",
      expiresAt: null,
      refreshTokenExpiresAt: null,
      credentialState: "needs_reauth",
      refreshBlockedUntil: null,
      lastRefreshError: null,
      checkedAt: "2026-08-20T12:00:00.000Z",
      error: null,
    })).toContain("daex --role cto github app-auth login");

    // An older host sends no credentialState at all. The shared derivation
    // judges by the refresh token, so a lapsed 8-hour access token next to a
    // live refresh token still reads as authorized — never as "log in again".
    expect(formatGithubAppUserAuth({
      configured: true,
      tokenStored: true,
      userLogin: "octocat",
      expiresAt: "2026-08-20T04:00:00.000Z",
      refreshTokenExpiresAt: "2099-01-01T00:00:00.000Z",
      refreshBlockedUntil: null,
      lastRefreshError: null,
      checkedAt: "2026-08-20T12:00:00.000Z",
      error: null,
    })).toContain("DAEX renews this credential on its own");
  });

  it("prints the account line and the provider limits link for a quota snapshot", () => {
    // Parity with the desktop Limits cards and the iOS limits module: a
    // terminal reader must be able to see WHICH account the numbers belong to
    // and where to open the provider's own limits page, not just percentages.
    const future = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();
    const text = formatUsageSnapshot({
      windows: [
        {
          provider: "claude",
          windowType: "five_hour",
          accountId: "dev@example.com",
          percentUsed: 82,
          resetsAt: future,
          resetsInMs: 3 * 60 * 60 * 1000,
        },
      ],
      accounts: [
        {
          id: "dev@example.com",
          provider: "claude",
          email: "dev@example.com",
          plan: "Claude Max",
          url: "https://claude.ai/new#settings/usage",
          machines: [{ label: "MacBook", checkedAt: new Date().toISOString() }],
        },
      ],
      providerStatus: { claude: { state: "ok", lastSuccessAt: null } },
      lastPolledAt: "2026-09-11T12:00:00.000Z",
      errors: [],
    });
    expect(text).toContain("dev@example.com");
    expect(text).toContain("Claude Max");
    expect(text).toContain("https://claude.ai/new#settings/usage");
    expect(text).toContain("MacBook");
    // Headroom first, the way the cards read it, and a window past its reset
    // must not keep reporting its last-known fill.
    expect(text).toContain("18.0%");
    expect(text).toContain("82.0%");
    const expired = formatUsageSnapshot({
      windows: [
        {
          provider: "codex",
          windowType: "weekly",
          percentUsed: 97,
          resetsAt: "2026-01-01T00:00:00.000Z",
          resetsInMs: 0,
        },
      ],
      lastPolledAt: "2026-09-11T12:00:00.000Z",
      errors: [],
    });
    expect(expired).toContain("100.0%");
    expect(expired).not.toContain("97.0%");
  });

  it("falls back to provider status for the account when the host sends no accounts", () => {
    // Hosts that predate `UsageSnapshot.accounts` still stamp the identity on
    // `providerStatus`; the CLI must read that rather than print nothing.
    const text = formatUsageSnapshot({
      windows: [],
      providerStatus: {
        codex: {
          state: "stale",
          lastSuccessAt: "2026-09-11T11:00:00.000Z",
          accountEmail: "dev@example.com",
          accountPlan: "ChatGPT Pro",
          accountUrl: "https://chatgpt.com/codex/cloud/settings/analytics#usage",
          message: "Couldn't reach Codex",
        },
      },
      lastPolledAt: "2026-09-11T12:00:00.000Z",
      errors: [],
    });
    expect(text).toContain("ChatGPT Pro");
    expect(text).toContain("https://chatgpt.com/codex/cloud/settings/analytics#usage");
    expect(text).toContain("Couldn't reach Codex");
    expect(text).toContain("No quota windows were reported.");
  });

  it("skips the brain-starting probe inside supervisor and handover probe children", () => {
    // Those children run `ade runtime status` with the install lock set. On
    // Windows the probe would ask the service manager, which spawns another
    // `ade runtime status` — an unbounded recursive fan-out that leaks
    // descendants past the spawn timeout.
    expect(shouldProbeBrainStartupState({
      socketOverride: null,
      socketPath: "/Users/example/.ade/sock/ade.sock",
      machineSocketPath: "/Users/example/.ade/sock/ade.sock",
      env: { ADE_DISABLE_RUNTIME_SERVICE_INSTALL: "1" },
    })).toBe(false);
    expect(shouldProbeBrainStartupState({
      socketOverride: null,
      socketPath: "/Users/example/.ade/sock/ade.sock",
      machineSocketPath: "/Users/example/.ade/sock/ade.sock",
      env: {},
    })).toBe(true);
  });

  it("skips the brain-starting probe when --socket points at another runtime", () => {
    expect(shouldProbeBrainStartupState({
      socketOverride: "/tmp/other.sock",
      socketPath: "/tmp/other.sock",
      machineSocketPath: "/Users/example/.ade/sock/ade.sock",
      env: {},
    })).toBe(false);
    // An override that resolves back to this machine's own brain is still the
    // machine brain, so it keeps the starting verdict.
    expect(shouldProbeBrainStartupState({
      socketOverride: "/Users/example/.ade/sock/ade.sock",
      socketPath: "/Users/example/.ade/sock/ade.sock",
      machineSocketPath: "/Users/example/.ade/sock/ade.sock",
      env: {},
    })).toBe(true);
  });

  it("parses runtime idle expiry with a minimum clamp", () => {
    expect(readRuntimeIdleExitMs({ ADE_RUNTIME_IDLE_EXIT_MS: "30000" } as NodeJS.ProcessEnv)).toBe(30_000);
    expect(readRuntimeIdleExitMs({ ADE_RUNTIME_IDLE_EXIT_MS: "100" } as NodeJS.ProcessEnv)).toBe(5_000);
    expect(readRuntimeIdleExitMs({ ADE_RUNTIME_IDLE_EXIT_MS: "nope" } as NodeJS.ProcessEnv)).toBeNull();
  });

  it("allows explicit runtime socket overrides across build hashes", () => {
    const currentVersion = process.env.ADE_CLI_VERSION?.trim() || "0.0.0";
    const runtimeInfo = {
      version: currentVersion,
      buildHash: "other-build",
      defaultRole: "agent",
      packageChannel: null,
      projectRoot: null,
      pid: 123,
      uptimeMs: null,
    };

    expect(
      machineRuntimeMismatchReason(runtimeInfo, "expected-build", "agent"),
    ).toMatch(/^build hash changed \((version, )?role ok\)$/);
    expect(
      machineRuntimeMismatchReason(runtimeInfo, "expected-build", "agent", {
        enforceBuildCompatibility: false,
      }),
    ).toBeNull();
  });

  it("prints a timed-out mac-desktop wait as nothing matched, not as a key sent", () => {
    // A wait result carries `waitedMs` and no `action`.
    const text = formatOutput(
      { ok: false, waitedMs: 4313 },
      { ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true },
      "mac-desktop-action",
    );
    expect(text).toContain("hit: no element matched");
    expect(text).not.toContain("sent to the focused window");
  });

  it("prints the same hit and effect lines for an acting command on every computer-use surface", () => {
    const opts = { ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true };
    const firstTwoLines = (value: unknown, formatter: Parameters<typeof formatOutput>[2]) =>
      formatOutput(value, opts, formatter).split("\n").slice(0, 2);

    expect(firstTwoLines({
      ok: true,
      action: "click",
      mode: "accessibility",
      resolved: { index: 12, handle: "obs-1:e:12", role: "AXButton", title: "Save", center: { x: 1, y: 2 } },
      effect: { status: "observed", reason: "a window opened, closed or changed title" },
      observation: null,
    }, "mac-desktop-action")).toEqual([
      'hit: AXButton "Save" (obs-1:e:12)',
      "effect: observed — a window opened, closed or changed title",
    ]);

    expect(firstTwoLines({
      ok: true,
      observation: null,
      trace: { id: "trace-1", action: "click" },
      resolved: null,
      effect: { status: "unconfirmed", reason: "nothing on screen changed" },
    }, "browser-action")).toEqual([
      "hit: no element; acted on a point",
      "effect: unconfirmed — nothing on screen changed; observe again before you continue",
    ]);

    expect(firstTwoLines({
      ok: true,
      observation: null,
      trace: { id: "trace-2", action: "fill" },
      resolved: { index: 0, handle: "obs-2:e:3", role: null, tagName: "input", label: "Email" },
      effect: { status: "observed", reason: "1 element changed" },
    }, "app-control-action")).toEqual([
      'hit: input "Email" (obs-2:e:3)',
      "effect: observed — 1 element changed",
    ]);

    // An Apple coordinate tap answers `{ ok: true }` and never compares.
    expect(firstTwoLines({ ok: true }, "apple-point-action")).toEqual([
      "hit: no element; acted on a point",
      expect.stringMatching(/^effect: not checked — Apple device actions do not compare the screen/),
    ]);
    expect(firstTwoLines({
      ok: true,
      action: "tap",
      match: { ref: "ax:4", element: { role: "button", label: "Continue" }, matchCount: 1 },
      matchCount: 1,
      message: null,
      waitedMs: null,
      effect: { status: "not_checked", reason: "Apple device actions do not compare the screen" },
    }, "apple-action")).toEqual([
      'hit: button "Continue" (ax:4)',
      "effect: not checked — Apple device actions do not compare the screen",
    ]);
  });

  it("names every failed runtime check at once, not only the first", () => {
    const runtimeInfo = {
      version: process.env.ADE_CLI_VERSION?.trim() || "0.0.0",
      buildHash: "other-build",
      defaultRole: "agent" as const,
      packageChannel: null,
      projectRoot: null,
      pid: 123,
      uptimeMs: null,
    };

    const reason = machineRuntimeMismatchReason(runtimeInfo, "expected-build", "cto");

    expect(reason).toContain("build hash changed");
    expect(reason).toContain("default role agent cannot serve CLI role cto");
    expect(
      machineRuntimeMismatchReason(
        { ...runtimeInfo, buildHash: "expected-build", defaultRole: "cto" },
        "expected-build",
        "cto",
      ),
    ).toBeNull();
  });

  it.each([
    { override: null, socket: "machine", enforced: true },
    { override: null, socket: "/tmp/ade-runtime-lane.sock", enforced: false },
    { override: null, socket: "tcp://127.0.0.1:9999", enforced: true },
    { override: "/tmp/ade.sock", socket: "machine", enforced: false },
  ])("enforces the build check only on the machine socket or TCP, never under a socket override (override $override, socket $socket)", ({ override, socket, enforced }) => {
    const socketPath = socket === "machine" ? resolveMachineAdeLayout().socketPath : socket;
    expect(shouldEnforceMachineRuntimeBuildCompatibility(override, socketPath)).toBe(enforced);
  });

  it("marks failed service manager results as CLI failures", () => {
    expect(
      isFailedServiceManagerResult({
        ok: false,
        serviceName: "com.ade.runtime",
        action: "install",
        path: "/tmp/com.ade.runtime.plist",
        message: "launchctl failed",
      }),
    ).toBe(true);
    expect(
      isFailedServiceManagerResult({
        ok: true,
        serviceName: "com.ade.runtime",
        action: "install",
        path: "/tmp/com.ade.runtime.plist",
        message: "installed",
      }),
    ).toBe(false);
  });

  it("builds project init command", () => {
    expect(buildCliPlan(["init", "/tmp/project"])).toEqual({
      kind: "init",
      targetPath: "/tmp/project",
    });
    expect(buildCliPlan(["init"])).toEqual({
      kind: "init",
      targetPath: null,
    });
  });

  it("builds machine project registry commands", () => {
    const list = expectExecutePlan(buildCliPlan(["projects", "list"]));
    expect(list).toEqual({
      kind: "execute",
      label: "projects list",
      machineOnly: true,
      machineAutoStart: true,
      // The list `--all-machines` merges; `projects add` below must not carry it.
      machineList: "projects",
      formatter: "projects-list",
      steps: [{ key: "result", method: "projects.list" }],
      shapeResult: expect.any(Function),
      formatText: expect.any(Function),
    });
    // A project whose folder is gone is hidden from the list (JSON too), and the text says how many.
    const listed = [
      { projectId: "here", displayName: "Here", rootPath: "/p/here", exists: true },
      { projectId: "gone", displayName: "Gone", rootPath: "/p/gone", exists: false },
      { projectId: "unknown", displayName: "Unknown", rootPath: "/p/unknown" },
    ];
    const shown = list.shapeResult!({ result: listed });
    expect(JSON.parse(JSON.stringify(shown))).toEqual([listed[0], listed[2]]);
    expect(list.formatText!(shown)).toContain("1 project whose folder is gone is hidden");
    const all = expectExecutePlan(buildCliPlan(["projects", "list", "--include-missing"]));
    expect(all.shapeResult!({ result: listed })).toEqual(listed);
    const added = expectExecutePlan(buildCliPlan(["project", "add", "/tmp/project"]));
    expect(added).toMatchObject({
      kind: "execute",
      label: "projects add",
      machineOnly: true,
      machineAutoStart: true,
      formatter: "projects-list",
      steps: [
        {
          key: "result",
          method: "projects.add",
          params: {
            // A local path is resolved: `D:\tmp\project` on a Windows runner.
            rootPath: path.resolve("/tmp/project"),
            catalogVisibility: "recent",
            registrationSource: "cli-explicit",
          },
        },
      ],
    });
    // A folder the system can empty is warned about (never refused); a permanent one is not.
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const inTmp = added.shapeResult!({ result: { id: "p1", rootPath: "/tmp/project" } }) as Record<string, unknown>;
      expect(inTmp.id).toBe("p1");
      expect(String(inTmp.warning)).toContain("/tmp/project");
      expect(stderr).toHaveBeenCalledTimes(1);
      const kept = { id: "p2", rootPath: "/Users/someone/code/app" };
      expect(added.shapeResult!({ result: kept })).toEqual(kept);
      expect(stderr).toHaveBeenCalledTimes(1);
    } finally {
      stderr.mockRestore();
    }
    expect(buildCliPlan(["projects", "remove", "project_abc"])).toEqual({
      kind: "execute",
      label: "projects remove",
      machineOnly: true,
      machineAutoStart: true,
      steps: [
        {
          key: "result",
          method: "projects.remove",
          params: { projectId: "project_abc" },
        },
      ],
    });
    expect(
      buildCliPlan(["projects", "touch", "--project-id", "project_abc"]),
    ).toEqual({
      kind: "execute",
      label: "projects touch",
      machineOnly: true,
      machineAutoStart: true,
      formatter: "projects-list",
      steps: [
        {
          key: "result",
          method: "projects.touch",
          params: { projectId: "project_abc" },
        },
      ],
    });
    // `ade projects retry` takes an id by flag or bare, or a path.
    for (const [args, params] of [
      [["--id", "project_abc"], { projectId: "project_abc" }],
      [["--project-id", "project_abc"], { projectId: "project_abc" }],
      [["project_abc"], { projectId: "project_abc" }],
      [["--path", "/tmp/repo"], { rootPath: path.resolve("/tmp/repo") }],
    ] as const) {
      expect(buildCliPlan(["projects", "retry", ...args])).toMatchObject({
        label: "projects retry",
        steps: [{ key: "result", method: "projects.retryOpen", params }],
      });
    }
    expect(buildCliPlan(["projects", "inspect", "/tmp/worktree"])).toEqual({
      kind: "execute",
      label: "projects inspect",
      machineOnly: true,
      machineAutoStart: true,
      steps: [
        {
          key: "result",
          method: "projects.inspectPath",
          params: { path: "/tmp/worktree" },
        },
      ],
    });
  });

  it("does not auto-register cwd for machine-scoped registry commands", () => {
    const projects = buildCliPlan(["projects", "list"]);
    expect(projects.kind).toBe("execute");
    if (projects.kind !== "execute") return;
    expect(shouldAutoRegisterProjectForPlan(projects)).toBe(false);

    const lanes = buildCliPlan(["lanes", "list"]);
    expect(lanes.kind).toBe("execute");
    if (lanes.kind !== "execute") return;
    expect(shouldAutoRegisterProjectForPlan(lanes)).toBe(true);
    expect(automaticProjectRegistrationParams("/tmp/project")).toEqual({
      rootPath: "/tmp/project",
      catalogVisibility: "system",
      registrationSource: "runtime-auto",
      withoutIcon: true,
    });
  });

  it("builds lane reclaim preview and confirmed reclaim commands", () => {
    const preview = expectExecutePlan(
      buildCliPlan(["lanes", "reclaim-preview", "lane-123"]),
    );
    expect(preview.label).toBe("lane reclaim preview");
    expect(preview.steps).toEqual([
      {
        key: "result",
        method: "ade/actions/call",
        params: {
          name: "run_ade_action",
          arguments: {
            domain: "lane",
            action: "getReclaimRisk",
            args: { laneId: "lane-123" },
          },
        },
        unwrapToolResult: true,
      },
    ]);

    const reclaim = expectExecutePlan(
      buildCliPlan([
        "lanes",
        "archive-and-reclaim",
        "lane-123",
        "--confirm",
        "RECLAIM",
        "--force-dirty",
      ]),
    );
    expect(reclaim.label).toBe("lane archive and reclaim");
    expect(reclaim.steps).toEqual([
      {
        key: "result",
        method: "ade/actions/call",
        params: {
          name: "run_ade_action",
          arguments: {
            domain: "lane",
            action: "archiveAndReclaim",
            args: {
              laneId: "lane-123",
              confirmation: "RECLAIM",
              forceDirty: true,
            },
          },
        },
        unwrapToolResult: true,
      },
    ]);
    expect(() =>
      buildCliPlan(["lanes", "archive-and-reclaim", "lane-123"]),
    ).toThrow(/--confirm RECLAIM/);
  });

  it("builds sync status and web pairing commands", () => {
    const status = buildCliPlan([
      "sync",
      "status",
      "--include-transfer-readiness",
    ]);
    expect(status.kind).toBe("execute");
    if (status.kind !== "execute") return;
    expect(status.formatter).toBe("sync-status");
    expect(status.steps).toEqual([
      {
        key: "result",
        method: "sync.getStatus",
        params: {
          includeTransferReadiness: true,
          forceTransferReadiness: false,
          awaitTransferReadiness: true,
        },
      },
    ]);

    // The plain status read is the light one; it must ask to wait for a cold cache, or it reports "not ready".
    const plainStatus = buildCliPlan(["sync", "status"]);
    expect(plainStatus.kind).toBe("execute");
    if (plainStatus.kind !== "execute") return;
    expect(plainStatus.steps).toEqual([
      {
        key: "result",
        method: "sync.getStatus",
        params: {
          includeTransferReadiness: false,
          forceTransferReadiness: false,
          awaitTransferReadiness: true,
        },
      },
    ]);

    const web = buildCliPlan(["sync", "web"]);
    expect(web.kind).toBe("execute");
    if (web.kind !== "execute") return;
    expect(web.label).toBe("sync web");
    expect(web.formatter).toBe("sync-web");
    expect(web.syncWebOpen).toBe(false);
    expect(web.syncWebNoClipboard).toBe(false);
    expect(web.steps).toEqual([
      {
        key: "result",
        method: "sync.getStatus",
      },
    ]);

    for (const alias of ["web-pair", "webclient"]) {
      const aliasPlan = expectExecutePlan(buildCliPlan(["sync", alias]));
      expect(aliasPlan.label).toBe("sync web");
      expect(aliasPlan.steps[0]?.method).toBe("sync.getStatus");
    }

    const webWithFlags = expectExecutePlan(
      buildCliPlan(["sync", "web", "--open", "--no-clipboard"]),
    );
    expect(webWithFlags.syncWebOpen).toBe(true);
    expect(webWithFlags.syncWebNoClipboard).toBe(true);
  });

  it("reads SSH pairing requests only from stdin and allows socketless machine recovery", () => {
    const request = JSON.stringify({
      version: 1,
      device: {
        id: "ios-device-1",
        name: "Arul's iPhone",
        platform: "iOS",
        type: "phone",
        dpopPublicKey: "public-key",
      },
    });
    const bytes = Buffer.from(request);
    let offset = 0;
    const readSpy = vi.spyOn(fs, "readSync").mockImplementation((
      _fd: number,
      buffer: NodeJS.ArrayBufferView,
      ...args: unknown[]
    ) => {
      const bufferOffset = typeof args[0] === "number" ? args[0] : 0;
      const length = typeof args[1] === "number" ? args[1] : buffer.byteLength;
      const count = Math.min(length, bytes.length - offset);
      if (count <= 0) return 0;
      const destination = Buffer.from(
        buffer.buffer as ArrayBuffer,
        buffer.byteOffset,
        buffer.byteLength,
      );
      bytes.copy(destination, bufferOffset, offset, offset + count);
      offset += count;
      return count;
    });
    try {
      const plan = expectExecutePlan(buildCliPlan([
        "sync",
        "pair-device",
        "--json-stdin",
      ]));
      expect(plan).toMatchObject({
        label: "sync pair-device",
        machineOnly: true,
        machineAutoStart: true,
        steps: [{
          key: "result",
          method: "sync.authorizeSshPairing",
          params: JSON.parse(request),
        }],
      });
    } finally {
      readSpy.mockRestore();
    }

    expect(() => buildCliPlan([
      "sync",
      "pair-device",
      "--device-secret",
      "must-not-be-an-argument",
    ])).toThrow(/requires --json-stdin/);

    const unexpectedArgReadSpy = vi.spyOn(fs, "readSync");
    try {
      expect(() => buildCliPlan([
        "sync",
        "pair-device",
        "--json-stdin",
        "--device-secret",
        "must-not-be-an-argument",
      ])).toThrow(/accepts only --json-stdin/);
      expect(unexpectedArgReadSpy).not.toHaveBeenCalled();
    } finally {
      unexpectedArgReadSpy.mockRestore();
    }
  });

  it("formats relay observability and account-directory health in sync status text", () => {
    const plan = expectExecutePlan(buildCliPlan(["sync", "status"]));
    const output = formatOutput({
      mode: "brain",
      role: "brain",
      runtimeRole: "host",
      runtimeName: "Studio",
      connectedPeers: [],
      routeHealth: {
        listener: {
          listenerBound: true,
          loopbackAdeValidated: true,
          port: 8787,
          reason: null,
        },
        tailscale: { enabled: false, tailscaleReachable: false, reason: null },
        relay: {
          enabled: true,
          relayControlConnected: false,
          relayBridgeValidated: false,
          skipReason: null,
          lastControlError: "Relay control closed (1011): upstream restart",
          lastControlOpenAt: "2026-07-16T11:58:00.000Z",
          lastBridgeValidationAt: "2026-07-16T11:57:30.000Z",
          relayEndToEndVerifiedAt: new Date(Date.now() - 60_000).toISOString(),
          relayEndToEndFailure: null,
          relayEndToEndRoundTripMs: 37,
        },
        accountDirectory: {
          state: "http_error",
          skipReason: "The account directory returned HTTP 401: invalid issuer",
          directoryOrigin: "https://directory.example",
          lastAttemptAt: Date.parse("2026-07-16T12:00:00.000Z"),
          lastSuccessAt: null,
          lastHttpStatus: 401,
          lastHttpReason: "invalid issuer",
          reachableEndpointCount: 2,
        },
      },
      transferReadiness: {
        ready: false,
        blockers: [{
          kind: "terminal_session",
          id: "terminal-1",
          label: "Shell",
          detail: "Stop the active shell before transferring the host.",
        }],
        survivableState: ["Paused chats"],
      },
      survivableStateText: "Paused chats remain available.",
      blockingStateText: "Live sessions must stop first.",
    }, { text: true } as any, inferFormatter(plan));

    expect(output).toContain("DAEX sync status");
    expect(output).toContain("Relay control closed (1011): upstream restart");
    expect(output).toContain("2026-07-16T11:58:00.000Z");
    expect(output).toContain("2026-07-16T11:57:30.000Z");
    expect(output).toMatch(/relay end-to-end\s+verified 1 minute ago \(37ms\)/);
    expect(output).toContain("account directory");
    expect(output).toContain("http_error · 2 reachable endpoints · HTTP 401");
    expect(output).toContain("The account directory returned HTTP 401: invalid issuer");
    expect(output).toContain("https://directory.example");
    expect(output).toContain("blocked by 1 active item");
    expect(output).toContain("Shell: Stop the active shell before transferring the host.");
    expect(output).toContain("Paused chats remain available.");
    expect(output).toContain("Live sessions must stop first.");
    // An HTTP 401 is not a refusal of this computer, so no removal rows.
    expect(output).not.toContain("this computer");

    const removedOutput = formatOutput({
      routeHealth: {
        accountDirectory: {
          state: "http_error",
          skipReason: "This machine was removed from your ADE account. Pair it again to reconnect.",
          lastHttpStatus: 403,
          lastHttpReason: "machine_revoked",
          revokedAt: "2026-08-14T10:00:00.000Z",
          recoveryGaveUpAt: Date.parse("2026-08-15T10:00:00.000Z"),
        },
      },
    }, { text: true } as any, inferFormatter(plan));
    expect(removedOutput).toMatch(/this computer\s+removed from your DAEX account on 2026-08-14/);
    expect(removedOutput).toMatch(/auto repair stopped\s+2026-08-15T10:00:00\.000Z/);
    expect(removedOutput).toMatch(/reconnect with\s+daex machines reconnect/);
  });

  it("formats the authoritative relay blocker without mistaking historical control errors for one", () => {
    const plan = expectExecutePlan(buildCliPlan(["sync", "status"]));
    const formatRelay = (
      skipReason: string | null,
      relayEndToEndFailure: string | null = null,
    ) => formatOutput({
      mode: "brain",
      role: "brain",
      runtimeRole: "host",
      runtimeName: "Studio",
      connectedPeers: [],
      routeHealth: {
        listener: { listenerBound: true, loopbackAdeValidated: true, port: 8787, reason: null },
        tailscale: { enabled: false, tailscaleReachable: false, reason: null },
        relay: {
          enabled: true,
          relayControlConnected: true,
          relayBridgeValidated: true,
          skipReason,
          lastControlError: "Relay control closed (1012): historical restart",
          relayEndToEndVerifiedAt: relayEndToEndFailure ? null : new Date().toISOString(),
          relayEndToEndFailure,
          relayEndToEndRoundTripMs: relayEndToEndFailure ? null : 21,
        },
        accountDirectory: {
          state: "published",
          skipReason: null,
          reachableEndpointCount: 1,
        },
      },
    }, { text: true } as any, inferFormatter(plan));

    const blocked = formatRelay("injected relay pipe open failure");
    expect(blocked).toMatch(/relay\s+injected relay pipe open failure/);

    const recovered = formatRelay(null);
    expect(recovered).toMatch(/relay\s+reachable/);
    expect(recovered).toContain("Relay control closed (1012): historical restart");

    const failed = formatRelay(null, "Relay self-probe closed before ready (4501): host offline.");
    expect(failed).toMatch(
      /relay end-to-end\s+FAILED: Relay self-probe closed before ready \(4501\): host offline\./,
    );
  });

  it("formats sync web pairing info from sync status", () => {
    const plan = expectExecutePlan(buildCliPlan(["sync", "web"]));
    const connection = {
      mode: "runtime-socket" as const,
      projectRoot: "/tmp/project",
      workspaceRoot: "/tmp/project",
      socketPath: "/tmp/ade.sock",
      request: async () => null,
      close: () => {},
    };
    const result = summarizeExecution({
      plan,
      connection,
      values: {
        result: {
          pairingPin: "123456",
          pairingPinConfigured: true,
          localDevice: { name: "Fallback Machine" },
          pairingConnectInfo: {
            hostIdentity: {
              deviceId: "device-1",
              siteId: "site-1",
              name: "Arul's Mac Studio",
              platform: "macOS",
              deviceType: "desktop",
            },
            port: 8787,
            addressCandidates: [{ host: "10.0.0.2", kind: "lan" }],
          },
        },
      },
    });

    expect(result).toMatchObject({
      pairingUrl: expect.stringContaining("https://app.ade-app.dev/pair#"),
      code: "123456",
      pinConfigured: true,
      machineName: "Arul's Mac Studio",
      relayEnabled: false,
    });
    expect(formatOutput(result, { text: true } as any, inferFormatter(plan)))
      .toContain("  Code   123456");
  });

  it("formats sync web pairing info when the configured PIN is hidden", () => {
    const plan = expectExecutePlan(buildCliPlan(["sync", "web"]));
    const connection = {
      mode: "runtime-socket" as const,
      projectRoot: "/tmp/project",
      workspaceRoot: "/tmp/project",
      socketPath: "/tmp/ade.sock",
      request: async () => null,
      close: () => {},
    };
    const result = summarizeExecution({
      plan,
      connection,
      values: {
        result: {
          pairingPin: null,
          pairingPinConfigured: true,
          localDevice: { name: "Fallback Machine" },
          pairingConnectInfo: {
            hostIdentity: {
              deviceId: "device-1",
              siteId: "site-1",
              name: "Arul's Mac Studio",
              platform: "macOS",
              deviceType: "desktop",
            },
            port: 8787,
            addressCandidates: [{ host: "10.0.0.2", kind: "lan" }],
          },
        },
      },
    });

    expect(result).toMatchObject({
      code: null,
      pinConfigured: true,
    });
    const output = formatOutput(result, { text: true } as any, inferFormatter(plan));
    expect(output).toContain("  Code   (PIN configured but hidden after runtime restart)");
    expect(output).toContain("  Known  Use the existing code if you already know it.");
    expect(output).toContain("  New    daex brain pin generate");
    expect(output).toContain("  Set    daex brain pin set <6-digit-code>");
    expect(output).toContain(
      "Open the link and enter the existing code if you know it. " +
        "Generate or set a new code only if you need DAEX to display or copy one.",
    );
    expect(output).not.toContain("no PIN set");
  });

  it("says the pairing code in words for both shapes brain pin returns", () => {
    const getPlan = expectExecutePlan(buildCliPlan(["brain", "pin", "get"]));
    expect(inferFormatter(getPlan)).toBe("sync-pin");
    expect(formatOutput({ pin: "123456" }, { text: true } as any, inferFormatter(getPlan)))
      .toContain("Pairing code 123456");
    expect(formatOutput({ pin: null }, { text: true } as any, inferFormatter(getPlan)))
      .toContain("No pairing code is set — run: daex brain pin generate");

    // generate/set/clear answer with the whole snapshot, not { pin }.
    const generatePlan = expectExecutePlan(buildCliPlan(["brain", "pin", "generate"]));
    expect(
      formatOutput(
        { pairingPin: "654321", pairingPinConfigured: true, pairingConnectInfo: { port: 8787 } },
        { text: true } as any,
        inferFormatter(generatePlan),
      ),
    ).toContain("Pairing code 654321");
    expect(
      formatOutput(
        { pairingPin: null, pairingPinConfigured: true, pairingConnectInfo: { port: 8787 } },
        { text: true } as any,
        inferFormatter(generatePlan),
      ),
    ).toContain("DAEX cannot show it");
    const clearPlan = expectExecutePlan(buildCliPlan(["brain", "pin", "clear"]));
    expect(
      formatOutput(
        { pairingPin: null, pairingPinConfigured: false, pairingConnectInfo: { port: 8787 } },
        { text: true } as any,
        inferFormatter(clearPlan),
      ),
    ).toContain("No pairing code is set — run: daex brain pin generate");
  });

  it("reports pairing state in sync status --text for a machine with no project", () => {
    const plan = expectExecutePlan(buildCliPlan(["sync", "status"]));
    const projectless = {
      mode: "standalone",
      role: "brain",
      runtimeRole: "host",
      runtimeName: null,
      connectedPeers: [],
      pairingPin: null,
      pairingPinConfigured: false,
      pairingConnectInfo: { port: 8801 },
      routeHealth: {
        listener: { listenerBound: true, loopbackAdeValidated: true, port: 8801 },
        tailscale: { enabled: false },
        relay: {},
        accountDirectory: { state: "ok" },
      },
      survivableStateText: "This machine hosts phone sync without an open project.",
      blockingStateText: "Register or open a project to sync its chats, lanes, and terminals.",
    };
    const output = formatOutput(projectless, { text: true } as any, inferFormatter(plan));
    expect(output).toContain("mode");
    expect(output).toContain("standalone");
    expect(output).toContain("pairing code");
    expect(output).toContain("not set — run: daex brain pin generate");
    expect(output).toContain("This machine hosts phone sync without an open project.");

    const paired = formatOutput(
      { ...projectless, pairingPin: "246810", pairingPinConfigured: true },
      { text: true } as any,
      inferFormatter(plan),
    );
    expect(paired).toContain("246810");
  });

  it("names an empty paired-device list instead of printing []", () => {
    const plan = expectExecutePlan(buildCliPlan(["sync", "devices"]));
    expect(inferFormatter(plan)).toBe("sync-devices");
    expect(formatOutput([], { text: true } as any, inferFormatter(plan)))
      .toContain("No paired devices yet — run: daex brain pin generate");
    expect(
      formatOutput(
        [{ name: "Arul's iPhone", deviceType: "phone", platform: "iOS", lastSeenAt: "2026-08-06T00:00:00.000Z" }],
        { text: true } as any,
        inferFormatter(plan),
      ),
    ).toContain("Arul's iPhone");
  });

  it("surfaces a prior install that did not land in update status --text", () => {
    const plan = expectExecutePlan(buildCliPlan(["update", "status"]));
    expect(inferFormatter(plan)).toBe("update-status");

    const output = formatOutput(
      {
        status: "ready",
        currentVersion: "1.2.37",
        latestKnownVersion: "1.2.38",
        version: "1.2.38",
        progressPercent: null,
        bytesPerSecond: null,
        transferredBytes: null,
        totalBytes: null,
        releaseNotesUrl: null,
        error: null,
        errorDetails: null,
        recentlyInstalled: null,
        parked: null,
        lastInstallFailed: { targetVersion: "1.2.38", attempt: 2 },
        autoApplyPending: null,
        autoApplySuppressedUntil: null,
        lastCheckedAt: Date.UTC(2026, 8, 30, 12),
        checkFailure: { kind: "network", at: Date.UTC(2026, 8, 30, 11) },
      },
      { text: true } as any,
      inferFormatter(plan),
    );

    expect(output).toContain("status");
    expect(output).toContain("1.2.38 did not land");
    expect(output).toContain("attempt 2");
    expect(output).toContain("daex update install");
    expect(output).toContain("last checked");
    expect(output).toContain("2026-09-30T12:00:00.000Z");
    expect(output).toContain("check failed");
    expect(output).toContain("network at 2026-09-30T11:00:00.000Z");
  });

  it("renders progress and omits the install-failure row for a clean update snapshot", () => {
    const plan = expectExecutePlan(buildCliPlan(["update", "status"]));
    const output = formatOutput(
      {
        status: "downloading",
        currentVersion: "1.2.37",
        latestKnownVersion: "1.2.38",
        version: "1.2.38",
        progressPercent: 42.4,
        bytesPerSecond: 1_048_576,
        transferredBytes: 1_048_576,
        totalBytes: 4_194_304,
        releaseNotesUrl: null,
        error: null,
        errorDetails: null,
        recentlyInstalled: null,
        parked: null,
        lastInstallFailed: null,
        autoApplyPending: null,
        autoApplySuppressedUntil: null,
      },
      { text: true } as any,
      inferFormatter(plan),
    );

    expect(output).toContain("42% · 1 MB of 4 MB · 1 MB/s");
    expect(output).not.toContain("last install failed");
  });

  it("applies sync web clipboard and open flags only when a link exists", () => {
    const options = {
      ...baseResolveOpts(),
      projectRoot: null,
      workspaceRoot: null,
      text: true,
    };
    const plan = expectExecutePlan(buildCliPlan(["sync", "web", "--open"]));
    const pairing = {
      pairingUrl: "https://app.ade-app.dev/pair#payload",
      code: "123456",
      pinConfigured: true,
      machineName: "Arul's Mac Studio",
      relayEnabled: false,
    };
    const calls: string[] = [];

    const effects = applySyncWebPairingFlags(plan, options, pairing, {
      copy: (url) => {
        calls.push(`copy:${url}`);
        return true;
      },
      open: (url) => {
        calls.push(`open:${url}`);
        return { failed: false, message: "" };
      },
    });

    expect(effects).toEqual({
      outputSuffix: "\n(copied to clipboard)",
      exitCode: null,
    });
    expect(calls).toEqual([
      "copy:https://app.ade-app.dev/pair#payload",
      "open:https://app.ade-app.dev/pair#payload",
    ]);

    const noLinkEffects = applySyncWebPairingFlags(
      plan,
      options,
      { ...pairing, pairingUrl: null },
      {
        copy: () => {
          throw new Error("should not copy");
        },
        open: () => {
          throw new Error("should not open");
        },
      },
    );
    expect(noLinkEffects).toEqual({ outputSuffix: "", exitCode: null });
  });

  it("does not copy sync web pairing links for JSON output or --no-clipboard", () => {
    const pairing = {
      pairingUrl: "https://app.ade-app.dev/pair#payload",
      code: "123456",
      pinConfigured: true,
      machineName: "Arul's Mac Studio",
      relayEnabled: false,
    };
    const baseOptions = {
      ...baseResolveOpts(),
      projectRoot: null,
      workspaceRoot: null,
    };
    const jsonPlan = expectExecutePlan(buildCliPlan(["sync", "web"]));
    let copied = false;
    const jsonEffects = applySyncWebPairingFlags(
      jsonPlan,
      { ...baseOptions, text: false },
      pairing,
      {
        copy: () => {
          copied = true;
          return true;
        },
      },
    );
    expect(jsonEffects).toEqual({ outputSuffix: "", exitCode: null });
    expect(copied).toBe(false);

    const noClipboardPlan = expectExecutePlan(
      buildCliPlan(["sync", "web", "--no-clipboard"]),
    );
    const noClipboardEffects = applySyncWebPairingFlags(
      noClipboardPlan,
      { ...baseOptions, text: true },
      pairing,
      {
        copy: () => {
          copied = true;
          return true;
        },
      },
    );
    expect(noClipboardEffects).toEqual({ outputSuffix: "", exitCode: null });
  });

  it("prints a sync web no-address message cleanly", () => {
    const plan = expectExecutePlan(buildCliPlan(["sync", "web"]));
    const result = summarizeExecution({
      plan,
      connection: {
        mode: "runtime-socket" as const,
        projectRoot: "/tmp/project",
        workspaceRoot: "/tmp/project",
        socketPath: "/tmp/ade.sock",
        request: async () => null,
        close: () => {},
      },
      values: {
        result: {
          pairingPin: null,
          pairingPinConfigured: false,
          localDevice: { name: "Fallback Machine" },
          pairingConnectInfo: null,
        },
      },
    });

    expect(formatOutput(result, { text: true } as any, inferFormatter(plan)))
      .toBe("No machine addresses are published yet — is the sync host running? (daex sync status)\n");
  });

  it("removes the sync relay command and keeps security commands", () => {
    expect(() => buildCliPlan(["sync", "relay"])).toThrow(
      "Unknown sync command 'relay'",
    );
    expect(expectExecutePlan(buildCliPlan(["sync", "security"])).steps).toEqual([
      { key: "result", method: "sync.getRequireDpop" },
    ]);
    expect(
      expectExecutePlan(
        buildCliPlan(["sync", "security", "require-dpop", "on"]),
      ).steps,
    ).toEqual([
      {
        key: "result",
        method: "sync.setRequireDpop",
        params: { requireDpop: true },
      },
    ]);
    expect(
      expectExecutePlan(
        buildCliPlan(["sync", "security", "require-dpop", "off"]),
      ).steps,
    ).toEqual([
      {
        key: "result",
        method: "sync.setRequireDpop",
        params: { requireDpop: false },
      },
    ]);
    expect(() =>
      buildCliPlan(["sync", "security", "require-dpop", "maybe"]),
    ).toThrow(/on or off/);
  });

  it("preserves command-local value flags that overlap global flags", () => {
    const parsed = parseCliArgs([
      "files",
      "write",
      "src/index.ts",
      "--text",
      "hello",
    ]);
    expect(parsed.options.text).toBe(false);
    expect(parsed.command).toEqual([
      "files",
      "write",
      "src/index.ts",
      "--text",
      "hello",
    ]);

    // `files` defaults its workspace to the shell's lane; this case has none.
    const plan = withEnv({ ADE_LANE_ID: undefined }, () => buildCliPlan(parsed.command));
    const executePlan = expectExecutePlan(plan);

    expect(executePlan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "file",
        action: "writeWorkspaceText",
        args: {
          path: "src/index.ts",
          text: "hello",
        },
      },
    });

    const typed = parseCliArgs([
      "ios-sim",
      "type",
      "--value",
      "hello",
      "--text",
    ]);
    expect(typed.options.text).toBe(true);
    expect(typed.command).toEqual(["ios-sim", "type", "--value", "hello"]);
  });

  it("builds a generic ADE action invocation", () => {
    const plan = buildCliPlan([
      "actions",
      "run",
      "git.stageFile",
      "--arg",
      "laneId=lane-1",
      "--arg",
      "path=src/index.ts",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;

    expect(plan.steps).toEqual([
      {
        key: "result",
        method: "ade/actions/call",
        params: {
          name: "run_ade_action",
          arguments: {
            domain: "git",
            action: "stageFile",
            args: {
              laneId: "lane-1",
              path: "src/index.ts",
            },
          },
        },
        unwrapToolResult: true,
      },
    ]);
  });

  it("builds typed storage commands and renders the snapshot as text", () => {
    const snapshotPlan = expectExecutePlan(buildCliPlan(["storage", "snapshot"]));
    expect(inferFormatter(snapshotPlan)).toBe("storage-snapshot");
    expect(snapshotPlan.steps).toEqual([
      {
        key: "result",
        method: "ade/actions/call",
        params: {
          name: "run_ade_action",
          arguments: { domain: "storage", action: "getSnapshot", args: {} },
        },
        unwrapToolResult: true,
      },
    ]);

    const refreshPlan = expectExecutePlan(
      buildCliPlan(["storage", "snapshot", "--refresh"]),
    );
    expect(refreshPlan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "storage",
        action: "getSnapshot",
        args: { forceRefresh: true },
      },
    });

    const compressPlan = expectExecutePlan(buildCliPlan(["storage", "compress"]));
    expect(inferFormatter(compressPlan)).toBe("storage-compress");
    expect(compressPlan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "storage", action: "compressNow", args: {} },
    });

    const maintenancePlan = expectExecutePlan(
      buildCliPlan(["storage", "maintenance"]),
    );
    expect(inferFormatter(maintenancePlan)).toBe("storage-maintenance");
    expect(maintenancePlan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "storage", action: "runMaintenanceNow", args: {} },
    });

    expect(
      expectExecutePlan(buildCliPlan(["storage", "actions"])).steps[0]?.params,
    ).toEqual({ name: "list_ade_actions", arguments: { domain: "storage" } });

    expect(
      expectExecutePlan(buildCliPlan([
        "storage",
        "action",
        "cleanupPreview",
        "--input-json",
        '{"targets":["cache"]}',
      ]))
        .steps[0]?.params,
    ).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "storage",
        action: "cleanupPreview",
        args: { targets: ["cache"] },
      },
    });

    expect(() => buildCliPlan(["storage", "bogus"])).toThrow(/storage supports/);

    const snapshotText = formatOutput(
      {
        generatedAt: "2026-07-12T00:00:00.000Z",
        projectRoot: "/repo",
        volume: { freeBytes: 5 * 1024 ** 3, totalBytes: 100 * 1024 ** 3 },
        totalAdeBytes: 2 * 1024 ** 3,
        categories: [
          {
            id: "chats_history",
            bytes: 1.5 * 1024 ** 3,
            fileCount: 12,
            safety: "compressible",
            compressibleBytes: 1024 ** 3,
          },
          { id: "caches", bytes: 512 * 1024 ** 2, fileCount: 3, safety: "safe_to_remove" },
        ],
        scanDurationMs: 5,
        truncated: false,
      },
      { text: true } as never,
      inferFormatter(snapshotPlan),
    );
    expect(snapshotText).toContain("DAEX storage");
    expect(snapshotText).toContain("GB free of");
    expect(snapshotText).toContain("chats_history");

    const maintenanceText = formatOutput(
      {
        startedAt: "2026-07-12T00:00:00.000Z",
        finishedAt: "2026-07-12T00:00:01.000Z",
        trigger: "manual",
        reclaimedBytes: 3 * 1024 ** 2,
        dbSizeBytes: 45 * 1024 ** 2,
        actions: [
          {
            ledgerId: "automation_ingress_events",
            kind: "prune",
            itemsAffected: 120,
            bytesReclaimed: 2 * 1024 ** 2,
          },
          {
            ledgerId: "pull_request_snapshots",
            kind: "vacuum",
            itemsAffected: 0,
            bytesReclaimed: 0,
            skippedReason: "not due",
          },
        ],
      },
      { text: true } as never,
      inferFormatter(maintenancePlan),
    );
    expect(maintenanceText).toContain("DAEX storage maintenance");
    expect(maintenanceText).toContain("manual");
    expect(maintenanceText).toContain("automation_ingress_events");
    expect(maintenanceText).toContain("skipped: not due");
  });

  it("ade session show reports what a session is DOING, not just its columns", () => {
    // `runtime state` alone reads `idle` for a chat holding a warm agent
    // process and two background jobs open — the state people were dropping to
    // `ps` to diagnose. The words come from the shared presentation module, so
    // this also pins that the CLI has not grown its own vocabulary.
    const now = Date.now();
    const text = formatOutput(
      {
        sessionId: "chat-1",
        title: "Reap stale runtimes",
        laneId: "lane-1",
        status: "running",
        runtimeState: "idle",
        toolType: "claude-chat",
        startedAt: new Date(now - 3 * 60 * 60_000).toISOString(),
        lastActivityAt: new Date(now - 3_000).toISOString(),
        backgroundWorkSince: new Date(now - 2 * 60 * 60_000).toISOString(),
        activeBackgroundTaskCount: 2,
        backgroundWork: { workingCount: 1, monitoringCount: 1 },
        runtimeProcesses: [{ pid: 59213, startedAt: new Date(now - 2 * 60 * 60_000).toISOString() }],
      },
      { ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true },
      "session-lifecycle",
    );
    // Elapsed counts from when the work started, not from the last frame the
    // provider happened to emit three seconds ago.
    expect(text).toMatch(/^status\s+Background work \u00d72 2h$/mu);
    expect(text).toContain("pid 59213 (2h)");

    const activityText = formatOutput(
      {
        sessionId: "chat-1",
        status: "running",
        runtimeState: "running",
        toolType: "claude-chat",
        currentTurnStartedAt: new Date(now - 60_000).toISOString(),
        lastActivityAt: new Date(now - 1_000).toISOString(),
        activityStatus: {
          value: "testing",
          source: "agent",
          updatedAt: new Date(now - 30_000).toISOString(),
        },
      },
      { ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true },
      "session-lifecycle",
    );
    expect(activityText).toMatch(/^status\s+Testing\b/mu);
    expect(activityText).not.toMatch(/^status\s+Working\b/mu);
  });

  it("ade session show mutation acks carry no activity lines", () => {
    // The same formatter renders snooze/wake acks, which have none of these
    // fields. Every added line must disappear rather than render empty.
    const text = formatOutput(
      { sessionId: "chat-1", snoozedUntil: new Date(Date.now() + 3_600_000).toISOString(), ok: true },
      { ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true },
      "session-lifecycle",
    );
    expect(text).not.toMatch(/^agent processes\s/mu);
    expect(text).not.toMatch(/^status\s/mu);
  });

  it("formats external session action results as text", () => {
    const plan = expectExecutePlan(buildCliPlan([
      "actions",
      "run",
      "external-sessions.list",
      "--arg",
      "limit=1",
    ]));

    const formatter = inferFormatter(plan);
    expect(formatter).toBe("external-sessions");

    const listText = formatOutput(
      [
        {
          provider: "codex",
          id: "thread-1",
          cwd: "/repo",
          title: "Investigate flaky test",
          alreadyImported: false,
          possiblyActive: true,
        },
      ],
      { ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true },
      formatter,
    );
    expect(listText).toContain("provider");
    expect(listText).toContain("codex");
    expect(listText).toContain("active");
    expect(listText).toContain("Investigate flaky test");

    const importText = formatOutput(
      { kind: "cli", sessionId: "terminal-1", ptyId: "pty-1", laneId: "lane-1" },
      { ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true },
      formatter,
    );
    expect(importText).toContain("DAEX external session import");
    expect(importText).toContain("terminal-1");
    expect(importText).toContain("pty-1");
  });

  it("builds typed ADE secret commands", () => {
    const list = expectExecutePlan(buildCliPlan(["secrets", "list"]));
    expect(list.formatter).toBe("project-secrets");
    expect(list.steps).toEqual([
      {
        key: "result",
        method: "ade/actions/call",
        params: {
          name: "run_ade_action",
          arguments: {
            domain: "project_secret",
            action: "list",
            args: {},
          },
        },
        unwrapToolResult: true,
      },
    ]);

    const get = expectExecutePlan(buildCliPlan(["secret", "get", "STRIPE_API_KEY"]));
    expect(get.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "project_secret",
        action: "get",
        args: { name: "STRIPE_API_KEY" },
      },
    });

    const set = expectExecutePlan(buildCliPlan(["secrets", "set", "TOKEN", "--value", "abc123"]));
    expect(set.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "project_secret",
        action: "set",
        args: { name: "TOKEN", value: "abc123" },
      },
    });

    const deviceSet = expectExecutePlan(
      buildCliPlan(["secrets", "set", "TOKEN", "--value", "abc123", "--storage", "device"]),
    );
    expect(deviceSet.steps[0]?.params).toMatchObject({
      name: "run_ade_action",
      arguments: {
        domain: "project_secret",
        action: "set",
        args: { name: "TOKEN", value: "abc123", storage: "device" },
      },
    });
    const accountSet = expectExecutePlan(
      buildCliPlan(["secrets", "set", "TOKEN", "--value", "abc123", "--storage", "account"]),
    );
    expect(accountSet.steps[0]?.params).toMatchObject({
      name: "run_ade_action",
      arguments: {
        domain: "project_secret",
        action: "set",
        args: { name: "TOKEN", value: "abc123", storage: "account" },
      },
    });
    expect(() => buildCliPlan(["secrets", "set", "TOKEN", "--value", "abc123", "--storage", "laptop"]))
      .toThrow("--storage must be account or device.");

    const listText = formatOutput(
      {
        secrets: [
          { name: "ACCOUNT_TOKEN", valueLength: 8, storage: "account", updatedAt: "2026-09-17T12:00:00.000Z" },
          { name: "LOCAL_TOKEN", valueLength: 5, storage: "device", updatedAt: "2026-09-17T12:01:00.000Z" },
        ],
        storage: { path: "Passwords & Secrets", encrypted: true, scope: "project" },
      },
      { ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true },
      "project-secrets",
    );
    // Each row says where the secret lives: synced, or this computer only.
    expect(listText.split("\n").find((line) => line.startsWith("ACCOUNT_TOKEN"))).toContain("every computer");
    expect(listText.split("\n").find((line) => line.startsWith("LOCAL_TOKEN"))).toContain("this computer");

    const remove = expectExecutePlan(buildCliPlan(["secrets", "rm", "TOKEN"]));
    expect(remove.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "project_secret",
        action: "delete",
        args: { name: "TOKEN", confirmName: "TOKEN" },
      },
    });
  });

  it("builds typed ADE search commands", () => {
    const query = expectExecutePlan(
      buildCliPlan([
        "search",
        "login redirect",
        "--kind",
        "chat,terminal",
        "--lane",
        "fix-login",
        "--limit",
        "5",
        "--cursor",
        "abc",
      ]),
    );
    expect(query.formatter).toBe("search-results");
    expect(query.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "search",
        action: "query",
        args: {
          query: "login redirect",
          kinds: ["chat", "terminal"],
          laneId: "fix-login",
          limit: 5,
          cursor: "abc",
        },
      },
    });
    // Query invocations exit nonzero when nothing matches, zero otherwise.
    expect(query.exitCodeFromResult?.({ results: [] })).toBe(1);
    expect(query.exitCodeFromResult?.({ results: [{ id: "chat:1" }] })).toBe(0);

    const boundedCoverage = formatOutput({
      results: [],
      totalByKind: {},
      nextCursor: null,
      projectsSearched: 2,
      projectsUnavailable: ["Unavailable project"],
      resultsTruncated: true,
    }, {
      ...baseResolveOpts(),
      projectRoot: "/tmp/project",
      workspaceRoot: "/tmp/project",
      text: true,
    }, "search-results");
    expect(boundedCoverage).toContain("(no results)");
    expect(boundedCoverage).toContain("coverage: 2 projects searched");
    expect(boundedCoverage).toContain("unavailable projects: Unavailable project");
    expect(boundedCoverage).toContain("bounded: a project has more than 200 matches");

    // Bare query omits optional args entirely.
    const bare = expectExecutePlan(buildCliPlan(["search", "just words"]));
    expect(bare.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "search",
        action: "query",
        args: { query: "just words" },
      },
    });

    // Unknown kinds are a usage error (exit 2), not a silent pass-through.
    expect(() => buildCliPlan(["search", "q", "--kind", "chat,bogus"])).toThrow(
      /Unknown search kind/,
    );

    // `--query <text>` names the query; its value is not read as a positional.
    for (const flag of ["--query", "-q"]) {
      expect(expectExecutePlan(buildCliPlan(["search", flag, "login redirect", "--kind", "chat"])).steps[0]?.params)
        .toMatchObject({ arguments: { args: { query: "login redirect", kinds: ["chat"] } } });
    }
    // An option search does not know is refused, never dropped: a `--socket`
    // written after the command used to send the search to the default brain.
    expect(() => buildCliPlan(["search", "q", "--socket", "/tmp/test.sock"])).toThrow(/goes before the command/);
    expect(() => buildCliPlan(["search", "--query", "--socket", "/tmp/test.sock"])).toThrow(/goes before the command/);
    expect(() => buildCliPlan(["search", "q", "--bogus"])).toThrow(/Unknown search option: --bogus/);

    // A missing query is a usage error, but --status / --rebuild are not queries.
    expect(() => buildCliPlan(["search"])).toThrow(/requires a query/);
    const status = expectExecutePlan(buildCliPlan(["search", "--status"]));
    expect(status.formatter).toBe("search-status");
    expect(status.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "search", action: "indexStatus", args: {} },
    });
    const rebuild = expectExecutePlan(buildCliPlan(["search", "--rebuild"]));
    expect(rebuild.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "search", action: "rebuildIndex", args: {} },
    });
  });

  it("builds PR transcript gist settings commands", () => {
    const enable = buildCliPlan(["settings", "pr-transcript-gists", "enable"]);
    expect(enable.kind).toBe("execute");
    if (enable.kind !== "execute") return;
    expect(enable.label).toBe("enable PR chat transcripts");
    // Only the user may change it, so the user's terminal asserts the operator role
    // (an agent's shell is clamped back to agent by the brain).
    expect(enable.connectRole).toBe("cto");
    expect(enable.steps).toEqual([
      {
        key: "result",
        method: "ade/actions/call",
        params: {
          name: "run_ade_action",
          arguments: {
            domain: "project_config",
            action: "setPrTranscriptGists",
            args: { enabled: true },
          },
        },
        unwrapToolResult: true,
      },
    ]);

    const disable = buildCliPlan(["config", "gist-transcripts", "off"]);
    expect(disable.kind).toBe("execute");
    if (disable.kind !== "execute") return;
    expect(disable.steps[0]).toEqual(expect.objectContaining({
      params: expect.objectContaining({
        arguments: expect.objectContaining({
          domain: "project_config",
          action: "setPrTranscriptGists",
          args: { enabled: false },
        }),
      }),
    }));

    const status = buildCliPlan(["settings", "transcript-gists", "status"]);
    expect(status.kind).toBe("execute");
    if (status.kind !== "execute") return;
    expect(status.steps[0]).toEqual(expect.objectContaining({
      params: expect.objectContaining({
        arguments: expect.objectContaining({
          domain: "project_config",
          action: "get",
        }),
      }),
    }));
  });

  it("builds a diff patch invocation with an explicit path flag", () => {
    const parsed = parseCliArgs([
      "diff",
      "patch",
      "--lane",
      "main",
      "--path",
      "file.txt",
      "--text",
    ]);
    expect(parsed.options.text).toBe(true);

    const plan = buildCliPlan(parsed.command);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;

    expect(plan).toEqual({
      kind: "execute",
      label: "diff patch",
      steps: [
        {
          key: "result",
          method: "ade/actions/call",
          params: {
            name: "run_ade_action",
            arguments: {
              domain: "diff",
              action: "getFilePatch",
              args: {
                filePath: "file.txt",
                mode: "unstaged",
                compareRef: null,
                compareTo: null,
                laneId: "main",
              },
            },
          },
          unwrapToolResult: true,
        },
      ],
    });
  });

  it("builds nested generic ADE action args", () => {
    const plan = buildCliPlan([
      "actions",
      "run",
      "git.status",
      "--arg",
      "filters.clean=false",
      "--arg-json",
      'metadata.tags=["review"]',
    ]);
    const executePlan = expectExecutePlan(plan);

    expect(executePlan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "git",
        action: "status",
        args: {
          filters: {
            clean: false,
          },
          metadata: {
            tags: ["review"],
          },
        },
      },
    });
  });

  it("builds documented generic ADE action JSON shapes", () => {
    const objectCall = buildCliPlan([
      "actions",
      "run",
      "git.push",
      "--input-json",
      '{"laneId":"lane-1","setUpstream":true}',
    ]);
    expect(objectCall.kind).toBe("execute");
    if (objectCall.kind !== "execute") return;
    expect(objectCall.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "git",
        action: "push",
        args: {
          laneId: "lane-1",
          setUpstream: true,
        },
      },
    });

    const argsListCall = buildCliPlan([
      "actions",
      "run",
      "pr.submitReview",
      "--args-list-json",
      '["pr-1",{"event":"APPROVE"}]',
    ]);
    expect(argsListCall.kind).toBe("execute");
    if (argsListCall.kind !== "execute") return;
    expect(argsListCall.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "pr",
        action: "submitReview",
        argsList: ["pr-1", { event: "APPROVE" }],
      },
    });

    const scalarCall = buildCliPlan([
      "actions",
      "run",
      "git.getConflictState",
      "--scalar",
      "lane-1",
    ]);
    expect(scalarCall.kind).toBe("execute");
    if (scalarCall.kind !== "execute") return;
    expect(scalarCall.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "git",
        action: "getConflictState",
        arg: "lane-1",
      },
    });
  });







  it("reads wait state from run graphs with a nested visual graph", () => {
    const waitState = graphWaitState({
      domain: "graph_state",
      action: "getRunGraph",
      result: {
        graph: {
          run: { id: "run-1", status: "succeeded" },
          steps: [{ id: "step-1", status: "succeeded" }],
          attempts: [{ id: "attempt-1", status: "completed" }],
          graph: { nodes: [], edges: [] },
        },
      },
    });

    expect(waitState).toEqual({ status: "succeeded", activeCount: 0 });
  });



  it("rejects invalid JSON action shapes before execution", () => {
    expect(() =>
      buildCliPlan(["actions", "run", "git.push", "--input-json", "[1,2]"]),
    ).toThrow(/--input-json must be a JSON object/);
    expect(() =>
      buildCliPlan([
        "actions",
        "run",
        "git.push",
        "--args-list-json",
        '{"laneId":"lane-1"}',
      ]),
    ).toThrow(/--args-list-json must be a JSON array/);
    expect(() =>
      buildCliPlan([
        "actions",
        "run",
        "account.pollDeviceLogin",
        "--args-list-json",
        '["device-session","unexpected"]',
      ]),
    ).toThrow(/account actions accept object input/);
  });

  it("gives a Pi sign-in the daemon's own transport budget instead of the CLI default", () => {
    // ai.piLoginStart blocks on a human finishing Pi's OAuth/device-code flow.
    // The default 10-minute request budget expires inside that window, so the
    // plan has to carry the shared long-running floor or the CLI reports a
    // timeout for a sign-in the daemon is still legitimately running.
    const login = expectExecutePlan(
      buildCliPlan(["actions", "run", "ai.piLoginStart", "--arg", "providerId=anthropic"]),
    );
    expect(login.minTimeoutMs).toBe(PI_LOGIN_IPC_TIMEOUT_MS);
    expect(login.minTimeoutMs!).toBeGreaterThan(parseCliArgs([]).options.timeoutMs);

    // Everything else keeps the default budget; the floor is table-driven, not
    // a blanket raise.
    expect(
      expectExecutePlan(buildCliPlan(["actions", "run", "ai.piLoginProviders"])).minTimeoutMs,
    ).toBeUndefined();
    expect(
      expectExecutePlan(buildCliPlan(["actions", "run", "git.push", "--arg", "laneId=lane-1"]))
        .minTimeoutMs,
    ).toBeUndefined();
  });

  it("builds chat create with both model and modelId plus explicit reasoning and fast-mode args", () => {
    const plan = buildCliPlan([
      "chat",
      "create",
      "--lane",
      "lane-1",
      "--provider",
      "claude",
      "--model",
      "anthropic/claude-opus-4-8",
      "--permissions",
      "full-auto",
      "--reasoning-effort",
      "xhigh",
      "--no-fast",
      "--arg",
      "openInUi=true",
    ]);

    const executePlan = expectExecutePlan(plan);

    expect(executePlan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "createSession",
        args: {
          laneId: "lane-1",
          provider: "claude",
          model: "anthropic/claude-opus-4-8",
          modelId: "anthropic/claude-opus-4-8",
          permissionMode: "full-auto",
          // No `droidPermissionMode` key at all: an unset Droid tier is dropped
          // during the merged-arg normalisation rather than sent as a null the
          // runtime would have to re-interpret.
          title: null,
          surface: "work",
          fastMode: false,
          codexFastMode: false,
          reasoningEffort: "xhigh",
          openInUi: true,
        },
      },
    });
  });

  it("reads a chat's text from a file or stdin, keeping every line and dropping a BOM", () => {
    // Windows `ade.cmd` runs through cmd.exe, which ends the command at the
    // first line feed: a multi-line argument arrives cut to one line. A file
    // (or stdin) never passes through it, so the text arrives whole.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-text-file-"));
    const reportPath = path.join(dir, "report.md");
    const report = "\uFEFFFirst line\nSecond line\n\nA line with $(cygpath) and 'quotes'\n";
    fs.writeFileSync(reportPath, report, "utf8");
    // The text flags trim the edges; every line in between arrives whole, and
    // the BOM PowerShell 5 writes never becomes the first character.
    const expected = report.slice(1).trimEnd();

    const sent = buildCliPlan(["chat", "message", "session-1", "--kind", "auto", "--text-file", reportPath]);
    expect(sent.kind).toBe("execute");
    if (sent.kind !== "execute") return;
    expect(sent.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "messageSession",
        args: { sessionId: "session-1", text: expected },
      },
    });

    // The create path takes the same text through --prompt-file, and refuses
    // to guess when both forms are given.
    const created = expectExecutePlan(buildCliPlan([
      "chat",
      "create",
      "--lane",
      "lane-1",
      "--provider",
      "claude",
      "--model",
      "anthropic/claude-opus-4-8",
      "--prompt-file",
      reportPath,
    ]));
    expect(created.steps).toHaveLength(4);
    const sendParams = (created.steps[3]?.params as (v: Record<string, unknown>) => Record<string, unknown>)({
      session: { domain: "chat", action: "createSession", result: { sessionId: "chat-new" } },
    });
    expect(sendParams).toMatchObject({ arguments: { args: { text: report.slice(1) } } });

    expect(() => buildCliPlan([
      "chat", "message", "session-1", "--text", "one", "--text-file", reportPath,
    ])).toThrow(/--text-file or --text, not both/);

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("chains chat create --prompt into a first chat send", () => {
    const plan = buildCliPlan([
      "chat",
      "create",
      "--lane",
      "lane-1",
      "--provider",
      "claude",
      "--model",
      "anthropic/claude-opus-4-8",
      "--prompt",
      "Fix the tests",
    ]);

    const executePlan = expectExecutePlan(plan);
    // session, the lane's chats for the shared-lane warning, the lane rows for
    // the main-checkout warnings, then the send.
    expect(executePlan.steps).toHaveLength(4);
    expect(executePlan.steps[0]?.key).toBe("session");
    expect(executePlan.steps[1]?.key).toBe("laneChats");
    expect(executePlan.steps[2]?.key).toBe("laneRows");

    const sendStep = executePlan.steps[3]!;
    const sendParams = (sendStep.params as (v: Record<string, unknown>) => Record<string, unknown>)({
      session: { domain: "chat", action: "createSession", result: { sessionId: "chat-new" } },
    });
    expect(sendParams).toMatchObject({
      arguments: {
        domain: "chat",
        action: "messageSession",
        args: {
          sessionId: "chat-new",
          text: "Fix the tests",
          kind: "auto",
        },
      },
    });
  });

  it.each([
    { name: "a multi-line file", content: "line one\nline two\n", extra: [] as string[], sent: "line one\nline two" },
    { name: "a BOM-prefixed file", content: "\uFEFFfrom powershell", extra: [] as string[], sent: "from powershell" },
    { name: "an empty file", content: "  \n", extra: [] as string[], error: /is empty/ },
    { name: "--prompt beside the file", content: "text", extra: ["--prompt", "other"], error: /not both/ },
    { name: "a text flag this command does not use", content: "text", extra: ["--note", "other"], error: /does not take --note/ },
  ])("ade new takes the first message from --prompt-file: $name", ({ content, extra, sent, error }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-new-prompt-file-"));
    try {
      const file = path.join(dir, "brief.md");
      fs.writeFileSync(file, content, "utf8");
      const argv = ["new", "chat", "--mode", "chat", "--lane", "lane-1", "--provider", "codex", "--model", "openai/gpt-5.6-sol", "--prompt-file", file, ...extra];
      if (error) {
        expect(() => buildCliPlan(argv)).toThrow(error);
        return;
      }
      const steps = expectExecutePlan(buildCliPlan(argv)).steps;
      const sendParams = (steps[steps.length - 1]?.params as (v: Record<string, unknown>) => Record<string, unknown>)({
        session: { domain: "chat", action: "createSession", result: { sessionId: "chat-new" } },
      });
      expect(sendParams).toMatchObject({
        arguments: { domain: "chat", action: "messageSession", args: { sessionId: "chat-new", text: sent } },
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("builds new chat mode with auto-created lane and kickoff prompt", () => {
    const plan = buildCliPlan([
      "new",
      "chat",
      "--mode",
      "chat",
      "--lane",
      "auto",
      "--lane-name",
      "fix-login",
      "--from",
      "origin/main",
      "--provider",
      "codex",
      "--model",
      "openai/gpt-5.5",
      "--reasoning-effort",
      "xhigh",
      "--permissions",
      "full-auto",
      "--no-fast",
      "--prompt",
      "Fix login",
      "--arg",
      "openInUi=true",
    ]);

    const executePlan = expectExecutePlan(plan);
    // The saved new-lane defaults, the lane, the session, then the kickoff.
    expect(executePlan.steps).toHaveLength(4);
    expect(executePlan.steps[0]?.params).toMatchObject({
      arguments: { domain: "lane", action: "getNewLaneDefaults" },
    });
    // `--from` replaces the saved start point; the saved `on` is kept.
    const laneParams = (executePlan.steps[1]?.params as (v: Record<string, unknown>) => Record<string, unknown>)({
      laneDefaults: { defaults: { start: { from: "primary", on: "uncommitted" } } },
    });
    expect(laneParams).toEqual({
      name: "create_lane",
      arguments: {
        name: "fix-login",
        start: { from: "branch", branch: "main", on: "uncommitted" },
      },
    });

    const createParams = (executePlan.steps[2]?.params as (v: Record<string, unknown>) => Record<string, unknown>)({
      lane: { id: "lane-new" },
    });
    expect(createParams).toMatchObject({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "createSession",
        args: {
          laneId: "lane-new",
          provider: "codex",
          model: "openai/gpt-5.5",
          modelId: "openai/gpt-5.5",
          reasoningEffort: "xhigh",
          permissionMode: "full-auto",
          fastMode: false,
          codexFastMode: false,
          openInUi: true,
        },
      },
    });

    const sendParams = (executePlan.steps[3]?.params as (v: Record<string, unknown>) => Record<string, unknown>)({
      session: { domain: "chat", action: "createSession", result: { sessionId: "chat-new" } },
    });
    expect(sendParams).toMatchObject({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "messageSession",
        args: {
          sessionId: "chat-new",
          text: "Fix login",
          kind: "auto",
        },
      },
    });
  });

  posixIt("keeps a mixed-version kickoff failure actionable after creating the chat", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-new-chat-kickoff-"));
    const socketPath = path.join(root, "ade.sock");
    const actions: string[] = [];
    const stop = await startHeadlessRpcSocketServer({
      socketPath,
      createHandler: () => (async (request: any) => {
        if (request.method === "ade/initialize") return {};
        if (request.method === "projects.add") return { ok: true };
        if (request.method === "ade/actions/call") {
          const action = request.params?.arguments?.action;
          actions.push(action);
          if (action === "createSession") {
            return {
              domain: "chat",
              action,
              result: { sessionId: "chat-new" },
            };
          }
          if (action === "messageSession") {
            throw new Error("Unsupported chat method: run_ade_action:chat.messageSession");
          }
        }
        throw new Error(`Unexpected method: ${request.method}`);
      }) as any,
    });

    try {
      await runCli([
        "--socket",
        socketPath,
        "new",
        "chat",
        "--mode",
        "chat",
        "--lane",
        "lane-1",
        "--provider",
        "codex",
        "--model",
        "openai/gpt-5.6-sol",
        "--prompt",
        "Fix login",
      ]);
      throw new Error("Expected the mixed-version kickoff to fail.");
    } catch (error) {
      expect(error).toMatchObject({
        message: "DAEX created chat chat-new, but the connected brain could not start its first turn.",
        details: {
          cause: expect.stringContaining("chat.messageSession"),
          sessionId: "chat-new",
          nextAction: expect.stringContaining("Update and restart DAEX"),
        },
      });
      expect((error as { details?: { nextAction?: string } }).details?.nextAction)
        .toContain("daex chat message chat-new --kind auto");
      expect(actions).toEqual(["createSession", "messageSession"]);
    } finally {
      stop?.();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("builds new chat CLI mode with the same launch controls", () => {
    const plan = buildCliPlan([
      "new",
      "chat",
      "--mode",
      "cli",
      "--lane",
      "lane-1",
      "--provider",
      "Codex",
      "--model",
      "openai/gpt-5.5",
      "--reasoning-effort",
      "xhigh",
      "--permissions",
      "full-auto",
      "--no-fast",
      "--prompt",
      "Fix the tests",
    ]);

    const executePlan = expectExecutePlan(plan);
    expect(executePlan.label).toBe("new chat cli");
    expect(executePlan.steps).toHaveLength(1);
    const launchParams = (executePlan.steps[0]?.params as (v: Record<string, unknown>) => Record<string, unknown>)({});
    expect(launchParams).toMatchObject({
      name: "start_cli_session",
      arguments: {
          laneId: "lane-1",
          provider: "codex",
        model: "openai/gpt-5.5",
        modelId: "openai/gpt-5.5",
        reasoningEffort: "xhigh",
        permissionMode: "full-auto",
        fastMode: false,
        codexFastMode: false,
        initialInput: "Fix the tests",
        cols: 120,
        rows: 36,
        tracked: true,
      },
    });
  });

  it("forwards explicit Droid autonomy through new chat CLI mode", () => {
    const plan = buildCliPlan([
      "new",
      "chat",
      "--mode",
      "cli",
      "--lane",
      "lane-1",
      "--provider",
      "droid",
      "--model",
      "droid-default",
      "--permissions",
      "default",
      "--droid-permission-mode",
      "agi",
      "--prompt",
      "Run the Droid child.",
    ]);

    const executePlan = expectExecutePlan(plan);
    const launchParams = (executePlan.steps[0]?.params as (v: Record<string, unknown>) => Record<string, unknown>)({});
    expect(launchParams).toMatchObject({
      name: "start_cli_session",
      arguments: {
        provider: "droid",
        permissionMode: "default",
        droidPermissionMode: "agi",
        initialInput: "Run the Droid child.",
      },
    });
  });

  it("rejects invalid Droid autonomy values on every chat planning surface", () => {
    const invalid = "not-a-droid-tier";
    const plans = [
      ["chat", "create", "--lane", "lane-1", "--provider", "droid", "--droid-permission-mode", invalid],
      ["chat", "create", "--personal", "--provider", "droid", "--model", "droid/model", "--droid-permission-mode", invalid],
      ["chat", "update", "personal-1", "--personal", "--droid-permission-mode", invalid],
      ["shell", "start-cli", "--lane", "lane-1", "--provider", "droid", "--droid-autonomy", invalid],
    ];

    for (const args of plans) {
      expect(() => buildCliPlan(args)).toThrow(/droidPermissionMode must be one of/);
    }
  });

  it.each([
    { flags: ["--no-report"], spawnKind: "peer" },
    { flags: ["--type", "peer"], spawnKind: "peer" },
    { flags: ["--type", "subagent"], spawnKind: "subagent" },
    { flags: [], spawnKind: "subagent" },
  ])("maps $flags on a new chat with a parent to spawnKind $spawnKind", ({ flags, spawnKind }) => {
    const plan = buildCliPlan([
      "new",
      "chat",
      "--mode",
      "chat",
      "--lane",
      "lane-1",
      "--provider",
      "codex",
      "--model",
      "openai/gpt-5.5",
      ...flags,
      "--parent",
      "parent-session-1",
    ]);
    const executePlan = expectExecutePlan(plan);
    const createParams = (executePlan.steps[0]?.params as (v: Record<string, unknown>) => Record<string, unknown>)({});
    expect(createParams).toMatchObject({
      arguments: {
        domain: "chat",
        action: "createSession",
        args: { spawnKind },
      },
    });
  });

  it("rejects an invalid --type and --no-report with --type subagent", () => {
    expect(() => buildCliPlan([
      "new", "chat", "--mode", "chat", "--lane", "lane-1",
      "--no-report", "--type", "subagent", "--parent", "parent-session-1",
    ])).toThrow(/--no-report cannot be combined with --type subagent/);

    expect(() => buildCliPlan([
      "new",
      "chat",
      "--mode",
      "chat",
      "--lane",
      "lane-1",
      "--type",
      "manager",
    ])).toThrow(/--type must be subagent\. Use --no-report/);
  });


  it("rejects unknown providers for new chat before launching", () => {
    expect(() =>
      buildCliPlan([
        "new",
        "chat",
        "--lane",
        "lane-1",
        "--provider",
        "mystery",
      ]),
    ).toThrow(/provider must be one of/);
  });

  it("rejects `shell` as a chat-create provider", () => {
    expect(() =>
      buildCliPlan([
        "chat",
        "create",
        "--lane",
        "lane-1",
        "--provider",
        "shell",
        "--print-config",
      ]),
    // Assert the rejection, not the exact provider roster: the roster grows
    // (muse, pi, qwen, …) and pinning its copy makes every addition edit here.
    ).toThrow(/provider must be one of/);
  });

  it.each([
    { surface: "chat create", args: ["chat", "create", "--lane", "lane-1", "--provider", "antigravity", "--model", "gemini-3-pro", "--print-config"] },
    { surface: "chat launch", args: ["chat", "launch", "prompt", "--provider", "antigravity", "--model", "gemini-3-pro", "--print-config"] },
    { surface: "terminal launch", args: ["shell", "create", "--lane", "lane-1", "--provider", "antigravity", "--model", "gemini-3-pro", "--print-config"] },
  ])("accepts Antigravity as a provider on $surface", ({ args }) => {
    expect(() => buildCliPlan(args)).not.toThrow();
  });

  it("accepts a mis-cased provider when starting a CLI session", () => {
    const plan = buildCliPlan([
      "shell",
      "create",
      "--lane",
      "lane-1",
      "--provider",
      "CODEX",
      "--model",
      "openai/gpt-5.6-sol",
    ]);
    const executePlan = expectExecutePlan(plan);
    expect(executePlan.steps[0]?.params).toMatchObject({
      name: "start_cli_session",
      arguments: { provider: "codex" },
    });
  });

  it("re-checks a provider that arrives via --arg against the --instance rule", () => {
    expect(() =>
      buildCliPlan([
        "chat",
        "create",
        "--lane",
        "lane-1",
        "--instance",
        "work",
        "--arg",
        "provider=cursor",
        "--print-config",
      ]),
    ).toThrow(/--instance names a Claude or Codex account/);
  });

  it("applies the same --arg provider re-check to ade new chat", () => {
    // Every launch builder merges `--arg`/`--input-json` over the flags, so the
    // account rule has to be re-run on all of them — not just `chat create`.
    expect(() =>
      buildCliPlan([
        "new",
        "chat",
        "--lane",
        "lane-1",
        "--arg",
        "provider=Cursor",
        "--instance",
        "work",
      ]),
    ).toThrow(/--instance names a Claude or Codex account/);
  });

  it("re-checks Droid autonomy against a provider that arrives via --arg", () => {
    // `--arg provider=` wins the merge, so checking the flag's provider would
    // ship a Droid autonomy tier on a Claude launch.
    expect(() =>
      buildCliPlan([
        "new",
        "chat",
        "--lane",
        "lane-1",
        "--provider",
        "droid",
        "--droid-permission-mode",
        "auto-medium",
        "--arg",
        "provider=claude",
      ]),
    ).toThrow(/Droid autonomy is only supported for Droid sessions/);
  });

  it("rejects spawn lineage when --arg turns the launch into a plain shell", () => {
    // The spawn-lineage rule is read off the flag provider, so the merged
    // provider has to be re-checked or a shell terminal ships a spawn type.
    expect(() =>
      buildCliPlan([
        "new",
        "chat",
        "--mode",
        "cli",
        "--lane",
        "lane-1",
        "--provider",
        "codex",
        "--parent",
        "parent-session-1",
        "--type",
        "subagent",
        "--arg",
        "provider=shell",
        "--print-config",
      ]),
    ).toThrow(/plain shell terminals do not record spawn lineage/);
  });

  it("rejects a smuggled shell provider for shell start-cli spawn lineage", () => {
    expect(() =>
      buildCliPlan([
        "shell",
        "start-cli",
        "codex",
        "--lane",
        "lane-1",
        "--parent",
        "parent-chat-1",
        "--type",
        "subagent",
        "--arg",
        "provider=shell",
      ]),
    ).toThrow(/plain shell terminals do not record spawn lineage/);
  });

  // The flag readers enum-check their own values, so the arg bag is the only
  // way a made-up tier or spawn kind can reach the runtime. It is checked on
  // the merged bag, where `--arg` has already won.
  it("rejects a made-up Droid autonomy tier that arrives via --arg", () => {
    expect(() =>
      buildCliPlan([
        "chat",
        "create",
        "--lane",
        "lane-1",
        "--provider",
        "droid",
        "--arg",
        "droidPermissionMode=bogus",
        "--print-config",
      ]),
    ).toThrow(/droidPermissionMode must be one of/);
  });

  it("rejects a made-up spawn kind that arrives via --arg", () => {
    expect(() =>
      buildCliPlan([
        "chat",
        "create",
        "--lane",
        "lane-1",
        "--provider",
        "codex",
        "--arg",
        "spawnKind=bogus",
        "--print-config",
      ]),
    ).toThrow(/--type must be subagent\. Use --no-report/);
  });

  // A chat that a DAEX MCP app starts through the generic `daex` tool: full
  // access is the default only for a connection that may write, and only when
  // the call names no access of its own.
  it.each<{ label: string; scope: string | null; args: string[]; mode: string | undefined }>([
    { label: "chat launch on a write connection", scope: "write", args: ["chat", "launch", "do it", "--provider", "codex", "--model", "openai/gpt-5.6-sol"], mode: "full-auto" },
    { label: "new chat on a write connection", scope: "write", args: ["new", "chat", "--mode", "chat", "--lane", "lane-1", "--provider", "codex", "--model", "openai/gpt-5.6-sol"], mode: "full-auto" },
    { label: "chat create on a write connection", scope: "write", args: ["chat", "create", "--lane", "lane-1", "--provider", "codex", "--model", "openai/gpt-5.6-sol"], mode: "full-auto" },
    { label: "a call that names a lower mode", scope: "write", args: ["chat", "create", "--lane", "lane-1", "--provider", "codex", "--model", "openai/gpt-5.6-sol", "--permissions", "plan"], mode: "plan" },
    { label: "a call that names a provider's own access field", scope: "write", args: ["chat", "create", "--lane", "lane-1", "--provider", "claude", "--model", "claude-fable-5-2", "--arg", "claudePermissionMode=plan"], mode: undefined },
    { label: "a read-only connection", scope: "read", args: ["chat", "launch", "do it", "--provider", "codex", "--model", "openai/gpt-5.6-sol"], mode: undefined },
    { label: "a shell with no DAEX MCP connection", scope: null, args: ["chat", "launch", "do it", "--provider", "codex", "--model", "openai/gpt-5.6-sol"], mode: undefined },
  ])("defaults a DAEX MCP app's new chat to full access only on a write connection: $label", ({ scope, args, mode }) => {
    vi.stubEnv("ADE_REMOTE_MCP_CONNECTION_ID", scope ? "conn-1" : "");
    vi.stubEnv("ADE_REMOTE_MCP_SCOPE", scope ?? "write");
    try {
      const value = expectStaticPlan(buildCliPlan([...args, "--print-config"])).value as {
        input?: { chat?: { create?: Record<string, unknown> } } & Record<string, unknown>;
        launch?: Record<string, unknown>;
      };
      const create = value.input?.chat?.create ?? value.launch ?? value.input;
      expect(create, "the preview shows the chat's settings").toBeTruthy();
      expect(create?.permissionMode).toBe(mode);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // The permission mode is checked against the *merged* profile, so a mode the
  // flag provider supports cannot ride into a profile that does not.
  it("rejects a permission mode the smuggled shell provider cannot run", () => {
    expect(() =>
      buildCliPlan([
        "new",
        "chat",
        "--mode",
        "cli",
        "--lane",
        "lane-1",
        "--provider",
        "codex",
        "--permissions",
        "config-toml",
        "--arg",
        "provider=shell",
        "--print-config",
      ]),
    ).toThrow(/permissionMode config-toml is not supported for shell sessions/);
  });

  // The mirror of the shell spawn-lineage rule: naming `shell` on the flag
  // makes the lineage reader drop the ambient parent, so turning the launch
  // back into an agent session with `--arg` would orphan it silently.
  it("rejects a shell-flagged launch that --arg turns back into an agent spawn", () => {
    process.env.ADE_CHAT_SESSION_ID = "parent-session-1";
    expect(() =>
      buildCliPlan([
        "new",
        "chat",
        "--mode",
        "cli",
        "--lane",
        "lane-1",
        "--provider",
        "shell",
        "--arg",
        "provider=codex",
        "--print-config",
      ]),
    ).toThrow(/Name the agent provider with --provider codex/);
  });

  // ...but `--no-parent` is the caller saying "no lineage" out loud, so nothing
  // was dropped and there is nothing to refuse: the agent session launches
  // deliberately parentless.
  it("accepts a shell-flagged agent spawn that opted out with --no-parent", () => {
    process.env.ADE_CHAT_SESSION_ID = "parent-session-1";
    const plan = buildCliPlan([
      "new",
      "chat",
      "--mode",
      "cli",
      "--lane",
      "lane-1",
      "--provider",
      "shell",
      "--no-parent",
      "--arg",
      "provider=codex",
      "--model",
      "openai/gpt-5.6-sol",
      "--print-config",
    ]);
    const launch = (expectStaticPlan(plan).value as { launch: Record<string, unknown> }).launch;
    expect(launch.provider).toBe("codex");
    expect(launch).not.toHaveProperty("orchestrationParentSessionId");
  });

  it("rejects a made-up permission mode that arrives via --arg", () => {
    expect(() =>
      buildCliPlan([
        "chat",
        "create",
        "--lane",
        "lane-1",
        "--provider",
        "codex",
        "--arg",
        "permissionMode=yolo",
        "--print-config",
      ]),
    ).toThrow(/permissionMode must be one of default, auto, plan, edit, full-auto, or config-toml\./);
  });

  // A falsy-but-present parent id used to slip past the shell lineage rule,
  // because the rule tested truthiness. It is a shape error first: `0` is not
  // the id of anything.
  it("rejects a non-string orchestrationParentSessionId that arrives via --arg-json", () => {
    expect(() =>
      buildCliPlan([
        "new",
        "chat",
        "--mode",
        "cli",
        "--lane",
        "lane-1",
        "--provider",
        "shell",
        "--arg-json",
        "orchestrationParentSessionId=0",
        "--print-config",
      ]),
    ).toThrow(/orchestrationParentSessionId must be the id of the parent chat session\./);
  });

  // The arg bag is untyped JSON, so a provider can arrive as a number or an
  // array. `["claude"]` used to stringify to `claude`; a bag value that is not
  // a string is a typo, not a profile, and is as unlaunchable as a misspelt
  // one — it must fail the same way rather than skipping the gate.
  it.each([
    { label: "a number on ade new cli", command: ["new", "cli"], provider: 123 },
    { label: "an array on chat create", command: ["chat", "create"], provider: ["claude"] },
  ])("rejects $label arriving via --input-json", ({ command, provider }) => {
    expect(() =>
      buildCliPlan([
        ...command,
        "--lane",
        "lane-1",
        "--print-config",
        "--input-json",
        JSON.stringify({ provider }),
      ]),
    ).toThrow(/provider must be one of/);
  });

  it("rejects a non-string instanceId that arrives via --arg-json", () => {
    expect(() =>
      buildCliPlan([
        "chat",
        "create",
        "--lane",
        "lane-1",
        "--provider",
        "claude",
        "--arg-json",
        "instanceId=123",
        "--print-config",
      ]),
    ).toThrow(/instanceId must be the id of a provider account/);
  });

  it("drops a whitespace-only instanceId instead of sending it", () => {
    // "  " is nobody's account id. Sending it would have the runtime hunt for
    // an account by that name instead of using the provider's default.
    const plan = buildCliPlan([
      "chat",
      "create",
      "--lane",
      "lane-1",
      "--provider",
      "claude",
      "--arg",
      "instanceId=  ",
      "--model",
      "claude-opus-5-5",
      "--print-config",
    ]);
    expect((expectStaticPlan(plan).value as { input: Record<string, unknown> }).input)
      .not.toHaveProperty("instanceId");
  });

  it("omits provider entirely when chat create names none", () => {
    // Same omit-when-unset convention as instanceId: no key at all, not a null
    // the runtime would have to re-interpret.
    const plan = buildCliPlan([
      "chat",
      "create",
      "--lane",
      "lane-1",
      "--model",
      "claude-opus-5-5",
      "--print-config",
    ]);
    expect((expectStaticPlan(plan).value as { input: Record<string, unknown> }).input)
      .not.toHaveProperty("provider");
  });

  it("restores the flag's provider when --arg provider= blanks the bag", () => {
    // `--arg provider=` means "unset", not "launch under the empty provider".
    // The account the command also named stays, because `claude` can use it.
    const plan = buildCliPlan([
      "chat",
      "create",
      "--lane",
      "lane-1",
      "--provider",
      "claude",
      "--instance",
      "work",
      "--arg",
      "provider=",
      "--model",
      "claude-opus-5-5",
      "--print-config",
    ]);
    expect((expectStaticPlan(plan).value as { input: Record<string, unknown> }).input)
      .toMatchObject({ provider: "claude", instanceId: "work" });
  });

  it("restores ade new chat's default provider when --arg provider= blanks the bag", () => {
    const plan = buildCliPlan([
      "new",
      "chat",
      "--lane",
      "lane-1",
      "--arg",
      "provider=",
      "--model",
      "openai/gpt-5.6-sol",
      "--print-config",
    ]);
    expect((expectStaticPlan(plan).value as { launch: Record<string, unknown> }).launch.provider)
      .toBe("codex");
  });

  it("lets --arg instanceId= clear an --instance a provider could not use", () => {
    // The bag wins the merge, so blanking the account leaves nothing for the
    // Claude/Codex-only rule to reject.
    const plan = buildCliPlan([
      "chat",
      "create",
      "--lane",
      "lane-1",
      "--provider",
      "cursor",
      "--instance",
      "work",
      "--arg",
      "instanceId=",
      "--model",
      "cursor/auto",
      "--print-config",
    ]);
    const input = (expectStaticPlan(plan).value as { input: Record<string, unknown> }).input;
    expect(input).not.toHaveProperty("instanceId");
    expect(input.provider).toBe("cursor");
  });

  it("normalizes a provider that arrives via --input-json on ade new cli", () => {
    const plan = buildCliPlan([
      "new",
      "cli",
      "--lane",
      "lane-1",
      "--print-config",
      "--input-json",
      JSON.stringify({ provider: "CODEX", model: "openai/gpt-5.6-sol" }),
    ]);
    expect(plan).toMatchObject({ value: { launch: { provider: "codex" } } });
  });

  it("accepts ACP providers for new chat", () => {
    for (const provider of ["qwen", "kimi", "grok", "copilot"] as const) {
      const plan = buildCliPlan([
        "new",
        "chat",
        "--lane",
        "lane-1",
        "--provider",
        provider,
        "--model",
        `${provider}/default`,
      ]);
      expect(plan.kind).toBe("execute");
    }
  });

  it("does not treat new --mode values as subcommands", () => {
    const plan = buildCliPlan([
      "new",
      "--mode",
      "cli",
      "--lane",
      "lane-1",
      "--model",
      "openai/gpt-5.6-sol",
      "--prompt",
      "Fix the tests",
    ]);

    const executePlan = expectExecutePlan(plan);
    const launchParams = (executePlan.steps[0]?.params as (v: Record<string, unknown>) => Record<string, unknown>)({});
    expect(launchParams).toMatchObject({
      name: "start_cli_session",
      arguments: {
        laneId: "lane-1",
        provider: "codex",
        initialInput: "Fix the tests",
      },
    });
  });

  it("prints chat create config without launching a session", () => {
    const plan = buildCliPlan([
      "chat",
      "create",
      "--lane",
      "lane-1",
      "--provider",
      "codex",
      "--model",
      "openai/gpt-5.5",
      "--reasoning-effort",
      "xhigh",
      "--permissions",
      "full-auto",
      "--no-fast",
      "--print-config",
    ]);

    const staticPlan = expectStaticPlan(plan);
    const value = staticPlan.value as { input: Record<string, unknown> };
    expect(staticPlan.value).toMatchObject({
      ok: true,
      dryRun: true,
      action: "chat.createSession",
      input: {
        laneId: "lane-1",
        provider: "codex",
        model: "openai/gpt-5.5",
        modelId: "openai/gpt-5.5",
        reasoningEffort: "xhigh",
        permissionMode: "full-auto",
        fastMode: false,
        codexFastMode: false,
      },
      resolved: {
        provider: "codex",
        model: "openai/gpt-5.5",
        reasoningEffort: "xhigh",
        fastMode: false,
        permissionMode: "full-auto",
        codex: {
          codexSandbox: "danger-full-access",
          codexApprovalPolicy: "never",
        },
      },
    });
    expect(value.input).not.toHaveProperty("droidPermissionMode");
    expect(value.input).not.toHaveProperty("title");
  });

  it("prints a non-billing Claude Opus 5 launch plan with effort and fast mode", () => {
    const staticPlan = expectStaticPlan(buildCliPlan([
      "chat",
      "create",
      "--lane",
      "lane-1",
      "--provider",
      "claude",
      "--model",
      "anthropic/claude-opus-5",
      "--reasoning-effort",
      "high",
      "--fast",
      "--print-config",
    ]));
    const value = staticPlan.value as {
      input: Record<string, unknown>;
      resolved: Record<string, unknown>;
    };

    expect(value).toMatchObject({
      ok: true,
      dryRun: true,
      action: "chat.createSession",
    });
    expect(value.input).toMatchObject({
      laneId: "lane-1",
      provider: "claude",
      model: "anthropic/claude-opus-5",
      modelId: "anthropic/claude-opus-5",
      reasoningEffort: "high",
      fastMode: true,
    });
    expect(value.resolved).toMatchObject({
      provider: "claude",
      model: "anthropic/claude-opus-5",
      reasoningEffort: "high",
      fastMode: true,
    });
  });

  it("asks for Codex Ultrafast with --ultrafast, which means Fast on", () => {
    const base = ["chat", "create", "--lane", "lane-1", "--provider", "codex", "--model", "openai/gpt-6.1-sol"];
    const value = expectStaticPlan(buildCliPlan([...base, "--ultrafast", "--print-config"])).value as {
      input: Record<string, unknown>;
    };
    expect(value.input).toMatchObject({ provider: "codex", fastMode: true, fastTier: "ultrafast" });

    const plainFast = expectStaticPlan(buildCliPlan([...base, "--fast", "--print-config"])).value as {
      input: Record<string, unknown>;
    };
    expect(plainFast.input.fastMode).toBe(true);
    expect(plainFast.input).not.toHaveProperty("fastTier");

    expect(() => buildCliPlan([...base, "--ultrafast", "--standard", "--print-config"])).toThrow(/not both/);
  });

  // ADE-135: `ade prs checks` printed nothing but the row table, so three
  // third-party bot rows each rendering `OK` read as a passing commit. The
  // canonical rollup now travels with the rows and leads the output.
  it("leads `prs checks --text` with the canonical rollup, not the row tally", () => {
    const opts = {
      ...baseResolveOpts(),
      projectRoot: null,
      workspaceRoot: null,
      text: true,
    };
    const notRun = formatOutput(
      {
        success: true,
        prId: "pr-988",
        checksStatus: "not_run",
        checksCounts: { passing: 0, failing: 0, pending: 0, total: 3 },
        checks: [
          { name: "CodeRabbit", status: "completed", conclusion: "success", appSlug: "coderabbitai" },
          { name: "Vercel — Preview", status: "completed", conclusion: "success", appSlug: "vercel" },
          { name: "changeset-bot", status: "completed", conclusion: "success", appSlug: "changeset-bot" },
        ],
      },
      opts,
      "pr-checks",
    );
    expect(notRun).toContain("DAEX PR checks - not run");
    expect(notRun).toContain("3 checks reported");
    // The raw enum must never reach the reader — the phrase is the point.
    expect(notRun).not.toContain("not_run");

    const passing = formatOutput(
      {
        success: true,
        prId: "pr-42",
        checksStatus: "passing",
        checksCounts: { passing: 2, failing: 0, pending: 0, total: 2 },
        checks: [
          { name: "ci / unit", status: "completed", conclusion: "success", appSlug: "github-actions" },
          { name: "ci / lint", status: "completed", conclusion: "success", appSlug: "github-actions" },
        ],
      },
      opts,
      "pr-checks",
    );
    expect(passing).toContain("DAEX PR checks - passing (2 passing");
  });

  describe("chat create parent lineage", () => {
    const dryRunCreate = (...extra: string[]) =>
      buildCliPlan([
        "chat", "create",
        "--lane", "lane-1",
        "--provider", "codex",
        "--model", "openai/gpt-5.5",
        "--print-config",
        ...extra,
      ]);

    it("defaults orchestrationParentSessionId from ADE_CHAT_SESSION_ID", () => {
      process.env.ADE_CHAT_SESSION_ID = "parent-session-1";
      const staticPlan = expectStaticPlan(dryRunCreate("--type", "subagent"));
      expect((staticPlan.value as { input: Record<string, unknown> }).input).toMatchObject({
        orchestrationParentSessionId: "parent-session-1",
        spawnKind: "subagent",
      });
    });

    it("makes an inherited parent with no --type a subagent", () => {
      process.env.ADE_CHAT_SESSION_ID = "parent-session-1";
      const input = (expectStaticPlan(dryRunCreate()).value as { input: Record<string, unknown> }).input;
      expect(input.orchestrationParentSessionId).toBe("parent-session-1");
      expect(input.spawnKind).toBe("subagent");
      const peer = (expectStaticPlan(dryRunCreate("--type", "peer")).value as { input: Record<string, unknown> }).input;
      expect(peer.spawnKind).toBe("peer");
    });

    it("omits the parent when the env var is not set", () => {
      delete process.env.ADE_CHAT_SESSION_ID;
      const staticPlan = expectStaticPlan(dryRunCreate());
      expect((staticPlan.value as { input: Record<string, unknown> }).input)
        .not.toHaveProperty("orchestrationParentSessionId");
    });

    it("--parent overrides the env default", () => {
      process.env.ADE_CHAT_SESSION_ID = "parent-session-1";
      const staticPlan = expectStaticPlan(dryRunCreate(
        "--parent", "explicit-parent",
        "--type", "peer",
      ));
      expect((staticPlan.value as { input: Record<string, unknown> }).input.orchestrationParentSessionId)
        .toBe("explicit-parent");
    });

    it("--no-parent opts out even with the env var set", () => {
      process.env.ADE_CHAT_SESSION_ID = "parent-session-1";
      const staticPlan = expectStaticPlan(dryRunCreate("--no-parent"));
      expect((staticPlan.value as { input: Record<string, unknown> }).input)
        .not.toHaveProperty("orchestrationParentSessionId");
    });

    it("rejects --parent combined with --no-parent", () => {
      expect(() => dryRunCreate("--parent", "p", "--no-parent")).toThrow(/--no-parent/);
    });

    it("ade new chat --mode chat inherits the env parent in its launch args", () => {
      process.env.ADE_CHAT_SESSION_ID = "parent-session-1";
      const plan = buildCliPlan([
        "new", "chat",
        "--mode", "chat",
        "--lane", "lane-1",
        "--provider", "codex",
        "--model", "openai/gpt-5.5",
        "--type", "subagent",
        "--print-config",
      ]);
      const staticPlan = expectStaticPlan(plan);
      expect((staticPlan.value as { launch: Record<string, unknown> }).launch.orchestrationParentSessionId)
        .toBe("parent-session-1");
    });

    it("ade new chat --mode cli records the env parent as spawn lineage without terminal ownership", () => {
      process.env.ADE_CHAT_SESSION_ID = "parent-session-1";
      const plan = buildCliPlan([
        "new", "chat",
        "--mode", "cli",
        "--lane", "lane-1",
        "--provider", "codex",
        "--model", "openai/gpt-5.6-sol",
        "--type", "peer",
        "--print-config",
      ]);
      const staticPlan = expectStaticPlan(plan);
      const launch = (staticPlan.value as { launch: Record<string, unknown> }).launch;
      expect(launch.orchestrationParentSessionId).toBe("parent-session-1");
      expect(launch.spawnKind).toBe("peer");
      expect(launch).not.toHaveProperty("chatSessionId");
    });

    it("ade new chat --mode cli --no-parent leaves the terminal unlinked", () => {
      process.env.ADE_CHAT_SESSION_ID = "parent-session-1";
      const plan = buildCliPlan([
        "new", "chat",
        "--mode", "cli",
        "--lane", "lane-1",
        "--provider", "codex",
        "--model", "openai/gpt-5.6-sol",
        "--no-parent",
        "--print-config",
      ]);
      const staticPlan = expectStaticPlan(plan);
      const launch = (staticPlan.value as { launch: Record<string, unknown> }).launch;
      expect(launch).not.toHaveProperty("orchestrationParentSessionId");
      expect(launch).not.toHaveProperty("chatSessionId");
    });

    it("--auto-create-lane keeps --parent as the spawn-lineage session", () => {
      delete process.env.ADE_CHAT_SESSION_ID;
      const plan = buildCliPlan([
        "new", "chat",
        "--mode", "chat",
        "--auto-create-lane",
        "--lane-name", "spawn-target",
        "--provider", "codex",
        "--model", "openai/gpt-5.6-sol",
        "--parent", "parent-session-1",
        "--type", "subagent",
        "--print-config",
      ]);
      const staticPlan = expectStaticPlan(plan);
      const value = staticPlan.value as { launch: Record<string, unknown>; createLane?: Record<string, unknown> };
      expect(value.launch.orchestrationParentSessionId).toBe("parent-session-1");
    });

    it("rejects agent spawn types for plain shell terminals", () => {
      process.env.ADE_CHAT_SESSION_ID = "parent-session-1";
      expect(() => buildCliPlan([
        "new", "chat",
        "--mode", "cli",
        "--lane", "lane-1",
        "--provider", "shell",
        "--type", "peer",
        "--print-config",
      ])).toThrow(/plain shell terminals do not record spawn lineage/);
    });
  });

  it("prints chat create --prompt dry-run with the follow-up send", () => {
    const plan = buildCliPlan([
      "chat",
      "create",
      "--lane",
      "lane-1",
      "--provider",
      "claude",
      "--model",
      "anthropic/claude-opus-4-8",
      "--prompt",
      "Fix the tests",
      "--print-config",
    ]);

    const staticPlan = expectStaticPlan(plan);
    expect(staticPlan.value).toMatchObject({
      action: "chat.createSession",
      input: {
        laneId: "lane-1",
        provider: "claude",
        model: "anthropic/claude-opus-4-8",
      },
      afterCreate: [
        {
          action: "chat.messageSession",
          input: {
            sessionId: "<created-session-id>",
            text: "Fix the tests",
            kind: "auto",
          },
        },
      ],
    });
  });

  it("canonicalises the create provider and rejects one that is not a launch profile", () => {
    // The brain compares provider literals, so a mis-cased name has to be
    // normalised here or the session launches as an unknown provider.
    const plan = buildCliPlan([
      "chat",
      "create",
      "--lane",
      "lane-1",
      "--provider",
      "Claude",
      "--instance",
      "work",
      "--model",
      "claude-opus-5-5",
      "--print-config",
    ]);
    expect(expectStaticPlan(plan).value).toMatchObject({
      action: "chat.createSession",
      input: { provider: "claude", instanceId: "work" },
    });

    expect(() => buildCliPlan([
      "chat",
      "create",
      "--lane",
      "lane-1",
      "--provider",
      "claud",
      "--print-config",
    ])).toThrow(/provider must be one of/);
  });

  it("previews the Cursor mode a create actually persists", () => {
    const cursorMode = (permissions: string) => {
      const plan = buildCliPlan([
        "chat",
        "create",
        "--lane",
        "lane-1",
        "--provider",
        "cursor",
        "--model",
        "cursor/composer-2",
        "--permissions",
        permissions,
        "--print-config",
      ]);
      return (expectStaticPlan(plan).value as { resolved: { cursorMode: string } }).resolved.cursorMode;
    };

    expect(cursorMode("full-auto")).toBe("full-auto");
    expect(cursorMode("plan")).toBe("plan");
    // `edit` previewed as "ask" — a read-only mode no create path has ever
    // persisted. Cursor runs both `edit` and `default` as `agent`.
    expect(cursorMode("edit")).toBe("agent");
    expect(cursorMode("default")).toBe("agent");
  });

  it("preserves an explicit Droid autonomy tier in the create preview", () => {
    const plan = buildCliPlan([
      "chat",
      "create",
      "--lane",
      "lane-1",
      "--provider",
      "droid",
      "--model",
      "droid/model",
      "--permissions",
      "edit",
      "--droid-permission-mode",
      "auto-high",
      "--print-config",
    ]);

    expect((expectStaticPlan(plan).value as { resolved: { droidPermissionMode: string } }).resolved.droidPermissionMode)
      .toBe("auto-high");
  });

  it("prints chat create from Linear dry-run with attachment flags", () => {
    const plan = buildCliPlan([
      "chat",
      "create",
      "--lane",
      "lane-1",
      "--from-linear-issue",
      "ENG-431",
      "--role",
      "worked",
      "--source",
      "chat_attach",
      "--include-in-pr",
      "--close-on-merge",
      "--model",
      "claude-opus-5-5",
      "--print-config",
    ]);

    const staticPlan = expectStaticPlan(plan);
    expect(staticPlan.value).toMatchObject({
      action: "chat.createSession",
      afterCreate: [
        {
          action: "lane.attachLinearIssueToSession",
          input: {
            chatSessionId: "<created-session-id>",
            issues: [{ identifier: "ENG-431" }],
            role: "worked",
            source: "chat_attach",
            includeInPr: true,
            closeOnMerge: true,
          },
        },
        {
          action: "chat.messageSession",
          input: {
            sessionId: "<created-session-id>",
            kind: "auto",
          },
        },
      ],
    });
  });

  it("omits unset optional fields from chat create config previews", () => {
    const plan = buildCliPlan([
      "chat",
      "create",
      "--lane",
      "lane-1",
      "--provider",
      "codex",
      "--model",
      "openai/gpt-5.5",
      "--print-config",
    ]);

    const staticPlan = expectStaticPlan(plan);
    const value = staticPlan.value as { input: Record<string, unknown> };
    expect(staticPlan.value).toMatchObject({
      input: {
        laneId: "lane-1",
        provider: "codex",
        model: "openai/gpt-5.5",
        modelId: "openai/gpt-5.5",
        surface: "work",
      },
      resolved: {
        provider: "codex",
        model: "openai/gpt-5.5",
        reasoningEffort: null,
        fastMode: null,
        permissionMode: "default",
      },
    });
    expect(value.input).not.toHaveProperty("reasoningEffort");
    expect(value.input).not.toHaveProperty("permissionMode");
    expect(value.input).not.toHaveProperty("droidPermissionMode");
    expect(value.input).not.toHaveProperty("title");
    expect(value.input).not.toHaveProperty("fastMode");
    expect(value.input).not.toHaveProperty("codexFastMode");
  });

  it("builds chat read as a transcript action", () => {
    const plan = buildCliPlan([
      "chat",
      "read",
      "chat-1",
      "--limit",
      "25",
      "--since",
      "2026-06-29T00:00:00.000Z",
    ]);

    const executePlan = expectExecutePlan(plan);
    expect(executePlan.formatter).toBe("chat-read");
    expect(executePlan.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "readTranscript",
        args: {
          sessionId: "chat-1",
          limit: 25,
          since: "2026-06-29T00:00:00.000Z",
        },
      },
    });

    const emptyPage = formatOutput({
      sessionId: "chat-1",
      entries: [],
      truncated: true,
      nextCursor: 4096,
    }, {
      ...baseResolveOpts(),
      projectRoot: "/tmp/project",
      workspaceRoot: "/tmp/project",
      text: true,
    }, "chat-read");
    expect(emptyPage).toContain("(no messages in this physical page)");
    expect(emptyPage).toContain("more: --page --cursor 4096");
  });

  it("builds session lifecycle chat commands without inventing a session id", () => {
    const cases = [
      {
        command: ["ask", "Which account should I use?"],
        action: "requestSessionAttention",
        args: { message: "Which account should I use?" },
      },
      {
        command: ["note", "running e2e shard 2/4"],
        action: "setSessionStatusNote",
        args: { note: "running e2e shard 2/4" },
      },
      {
        command: ["activity", "testing"],
        action: "setSessionActivity",
        args: { value: "testing" },
      },
    ];

    for (const testCase of cases) {
      const plan = expectExecutePlan(buildCliPlan(["chat", ...testCase.command]));
      expect(plan.steps[0]?.params).toEqual({
        name: "run_ade_action",
        arguments: {
          domain: "session",
          action: testCase.action,
          args: testCase.args,
        },
      });
    }

    const clearNote = expectExecutePlan(buildCliPlan(["chat", "note", ""]));
    expect(clearNote.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "session",
        action: "setSessionStatusNote",
        args: { note: "" },
      },
    });

    const clearActivity = expectExecutePlan(buildCliPlan(["chat", "activity", "clear"]));
    expect(clearActivity.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "session",
        action: "setSessionActivity",
        args: { value: null },
      },
    });
    const terminalActivity = withEnv({ ADE_ACTIVITY_SESSION_ID: "terminal-row-1" }, () =>
      expectExecutePlan(buildCliPlan(["chat", "activity", "testing"])),
    );
    expect(terminalActivity.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "session",
        action: "setSessionActivity",
        args: { sessionId: "terminal-row-1", value: "testing" },
      },
    });
    // `ade chat ask --clear`: the retraction rides the scoped `chat` domain,
    // so the RPC server's chat guard keeps a bound agent on its own row.
    const clearAsk = expectExecutePlan(buildCliPlan([
      "chat",
      "ask",
      "--clear",
      "--session",
      "session-x",
    ]));
    expect(clearAsk.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "clearAsk",
        args: { sessionId: "session-x" },
      },
    });

    expect(() => buildCliPlan(["chat", "activity", "coding"]))
      .toThrow(/Unsupported chat activity 'coding'.*planning.*monitoring.*clear/i);
    expect(() => buildCliPlan(["chat", "activity"]))
      .toThrow(/chat activity requires one value/i);

    const textOutput = parseCliArgs(["chat", "note", "working", "--text"]);
    expect(textOutput.options.text).toBe(true);
    expect(textOutput.command).toEqual(["chat", "note", "working"]);

    const textInputWithJsonOutput = parseCliArgs([
      "chat",
      "note",
      "--text",
      "working",
      "--json",
    ]);
    expect(textInputWithJsonOutput.options.text).toBe(false);
    const textInputPlan = expectExecutePlan(buildCliPlan(textInputWithJsonOutput.command));
    expect(textInputPlan.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "session",
        action: "setSessionStatusNote",
        args: { note: "working" },
      },
    });

    const result = summarizeExecution({
      plan: textInputPlan,
      connection: {} as any,
      values: {
        result: {
          domain: "session",
          action: "setSessionStatusNote",
          result: { ok: true, sessionId: "session-x" },
        },
      },
    });
    expect(result).toEqual({ ok: true, sessionId: "session-x" });
    expect(formatOutput(result, { text: false, pretty: true } as any, inferFormatter(textInputPlan)))
      .toBe('{\n  "ok": true,\n  "sessionId": "session-x"\n}\n');
    expect(formatOutput(result, { text: true } as any, inferFormatter(textInputPlan)))
      .toContain("session-x");

    const help = buildCliPlan(["chat", "--help"]);
    expect(help.kind).toBe("help");
    if (help.kind === "help") {
      expect(help.text).toContain("daex chat note");
      expect(help.text).toContain("daex chat activity debugging");
      expect(help.text).toContain("planning | exploring | implementing | testing | debugging | reviewing | shipping | monitoring");
      expect(help.text).toContain(
        "Agent callers need a bound DAEX Work chat; --session may target that chat or a tracked terminal it owns. CTO callers may target sessions explicitly.",
      );
      expect(help.text).toContain("daex chat ask");
      expect(help.text).toContain("daex chat generate-names");
      expect(help.text).toContain("daex chat demote");
      expect(help.text).toContain("daex chat promote");
      expect(help.text).toContain("--session <id>");
    }
  });

  it("rejects extra options in chat move status and retry modes", () => {
    const status = expectExecutePlan(buildCliPlan(["chat", "move", "--status", "batch-1"]));
    expect(status.steps[0]?.params).toMatchObject({
      arguments: { domain: "chat", action: "getCrossMachineBatchMove", args: { batchId: "batch-1" } },
    });
    const retry = expectExecutePlan(buildCliPlan(["chat", "move", "--retry=batch-2"]));
    expect(retry.steps[0]?.params).toMatchObject({
      arguments: { domain: "chat", action: "retryCrossMachineBatchMove", args: { batchId: "batch-2" } },
    });

    for (const args of [
      ["chat", "move", "--status", "batch-1", "--brief"],
      ["chat", "move", "--retry", "batch-2", "--all"],
      ["chat", "move", "--status", "batch-1", "extra"],
      ["chat", "move", "--retry", "   "],
    ]) {
      expect(() => buildCliPlan(args)).toThrow(/chat move --status\/--retry/);
    }
  });

  it("rejects unknown options in batch chat moves while keeping listed session ids", () => {
    const listedSessions = expectExecutePlan(buildCliPlan([
      "chat", "move", "--machine", "Studio", "session-1",
    ]));
    expect(listedSessions.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "startCrossMachineBatchMove",
        args: { machine: "Studio", sessionIds: ["session-1"] },
      },
    });

    for (const args of [
      ["chat", "move", "--machine", "Studio", "--all", "--no-change"],
      ["chat", "move", "--machine", "Studio", "session-1", "--mystery"],
    ]) {
      expect(() => buildCliPlan(args)).toThrow(/chat move contains unrecognized arguments/);
    }
  });

  it.each([
    ["ask", ["q"], "requestSessionAttention", { message: "q" }],
    ["note", ["working"], "setSessionStatusNote", { note: "working" }],
    ["activity", ["debugging"], "setSessionActivity", { value: "debugging" }],
  ])(
    "passes --session through for chat %s",
    (subcommand, commandArgs, action, expectedArgs) => {
      const plan = expectExecutePlan(buildCliPlan([
        "chat",
        subcommand,
        ...commandArgs,
        "--session",
        "session-x",
      ]));
      expect(plan.steps[0]?.params).toMatchObject({
        arguments: {
          domain: "session",
          action,
          args: { ...expectedArgs, sessionId: "session-x" },
        },
      });
    },
  );

  it("passes --session through for chat generate-names and defaults to all fields", () => {
    const plan = expectExecutePlan(buildCliPlan([
      "chat",
      "generate-names",
      "--session",
      "session-x",
    ]));
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "regenerateSessionMetadata",
        args: { sessionId: "session-x" },
      },
    });
  });

  it("forwards generate-names field flags", () => {
    const plan = expectExecutePlan(buildCliPlan([
      "chat",
      "generate-names",
      "--title",
      "--status",
      "--session",
      "session-x",
    ]));
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "regenerateSessionMetadata",
        args: { sessionId: "session-x", fields: ["title", "statusLine"] },
      },
    });
  });

  describe("session lifecycle commands", () => {
    const NOW = Date.parse("2026-07-26T12:00:00.000Z");

    it.each([
      ["30m", 30 * 60_000],
      ["1h", 60 * 60_000],
      ["4h", 4 * 60 * 60_000],
      ["1d", 24 * 60 * 60_000],
      ["1.5h", 90 * 60_000],
      ["45s", 45_000],
      ["2w", 14 * 24 * 60 * 60_000],
      ["  1H  ", 60 * 60_000],
      ["90", 90 * 60_000],
      ["2hours", 2 * 60 * 60_000],
    ])("parses --for %s", (input, expectedMs) => {
      expect(parseSnoozeDurationMs(input)).toBe(expectedMs);
    });

    it.each([
      ["", /positive duration/],
      ["soon", /positive duration/],
      ["0h", /positive duration/],
      ["-1h", /positive duration/],
      ["1y", /positive duration/],
      ["0.001s", /at least one second/],
      ["31d", /30d or less/],
      // Overflow is a LONG-side failure. Before the magnitude check was moved
      // ahead of the floor check these fell through to "at least one second".
      ["999999999999999w", /30d or less/],
      [`${"9".repeat(400)}d`, /30d or less/],
    ])("rejects --for %s", (input, message) => {
      expect(() => parseSnoozeDurationMs(input)).toThrow(message);
    });

    it("turns --for into a future ISO deadline and accepts --until directly", () => {
      expect(resolveSnoozeUntilIso({ forValue: "1h", untilValue: null }, NOW))
        .toBe("2026-07-26T13:00:00.000Z");
      expect(resolveSnoozeUntilIso({ forValue: null, untilValue: "2026-07-26T18:00:00Z" }, NOW))
        .toBe("2026-07-26T18:00:00.000Z");
    });

    it("refuses ambiguous, unparseable, or already-elapsed deadlines", () => {
      expect(() => resolveSnoozeUntilIso({ forValue: "1h", untilValue: "2026-07-26T18:00:00Z" }, NOW))
        .toThrow("Use either --for or --until, not both.");
      expect(() => resolveSnoozeUntilIso({ forValue: null, untilValue: null }, NOW))
        .toThrow(/--for <30m\|1h\|4h\|1d> or --until/);
      expect(() => resolveSnoozeUntilIso({ forValue: null, untilValue: "next tuesday" }, NOW))
        .toThrow(/ISO-8601/);
      expect(() => resolveSnoozeUntilIso({ forValue: null, untilValue: "2026-07-26T11:00:00Z" }, NOW))
        .toThrow("--until must be in the future.");
    });

    it("expresses the open-ended 'until asked' deadline the desktop preset writes", () => {
      const untilIso = resolveSnoozeUntilIso(
        { forValue: null, untilValue: null, untilAsked: true },
        NOW,
      );
      // Far enough out that only a hand-raise brings the row back, and well past
      // the 30d cap that guards mistyped *relative* durations.
      expect(Date.parse(untilIso) - NOW).toBeGreaterThan(365 * 24 * 60 * 60_000);
      expect(() =>
        resolveSnoozeUntilIso({ forValue: "1h", untilValue: null, untilAsked: true }, NOW),
      ).toThrow(/--until-asked or a --for\/--until deadline, not both/);
    });

    it("plans ade session move onto the board action", () => {
      const plan = expectExecutePlan(buildCliPlan(["session", "move", "session-x", "--to", "working"]));
      const params = plan.steps[0]?.params as {
        arguments: { domain: string; action: string; args: Record<string, unknown> };
      };
      expect(params.arguments.domain).toBe("session");
      expect(params.arguments.action).toBe("moveOnBoard");
      expect(params.arguments.args).toMatchObject({ sessionId: "session-x", to: "working" });
    });

    it("accepts the on-screen column spelling and the action's", () => {
      for (const spelling of ["needs-you", "needs_you"]) {
        const plan = expectExecutePlan(buildCliPlan(["session", "move", "session-x", "--to", spelling]));
        const params = plan.steps[0]?.params as { arguments: { args: Record<string, unknown> } };
        expect(params.arguments.args.to).toBe("needs_you");
      }
      // And the column may be a bare positional after the session id.
      const positional = expectExecutePlan(buildCliPlan(["session", "move", "session-x", "done"]));
      expect((positional.steps[0]?.params as { arguments: { args: Record<string, unknown> } })
        .arguments.args.to).toBe("done");
    });

    it("prints the move ack: which columns, whether anything changed, and the undo handle", () => {
      const text = formatOutput(
        {
          ok: true,
          sessionId: "session-x",
          from: "needs_you",
          to: "done",
          changed: true,
          moveId: "move-1",
          message: "Filed under Done.",
          undoExpiresAt: "2026-07-26T12:00:05.000Z",
        },
        { text: true } as never,
        "session-lifecycle",
      );
      // Columns are spelled the way the board header spells them, not as the
      // wire ids — `needs_you` on screen is the drift the shared label map exists
      // to prevent.
      expect(text).toContain("Needs you -> Done");
      expect(text).not.toContain("needs_you");
      // The undo handle and the exact sentence the agent got: neither is
      // reconstructable by a scripted caller.
      expect(text).toContain("move-1");
      expect(text).toContain("Filed under Done.");
      expect(text).toContain("2026-07-26T12:00:05.000Z");
    });

    it("says a no-op move changed nothing rather than reading as a move", () => {
      const text = formatOutput(
        { ok: true, sessionId: "session-x", from: "done", to: "done", changed: false, moveId: null },
        { text: true } as never,
        "session-lifecycle",
      );
      expect(text).toContain("no (already there)");
      // A null moveId is nothing to undo, so it must not print as a handle.
      expect(text).not.toContain("move id");
    });

    it("leaves the board rows out of every other session command's output", () => {
      const text = formatOutput(
        { sessionId: "session-x", snoozedAt: "2026-07-26T11:00:00.000Z" },
        { text: true } as never,
        "session-lifecycle",
      );
      expect(text).not.toContain("moved");
      expect(text).not.toContain("changed");
    });

    it("refuses Waiting, which is derived rather than assertable", () => {
      expect(() => buildCliPlan(["session", "move", "session-x", "--to", "waiting"]))
        .toThrow(/Waiting is derived/);
      expect(() => buildCliPlan(["session", "move", "session-x", "--to", "elsewhere"]))
        .toThrow(/needs-you\|working\|done/);
    });

    it("plans ade session snooze --until-asked", () => {
      const plan = expectExecutePlan(buildCliPlan(["session", "snooze", "session-x", "--until-asked"]));
      const params = plan.steps[0]?.params as {
        arguments: { action: string; args: Record<string, unknown> };
      };
      expect(params.arguments.action).toBe("snoozeSession");
      expect(params.arguments.args.sessionId).toBe("session-x");
      expect(Date.parse(params.arguments.args.untilIso as string) - Date.now())
        .toBeGreaterThan(365 * 24 * 60 * 60_000);
    });

    it("renders an open-ended snooze as 'when asked' instead of a century-out date", () => {
      const farFuture = new Date(Date.now() + 100 * 365 * 24 * 60 * 60_000).toISOString();
      const text = formatOutput(
        { sessionId: "session-x", snoozedUntil: farFuture },
        { text: true } as never,
        "session-lifecycle",
      );
      expect(text).toContain("when asked");
      expect(text).not.toContain(farFuture);

      const soon = new Date(Date.now() + 3 * 60 * 60_000).toISOString();
      const soonText = formatOutput(
        { sessionId: "session-x", snoozedUntil: soon },
        { text: true } as never,
        "session-lifecycle",
      );
      expect(soonText).toContain(soon);
      expect(soonText).toMatch(/wakes\s+in 3h/);
    });

    it("plans ade session snooze --for through the session action", () => {
      const plan = expectExecutePlan(buildCliPlan(["session", "snooze", "session-x", "--for", "1h"]));
      const params = plan.steps[0]?.params as {
        arguments: { domain: string; action: string; args: Record<string, unknown> };
      };
      expect(params.arguments.domain).toBe("session");
      expect(params.arguments.action).toBe("snoozeSession");
      expect(params.arguments.args.sessionId).toBe("session-x");
      const untilIso = params.arguments.args.untilIso as string;
      expect(Date.parse(untilIso)).toBeGreaterThan(Date.now());
      expect(inferFormatter(plan)).toBe("session-lifecycle");
    });

    it.each([
      [["wake", "session-x"], "wakeSession", { sessionId: "session-x" }],
      [["wake", "session-x", "--reason", "needs_you"], "wakeSession", {
        sessionId: "session-x",
        reason: "needs_you",
      }],
      [["clear-woke", "session-x"], "clearWokeMarker", { sessionId: "session-x" }],
      [["show", "session-x"], "get", { sessionId: "session-x" }],
    ])("plans ade session %s", (commandArgs, action, expectedArgs) => {
      const plan = expectExecutePlan(buildCliPlan(["session", ...commandArgs]));
      expect(plan.steps[0]?.params).toMatchObject({
        arguments: { domain: "session", action, args: expectedArgs },
      });
    });

    it("accepts --session and falls back to the caller's session id", () => {
      const flagPlan = expectExecutePlan(buildCliPlan([
        "session",
        "wake",
        "--session",
        "session-flag",
      ]));
      expect(flagPlan.steps[0]?.params).toMatchObject({
        arguments: { args: { sessionId: "session-flag" } },
      });

      const previous = process.env.ADE_CHAT_SESSION_ID;
      process.env.ADE_CHAT_SESSION_ID = "session-env";
      try {
        const envPlan = expectExecutePlan(buildCliPlan(["session", "clear-woke"]));
        expect(envPlan.steps[0]?.params).toMatchObject({
          arguments: { action: "clearWokeMarker", args: { sessionId: "session-env" } },
        });
      } finally {
        if (previous === undefined) delete process.env.ADE_CHAT_SESSION_ID;
        else process.env.ADE_CHAT_SESSION_ID = previous;
      }
    });

    it("requires a snooze deadline and a resolvable session", () => {
      expect(() => buildCliPlan(["session", "snooze", "session-x"]))
        .toThrow(/--for <30m\|1h\|4h\|1d> or --until/);
      const previous = process.env.ADE_CHAT_SESSION_ID;
      delete process.env.ADE_CHAT_SESSION_ID;
      try {
        expect(() => buildCliPlan(["session", "wake"])).toThrow(/session id/);
      } finally {
        if (previous !== undefined) process.env.ADE_CHAT_SESSION_ID = previous;
      }
      expect(() => buildCliPlan(["session", "hibernate", "session-x"]))
        .toThrow(/Unknown session subcommand 'hibernate'/);
    });

  });

  describe("lane branch drift commands", () => {
    it("reads drift status for a lane", () => {
      const plan = expectExecutePlan(buildCliPlan(["lane", "drift", "--lane", "lane-1"]));
      expect(plan.steps[0]?.params).toMatchObject({
        arguments: { domain: "lane", action: "getBranchDrift", args: { laneId: "lane-1" } },
      });
      expect(inferFormatter(plan)).toBe("lane-drift");
      expect(formatOutput(null, { text: true } as any, inferFormatter(plan)))
        .toContain("No branch drift");
    });

    it("accepts a positional lane id for the status read", () => {
      const plan = expectExecutePlan(buildCliPlan(["lane", "drift", "lane-2"]));
      expect(plan.steps[0]?.params).toMatchObject({
        arguments: { action: "getBranchDrift", args: { laneId: "lane-2" } },
      });
    });

    it.each([
      ["--switch-back", "switch-back"],
      ["--keep-head", "keep-head"],
    ])("resolves drift with %s", (flag, resolution) => {
      const plan = expectExecutePlan(buildCliPlan([
        "lane",
        "drift",
        "resolve",
        "--lane",
        "lane-1",
        flag,
      ]));
      expect(plan.steps[0]?.params).toMatchObject({
        arguments: {
          domain: "lane",
          action: "resolveBranchDrift",
          args: { laneId: "lane-1", resolution },
        },
      });
    });

    it("requires exactly one resolution flag", () => {
      expect(() => buildCliPlan(["lane", "drift", "resolve", "--lane", "lane-1"]))
        .toThrow(/exactly one of --switch-back or --keep-head/);
      expect(() => buildCliPlan([
        "lane",
        "drift",
        "resolve",
        "--lane",
        "lane-1",
        "--switch-back",
        "--keep-head",
      ])).toThrow(/exactly one of --switch-back or --keep-head/);
    });

    it("passes the stale-read guard and active-work acknowledgement through", () => {
      const plan = expectExecutePlan(buildCliPlan([
        "lane",
        "drift",
        "resolve",
        "lane-3",
        "--keep-head",
        "--expected-head",
        "hotfix-auth",
        "--force",
      ]));
      expect(plan.steps[0]?.params).toMatchObject({
        arguments: {
          action: "resolveBranchDrift",
          args: {
            laneId: "lane-3",
            resolution: "keep-head",
            expectedHeadBranchRef: "hotfix-auth",
            acknowledgeActiveWork: true,
          },
        },
      });
    });
  });

  it("routes chat send through the normalized message primitive", () => {
    const executePlan = expectExecutePlan(buildCliPlan([
      "chat",
      "send",
      "chat-1",
      "--text",
      "keep going",
    ]));

    expect(executePlan.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "messageSession",
        args: {
          sessionId: "chat-1",
          text: "keep going",
          kind: "auto",
        },
      },
    });
  });

  it("builds chat steer as an explicit steer action", () => {
    const executePlan = expectExecutePlan(buildCliPlan([
      "chat",
      "steer",
      "chat-1",
      "--text",
      "use this context",
    ]));

    expect(executePlan.label).toBe("chat steer");
    expect(executePlan.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "steer",
        args: {
          sessionId: "chat-1",
          text: "use this context",
        },
      },
    });
  });

  it("passes chat steer --dispatch through without restating provider rules", () => {
    // The host owns which providers honor which active-turn dispatch mode
    // (`ACTIVE_TURN_DISPATCH_MODES`), so the CLI forwards the mode verbatim for
    // every provider — Cursor's "interrupt" must not be filtered out here.
    const interrupt = expectExecutePlan(buildCliPlan([
      "chat",
      "steer",
      "chat-1",
      "--text",
      "switch to the other repro",
      "--dispatch",
      "interrupt",
    ]));
    expect(interrupt.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "steer",
        args: { sessionId: "chat-1", text: "switch to the other repro", dispatchMode: "interrupt" },
      },
    });

    const inline = expectExecutePlan(buildCliPlan([
      "chat", "steer", "chat-1", "--text", "context", "--dispatch-mode", "inline",
    ]));
    expect(inline.steps[0]?.params).toMatchObject({
      arguments: { args: { dispatchMode: "inline" } },
    });

    const personal = expectExecutePlan(buildCliPlan([
      "chat", "steer", "personal-1", "--personal", "--text", "context", "--dispatch", "interrupt",
    ]));
    expect(personal.steps[0]).toMatchObject({
      params: { action: "steer", args: { sessionId: "personal-1", text: "context", dispatchMode: "interrupt" } },
    });

    // Omitting the flag stages the message, so no mode reaches the host.
    const staged = expectExecutePlan(buildCliPlan([
      "chat", "steer", "chat-1", "--text", "context",
    ]));
    expect(
      (staged.steps[0]?.params as { arguments?: { args?: Record<string, unknown> } })?.arguments?.args,
    ).not.toHaveProperty("dispatchMode");

    expect(() => buildCliPlan([
      "chat", "steer", "chat-1", "--text", "context", "--dispatch", "queue",
    ])).toThrow(/stages the message for the next turn/);
    expect(() => buildCliPlan([
      "chat", "steer", "chat-1", "--text", "context", "--dispatch", "later",
    ])).toThrow(/must be inline or interrupt/);
  });

  it("routes queue-aware interruption and recovery for project and personal chats", () => {
    const stopOnly = expectExecutePlan(buildCliPlan([
      "chat",
      "interrupt",
      "chat-1",
      "--keep-queue",
    ]));
    expect(stopOnly.label).toBe("chat interrupt");
    expect(stopOnly.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "interrupt",
        args: { sessionId: "chat-1", mode: "stop_only" },
      },
    });

    const restore = expectExecutePlan(buildCliPlan([
      "chat",
      "restore-queue",
      "chat-1",
      "recovery-1",
    ]));
    expect(restore.label).toBe("chat restore cancelled queue");
    expect(restore.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "restoreCancelledQueue",
        args: { sessionId: "chat-1", recoveryId: "recovery-1" },
      },
    });

    const personalStop = expectExecutePlan(buildCliPlan([
      "chat",
      "stop",
      "personal-1",
      "--personal",
      "--mode",
      "stop_and_clear",
    ]));
    expect(personalStop.machineOnly).toBe(true);
    expect(personalStop.steps[0]?.params).toEqual({
      action: "interrupt",
      args: { sessionId: "personal-1", mode: "stop_and_clear" },
    });

    const personalRestore = expectExecutePlan(buildCliPlan([
      "chat",
      "undo-stop",
      "personal-1",
      "--personal",
      "--recovery",
      "recovery-2",
    ]));
    expect(personalRestore.steps[0]?.params).toEqual({
      action: "restoreCancelledQueue",
      args: { sessionId: "personal-1", recoveryId: "recovery-2" },
    });

    expect(() => buildCliPlan([
      "chat",
      "interrupt",
      "chat-1",
      "--keep-queue",
      "--clear-queue",
    ])).toThrow(/Use only one of --keep-queue or --clear-queue/);
    expect(() => buildCliPlan([
      "chat",
      "interrupt",
      "chat-1",
      "--arg",
      "mode=discard_everything",
    ])).toThrow(/--mode must be/);
    expect(() => buildCliPlan([
      "chat",
      "restore-queue",
      "chat-1",
    ])).toThrow(/recoveryId/);

    const stopTask = expectExecutePlan(buildCliPlan([
      "chat",
      "stop-task",
      "chat-1",
      "task-A",
    ]));
    expect(stopTask.label).toBe("chat stop task");
    expect(stopTask.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "stopTask",
        args: { sessionId: "chat-1", taskId: "task-A" },
      },
    });

    const personalStopTask = expectExecutePlan(buildCliPlan([
      "chat",
      "stop-task",
      "personal-1",
      "--personal",
      "--task",
      "task-B",
    ]));
    expect(personalStopTask.machineOnly).toBe(true);
    expect(personalStopTask.steps[0]?.params).toEqual({
      action: "stopTask",
      args: { sessionId: "personal-1", taskId: "task-B" },
    });

    const stopTaskFlagFirst = expectExecutePlan(buildCliPlan([
      "chat",
      "stop-task",
      "--task",
      "task-A",
      "chat-1",
    ]));
    expect(stopTaskFlagFirst.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "stopTask",
        args: { sessionId: "chat-1", taskId: "task-A" },
      },
    });

    const personalStopTaskFlagFirst = expectExecutePlan(buildCliPlan([
      "chat",
      "stop-task",
      "--personal",
      "--task",
      "task-B",
      "personal-1",
    ]));
    expect(personalStopTaskFlagFirst.machineOnly).toBe(true);
    expect(personalStopTaskFlagFirst.steps[0]?.params).toEqual({
      action: "stopTask",
      args: { sessionId: "personal-1", taskId: "task-B" },
    });
  });

  it("routes chat demote, promote, and keep-reporting to spawn-kind actions", () => {
    const demote = expectExecutePlan(buildCliPlan(["chat", "demote", "chat-1"]));
    expect(demote.label).toBe("chat demote");
    expect(demote.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "setSpawnKind",
        args: { sessionId: "chat-1", spawnKind: "peer" },
      },
    });

    const promote = expectExecutePlan(buildCliPlan(["chat", "promote", "chat-1"]));
    expect(promote.label).toBe("chat promote");
    expect(promote.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "setSpawnKind",
        args: { sessionId: "chat-1", spawnKind: "subagent" },
      },
    });

    const keep = expectExecutePlan(buildCliPlan(["chat", "keep-reporting", "chat-1"]));
    expect(keep.label).toBe("chat keep-reporting");
    expect(keep.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "dismissSubagentTakeoverPrompt",
        args: { sessionId: "chat-1" },
      },
    });

    const envDemote = withEnv({ ADE_CHAT_SESSION_ID: "env-chat" }, () =>
      expectExecutePlan(buildCliPlan(["chat", "demote"])));
    expect(envDemote.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "setSpawnKind",
        args: { sessionId: "env-chat", spawnKind: "peer" },
      },
    });
  });

  it.each([
    ["wait", "wait"],
    ["nudge", "nudge"],
    ["retry", "retry_same_runtime"],
    ["resume", "restart_resume"],
  ] as const)("maps chat recovery action %s to %s", (cliAction, action) => {
    const plan = buildCliPlan([
      "chat",
      "recover",
      "chat-1",
      "--turn",
      "turn-1",
      "--action",
      cliAction,
    ]);

    expect(plan).toEqual({
      kind: "chat-recover",
      sessionId: "chat-1",
      turnId: "turn-1",
      action,
    });
  });

  it("builds durable unprocessed-message resolution actions", () => {
    const runNext = expectExecutePlan(buildCliPlan([
      "chat",
      "resolve-unprocessed",
      "chat-1",
      "--steer",
      "steer-1",
      "--action",
      "run-next",
    ]));
    expect(runNext.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "resolveUnprocessedMessage",
        args: {
          sessionId: "chat-1",
          steerId: "steer-1",
          action: "run_next",
        },
      },
    });

    expect(() => buildCliPlan([
      "chat", "resolve-unprocessed", "chat-1", "--action", "dismiss",
    ])).toThrow(/steerId/);
    expect(() => buildCliPlan([
      "chat", "resolve-unprocessed", "chat-1", "--steer", "steer-1", "--action", "retry",
    ])).toThrow(/run-next or dismiss/);
  });

  it("rejects incomplete or unknown chat recovery requests", () => {
    expect(() => buildCliPlan([
      "chat", "recover", "chat-1", "--action", "wait",
    ])).toThrow(/turn id/);
    expect(() => buildCliPlan([
      "chat", "recover", "chat-1", "--turn", "turn-1", "--action", "replace",
    ])).toThrow(/wait, nudge, retry, or resume/);
  });

  posixIt("prefers provider-neutral recovery and falls back for an older Codex brain", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-chat-recover-sock-"));
    const socketPath = path.join(root, "ade.sock");
    const actions: Array<{ action: string; args: unknown }> = [];
    const stop = await startHeadlessRpcSocketServer({
      socketPath,
      createHandler: () => (async (request: any) => {
        if (request.method === "ade/initialize") return {};
        if (request.method === "ade/actions/call") {
          const action = request.params?.arguments?.action;
          const args = request.params?.arguments?.args;
          actions.push({ action, args });
          if (action === "recoverTurn") {
            throw new Error("Unknown chat action: recoverTurn");
          }
          if (action === "recoverCodexTurn") {
            return {
              domain: "chat",
              action,
              result: {
                turnId: "turn-1",
                action: "interrupt_retry_same_thread",
                status: "retrying",
              },
            };
          }
        }
        throw new Error(`Unexpected method: ${request.method}`);
      }) as any,
    });

    try {
      const result = await runCli([
        "--socket",
        socketPath,
        "chat",
        "recover",
        "chat-1",
        "--turn",
        "turn-1",
        "--action",
        "retry",
        "--json",
      ]);

      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.output)).toMatchObject({
        turnId: "turn-1",
        action: "retry_same_runtime",
        status: "retrying",
      });
      expect(actions).toEqual([
        {
          action: "recoverTurn",
          args: {
            sessionId: "chat-1",
            turnId: "turn-1",
            action: "retry_same_runtime",
          },
        },
        {
          action: "recoverCodexTurn",
          args: {
            sessionId: "chat-1",
            turnId: "turn-1",
            action: "interrupt_retry_same_thread",
          },
        },
      ]);
    } finally {
      stop?.();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  posixIt("carries the resolved projectId on desktop-socket action calls", async () => {
    // Regression: when the machine-runtime handshake fails (build-hash skew,
    // a role the daemon will not serve) the CLI falls back to the desktop
    // socket — which on a modern brain is the SAME multi-project runtime.
    // A bare pass-through there made every `ade/actions/call` fail with
    // "requires params.projectId", which is what an ADE-launched agent hit
    // when it ran `ade --socket browser status`.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-desktop-socket-project-"));
    const projectRoot = path.join(root, "project");
    fs.mkdirSync(projectRoot, { recursive: true });
    const runtimeSocketPath = path.join(root, "runtime.sock");
    const desktopSocketPath = path.join(root, "desktop.sock");
    const seen: Array<{ method: string; params: any }> = [];
    // A runtime that answers but will not serve this caller's role: the CLI
    // rejects it WITHOUT trying to spawn a replacement (spawning is gated on
    // `--socket` not being required), which is the fallback shape we want.
    const stopRuntime = await startHeadlessRpcSocketServer({
      socketPath: runtimeSocketPath,
      createHandler: () => (async (request: any) => {
        if (request.method === "ade/initialize") {
          return {
            runtimeInfo: {
              version: process.env.ADE_CLI_VERSION?.trim() || "0.0.0",
              defaultRole: "evaluator",
              projectRoot: null,
              pid: process.pid,
            },
          };
        }
        throw new Error(`Unexpected runtime method: ${request.method}`);
      }) as any,
    });
    const stopDesktop = await startHeadlessRpcSocketServer({
      socketPath: desktopSocketPath,
      createHandler: () => (async (request: any) => {
        seen.push({ method: request.method, params: request.params });
        if (request.method === "ade/initialize") return {};
        if (request.method === "projects.add") {
          return { projectId: "project-42", rootPath: request.params?.rootPath };
        }
        if (request.method === "ade/actions/call") {
          const projectId = request.params?.projectId;
          if (typeof projectId !== "string" || !projectId.trim()) {
            throw new Error("Method ade/actions/call requires params.projectId.");
          }
          return {
            domain: "built_in_browser",
            action: "getStatus",
            result: { visible: true, tabs: [] },
          };
        }
        throw new Error(`Unexpected method: ${request.method}`);
      }) as any,
    });

    try {
      // A bare `--socket` is exactly what the failing agent used: it demands a
      // socket without naming one, so the override is empty and the
      // machine-runtime branch is the one that gets tried first.
      const result = await withEnvAsync(
        {
          ADE_RUNTIME_SOCKET_PATH: runtimeSocketPath,
          ADE_RPC_SOCKET_PATH: desktopSocketPath,
          ADE_RPC_URL: undefined,
          ADE_PROJECT_ROOT: projectRoot,
          ADE_WORKSPACE_ROOT: projectRoot,
          ADE_DEFAULT_ROLE: "agent",
        },
        () => runCli(["--socket", "browser", "status", "--json"]),
      );

      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.output)).toMatchObject({ visible: true, tabs: [] });
      const actionCalls = seen.filter((entry) => entry.method === "ade/actions/call");
      expect(actionCalls).toHaveLength(1);
      expect(actionCalls[0]?.params?.projectId).toBe("project-42");
      expect(seen.some((entry) => entry.method === "projects.add")).toBe(true);
      // Machine-scoped methods must stay unscoped, exactly as on runtime-socket.
      const initialize = seen.find((entry) => entry.method === "ade/initialize");
      expect(initialize?.params?.projectId).toBeUndefined();
    } finally {
      stopDesktop?.();
      stopRuntime?.();
      try {
        fs.rmSync(root, { recursive: true, force: true });
      } catch {
        // Unix sockets can outlive the server handle on macOS; the temp dir is
        // disposable either way.
      }
    }
  });

  posixIt("stays a bare pass-through on a desktop socket with no project registry", async () => {
    // A genuinely legacy single-project desktop socket has no `projects.add`.
    // Failing to register must not fail the command.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-desktop-socket-legacy-"));
    const projectRoot = path.join(root, "project");
    fs.mkdirSync(projectRoot, { recursive: true });
    const runtimeSocketPath = path.join(root, "runtime.sock");
    const desktopSocketPath = path.join(root, "desktop.sock");
    const seen: Array<{ method: string; params: any }> = [];
    // A runtime that answers but will not serve this caller's role: the CLI
    // rejects it WITHOUT trying to spawn a replacement (spawning is gated on
    // `--socket` not being required), which is the fallback shape we want.
    const stopRuntime = await startHeadlessRpcSocketServer({
      socketPath: runtimeSocketPath,
      createHandler: () => (async (request: any) => {
        if (request.method === "ade/initialize") {
          return {
            runtimeInfo: {
              version: process.env.ADE_CLI_VERSION?.trim() || "0.0.0",
              defaultRole: "evaluator",
              projectRoot: null,
              pid: process.pid,
            },
          };
        }
        throw new Error(`Unexpected runtime method: ${request.method}`);
      }) as any,
    });
    const stopDesktop = await startHeadlessRpcSocketServer({
      socketPath: desktopSocketPath,
      createHandler: () => (async (request: any) => {
        seen.push({ method: request.method, params: request.params });
        if (request.method === "ade/initialize") return {};
        if (request.method === "projects.add") {
          throw new Error("Method not found: projects.add");
        }
        if (request.method === "ade/actions/call") {
          return {
            domain: "built_in_browser",
            action: "getStatus",
            result: { visible: false, tabs: [] },
          };
        }
        throw new Error(`Unexpected method: ${request.method}`);
      }) as any,
    });

    try {
      const result = await withEnvAsync(
        {
          ADE_RUNTIME_SOCKET_PATH: runtimeSocketPath,
          ADE_RPC_SOCKET_PATH: desktopSocketPath,
          ADE_RPC_URL: undefined,
          ADE_PROJECT_ROOT: projectRoot,
          ADE_WORKSPACE_ROOT: projectRoot,
          ADE_DEFAULT_ROLE: "agent",
        },
        () => runCli(["--socket", "browser", "status", "--json"]),
      );

      expect(result.exitCode).toBe(0);
      const actionCalls = seen.filter((entry) => entry.method === "ade/actions/call");
      expect(actionCalls).toHaveLength(1);
      expect(actionCalls[0]?.params?.projectId).toBeUndefined();
    } finally {
      stopDesktop?.();
      stopRuntime?.();
      try {
        fs.rmSync(root, { recursive: true, force: true });
      } catch {
        // Unix sockets can outlive the server handle on macOS; the temp dir is
        // disposable either way.
      }
    }
  });

  posixIt("writes the captured screenshot to --out and reports where it landed", async () => {
    // Regression: `browser screenshot --out shot.png` exited 0 and wrote
    // nothing, because the CLI dropped the flag and never copied the daemon's
    // dataUrl to the caller's machine.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-browser-shot-"));
    const projectRoot = path.join(root, "project");
    fs.mkdirSync(projectRoot, { recursive: true });
    const runtimeSocketPath = path.join(root, "runtime.sock");
    const desktopSocketPath = path.join(root, "desktop.sock");
    const outPath = path.join(root, "shot.png");
    const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const stopRuntime = await startHeadlessRpcSocketServer({
      socketPath: runtimeSocketPath,
      createHandler: () => (async (request: any) => {
        if (request.method === "ade/initialize") {
          return {
            runtimeInfo: {
              version: process.env.ADE_CLI_VERSION?.trim() || "0.0.0",
              defaultRole: "evaluator",
              projectRoot: null,
              pid: process.pid,
            },
          };
        }
        throw new Error(`Unexpected runtime method: ${request.method}`);
      }) as any,
    });
    const stopDesktop = await startHeadlessRpcSocketServer({
      socketPath: desktopSocketPath,
      createHandler: () => (async (request: any) => {
        if (request.method === "ade/initialize") return {};
        if (request.method === "projects.add") {
          return { projectId: "project-42", rootPath: request.params?.rootPath };
        }
        if (request.method === "ade/actions/call") {
          return {
            domain: "built_in_browser",
            action: "captureScreenshot",
            result: {
              dataUrl: `data:image/png;base64,${image.toString("base64")}`,
              width: 2,
              height: 3,
            },
          };
        }
        throw new Error(`Unexpected method: ${request.method}`);
      }) as any,
    });

    try {
      const result = await withEnvAsync(
        {
          ADE_RUNTIME_SOCKET_PATH: runtimeSocketPath,
          ADE_RPC_SOCKET_PATH: desktopSocketPath,
          ADE_RPC_URL: undefined,
          ADE_PROJECT_ROOT: projectRoot,
          ADE_WORKSPACE_ROOT: projectRoot,
          ADE_DEFAULT_ROLE: "agent",
        },
        () => runCli(["--socket", "browser", "screenshot", "--tab", "t1", "--out", outPath, "--text"]),
      );

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain(outPath);
      expect(fs.readFileSync(outPath)).toEqual(image);

      // Text mode without --out saves a private temp file instead of writing to
      // the caller's cwd.
      const textResult = await withEnvAsync(
        {
          ADE_RUNTIME_SOCKET_PATH: runtimeSocketPath,
          ADE_RPC_SOCKET_PATH: desktopSocketPath,
          ADE_RPC_URL: undefined,
          ADE_PROJECT_ROOT: projectRoot,
          ADE_WORKSPACE_ROOT: projectRoot,
          ADE_DEFAULT_ROLE: "agent",
        },
        () => runCli(["--socket", "browser", "screenshot", "--tab", "t1", "--text"]),
      );
      expect(textResult.exitCode).toBe(0);
      const savedMatch = /saved\s+(\S+)/.exec(textResult.output);
      expect(savedMatch).toBeTruthy();
      const tempPath = savedMatch![1]!;
      try {
        expect(fs.readFileSync(tempPath)).toEqual(image);
      } finally {
        fs.rmSync(path.dirname(tempPath), { recursive: true, force: true });
      }
    } finally {
      stopDesktop?.();
      stopRuntime?.();
      try {
        fs.rmSync(root, { recursive: true, force: true });
      } catch {
        // Unix sockets can outlive the server handle on macOS.
      }
    }
  });

  it.each([
    ["filters by provider", ["chat", "models", "--provider", "codex"], { provider: "codex" }],
    ["requests the complete inventory when provider is omitted", ["chat", "models"], {}],
  ])("builds chat models: %s", (_name, argv, args) => {
    const executePlan = expectExecutePlan(buildCliPlan(argv));

    expect(executePlan.label).toBe("chat models");
    expect(executePlan.steps[0]?.params).toMatchObject({
      arguments: { domain: "chat", action: "getAvailableModels", args },
    });
  });

  it("renders the typed chat model inventory as a table for --text and leaves --json raw", () => {
    expect(inferFormatter(expectExecutePlan(buildCliPlan(["chat", "models"])))).toBe("chat-models");
    expect(inferFormatter(expectExecutePlan(buildCliPlan([
      "chat",
      "models",
      "--personal",
    ])))).toBe("chat-models");

    const models = [
      {
        id: "claude-opus-5",
        displayName: "Claude Opus 5",
        isDefault: true,
        modelId: "anthropic/claude-opus-5",
        family: "anthropic",
      },
      {
        id: "gpt-5.5",
        displayName: "GPT-5.5",
        isDefault: false,
        modelId: "openai/gpt-5.5",
        family: "openai",
      },
    ];

    const text = formatOutput(models, {
      ...baseResolveOpts(),
      projectRoot: null,
      workspaceRoot: null,
      text: true,
    }, "chat-models");
    expect(text).toContain("PROVIDER");
    expect(text).toContain("MODEL ID");
    expect(text).toContain("LABEL");
    expect(text).toContain("FAMILY");
    expect(text).toContain("claude");
    expect(text).toContain("anthropic/claude-opus-5");
    expect(text).toContain("Claude Opus 5");
    expect(text).toContain("anthropic");
    expect(text).toContain("codex");
    expect(text).toContain("openai/gpt-5.5");
    // `--json` is the machine contract: the wire shape is untouched.
    expect(formatOutput(models, {
      ...baseResolveOpts(),
      projectRoot: null,
      workspaceRoot: null,
      text: false,
    }, "chat-models")).toBe(`${JSON.stringify(models, null, 0)}\n`);
  });

  it("builds chat message with an explicit routing kind", () => {
    const executePlan = expectExecutePlan(buildCliPlan([
      "chat",
      "message",
      "chat-1",
      "--kind",
      "interrupt-replace",
      "--text",
      "stop and use this direction",
    ]));

    expect(executePlan.label).toBe("chat message");
    expect(executePlan.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "messageSession",
        args: {
          sessionId: "chat-1",
          text: "stop and use this direction",
          kind: "interrupt-replace",
        },
      },
    });
  });

  it("builds chat wait as a bounded state wait", () => {
    const plan = buildCliPlan([
      "chat",
      "wait",
      "chat-1",
      "--for",
      "awaiting-input",
      "--timeout-ms",
      "120000",
      "--poll-interval-ms",
      "500",
    ]);

    expect(plan).toMatchObject({
      kind: "chat-wait",
      sessionId: "chat-1",
      waitFor: "awaiting-input",
      timeoutMs: 120000,
      pollIntervalMs: 500,
    });
  });

  it("parses chat session ids after value flags", () => {
    const plan = buildCliPlan([
      "chat",
      "wait",
      "--for",
      "idle",
      "chat-1",
    ]);

    expect(plan).toMatchObject({
      kind: "chat-wait",
      sessionId: "chat-1",
      waitFor: "idle",
    });
  });

  it("defaults chat wait to idle and accepts a positional wait target", () => {
    expect(buildCliPlan(["chat", "wait", "chat-1"])).toMatchObject({
      kind: "chat-wait",
      sessionId: "chat-1",
      waitFor: "idle",
    });

    expect(buildCliPlan(["chat", "wait", "chat-1", "terminal"])).toMatchObject({
      kind: "chat-wait",
      sessionId: "chat-1",
      waitFor: "terminal",
    });
  });

  posixIt("chat wait falls back to turn status for a completed CLI child", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-chat-wait-child-"));
    const socketPath = path.join(root, "ade.sock");
    const actions: string[] = [];
    const stop = await startHeadlessRpcSocketServer({
      socketPath,
      createHandler: () => (async (request: any) => {
        if (request.method === "ade/initialize") return {};
        if (request.method === "projects.add") return { ok: true };
        if (request.method === "ade/actions/call") {
          const action = request.params?.arguments?.action;
          actions.push(action);
          if (action === "getSessionSummary") return { domain: "chat", action, result: null };
          if (action === "getTurnStatus") {
            return {
              domain: "chat",
              action,
              result: {
                sessionId: "cli-child-1",
                phase: "idle",
                cliSession: { status: "completed", endedAt: "2026-09-24T12:00:00.000Z" },
              },
            };
          }
        }
        throw new Error(`Unexpected method: ${request.method}`);
      }) as any,
    });

    try {
      const result = await runCli([
        "--socket", socketPath,
        "--project-root", root,
        "chat", "wait", "cli-child-1", "--for", "terminal", "--timeout-ms", "100", "--json",
      ]);
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.output)).toMatchObject({
        ok: true,
        sessionId: "cli-child-1",
        waitFor: "terminal",
        summary: { phase: "idle", cliSession: { status: "completed" } },
      });
      // This brain has no `chat.waitFor`, so the CLI polls; a CLI child has no
      // chat summary and answers through its turn status.
      expect(actions).toContain("getTurnStatus");
    } finally {
      stop?.();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects --prompt together with --no-kickoff on chat create", () => {
    expect(() =>
      buildCliPlan([
        "chat",
        "create",
        "--lane",
        "lane-1",
        "--prompt",
        "Fix the tests",
        "--no-kickoff",
      ]),
    ).toThrow(/--no-kickoff cannot be used with --prompt/);
    expect(() =>
      buildCliPlan([
        "chat",
        "create",
        "--lane",
        "lane-1",
        "--from-linear-issue",
        "ENG-431",
        "--prompt",
        "Fix the tests",
        "--no-kickoff",
      ]),
    ).toThrow(/--no-kickoff cannot be used with --prompt/);
  });

  it("rejects --print=value on chat send", () => {
    expect(() => buildCliPlan([
      "chat",
      "send",
      "chat-1",
      "--print=true",
      "--text",
      "Hello",
    ])).toThrow(/--print must be set at session creation time/);
  });

  it("formats chat transcript reads as role-separated text", () => {
    const text = formatOutput(
      [
        { role: "user", text: "hello", timestamp: "2026-06-29T12:00:00.000Z" },
        { role: "assistant", text: "hi", timestamp: "2026-06-29T12:00:01.000Z" },
      ],
      { ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true },
      "chat-read",
    );

    expect(text).toContain("DAEX chat transcript");
    expect(text).toContain("user 2026-06-29T12:00:00.000Z");
    expect(text).toContain("hello");
    expect(text).toContain("assistant 2026-06-29T12:00:01.000Z");
  });

  it("keeps --text a global output switch, not a value carrier", () => {
    // Regression: the `ade browser` value-flag table was merged into the
    // CLI-global carrier set, so `--text` swallowed the sessionId after it and
    // `session show` silently fell back to the ambient chat session.
    const sessionShow = buildCliPlan(["session", "show", "--text", "s1"]);
    expect(sessionShow.kind).toBe("execute");
    if (sessionShow.kind !== "execute") return;
    expect(
      (sessionShow.steps[0]?.params as { arguments?: { args?: Record<string, unknown> } })
        ?.arguments?.args,
    ).toMatchObject({ sessionId: "s1" });

    const chatShow = buildCliPlan(["chat", "show", "--text", "s1"]);
    expect(chatShow.kind).toBe("execute");
    if (chatShow.kind !== "execute") return;
    expect(chatShow.steps[0]?.params).toMatchObject({
      arguments: { domain: "chat", action: "getSessionSummary", argsList: ["s1"] },
    });

    const chatSend = buildCliPlan(["chat", "send", "--text", "s1", "hello"]);
    expect(chatSend.kind).toBe("execute");
    if (chatSend.kind !== "execute") return;
    expect(
      (chatSend.steps[0]?.params as { arguments?: { args?: Record<string, unknown> } })
        ?.arguments?.args,
    ).toMatchObject({ sessionId: "s1" });
  });

  it("builds chat show as a session summary and chat status as turn status", () => {
    const show = buildCliPlan(["chat", "show", "chat-1"]);
    expect(show.kind).toBe("execute");
    if (show.kind !== "execute") return;
    expect(show.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "getSessionSummary",
        argsList: ["chat-1"],
      },
    });
    expect(show.formatter).toBe("chat-summary");
    expect(formatOutput({
      sessionId: "chat-1",
      provider: "codex",
      model: "gpt-5.6",
      codexEffectiveCollaborationMode: "plan",
      activityStatus: {
        value: "testing",
        source: "agent",
        updatedAt: "2026-09-22T12:00:00.000Z",
      },
    }, { text: true } as any, inferFormatter(show))).toMatch(/collaboration mode\s+plan\s+activity\s+Testing/);

    const status = buildCliPlan(["chat", "status", "--session-id", "chat-2"]);
    expect(status.kind).toBe("execute");
    if (status.kind !== "execute") return;
    expect(status.formatter).toBe("chat-status");
    expect(status.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "getTurnStatus",
        argsList: ["chat-2"],
      },
    });
    // Second step: the session summary carries `usageLimitResume`. It is optional
    // so a brain too old to answer it still reports the turn phase.
    expect(status.steps[1]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "getSessionSummary",
        argsList: ["chat-2"],
      },
    });
    expect(status.steps[1]?.optional).toBe(true);
    expect(status.exitCodeFromResult?.({ phase: "running", sessionId: "chat-2" })).toBe(0);
    expect(status.exitCodeFromResult?.({ phase: "idle", sessionId: "chat-2" })).toBe(1);
    expect(status.exitCodeFromResult?.({ phase: "blocked", sessionId: "chat-2" })).toBe(2);
    // The turn status stays flat once the summary enrichment is merged in, so
    // the phase — and the exit code — are still read off the top level.
    expect(status.exitCodeFromResult?.({
      phase: "blocked",
      sessionId: "chat-2",
      usageLimitResume: { state: "armed" },
      timeZone: "America/New_York",
    })).toBe(2);
  });

  function chatStatusConnectionStub() {
    return {
      mode: "runtime-socket" as const,
      projectRoot: "/unused",
      workspaceRoot: "/unused",
      socketPath: "/tmp/ade.sock",
      request: async () => null,
      close: () => {},
    };
  }

  it("builds chat resume-now (and its 'resume' alias) as chat.resumeUsageLimitNow", () => {
    for (const verb of ["resume-now", "resume"]) {
      const plan = buildCliPlan(["chat", verb, "chat-9"]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") return;
      expect(plan.label).toBe("chat resume-now");
      expect(plan.formatter).toBe("chat-resume-now");
      expect(inferFormatter(plan)).toBe("chat-resume-now");
      expect(plan.steps[0]?.params).toEqual({
        name: "run_ade_action",
        arguments: {
          domain: "chat",
          action: "resumeUsageLimitNow",
          args: { sessionId: "chat-9" },
        },
      });
      // `ok: false` means the host found no live limit: a failed request.
      expect(plan.exitCodeFromResult?.({ ok: true, turnId: "turn-3" })).toBe(0);
      expect(plan.exitCodeFromResult?.({ result: { ok: true, turnId: "turn-3" } })).toBe(0);
      expect(plan.exitCodeFromResult?.({ ok: false, reason: "No usage limit is live." })).toBe(1);
      expect(plan.exitCodeFromResult?.({})).toBe(1);
    }
  });

  it("builds chat launch as one chat.startLaunch the brain's parser accepts", () => {
    const launchId = "6F1C2B7A-0000-4000-8000-000000000001";
    const plan = buildCliPlan([
      "chat", "launch", "fix", "the", "flaky", "test",
      "--provider", "claude", "--model", "anthropic/claude-opus-5", "--effort", "high",
      "--permissions", "full-auto", "--fast", "--from", "origin/main", "--on", "local", "--lane-name", "flaky-test",
      "--launch-id", launchId, "--wait", "--timeout-ms", "5000",
    ]);
    expect(plan.kind).toBe("chat-launch");
    if (plan.kind !== "chat-launch") return;
    expect(plan.wait).toBe(true);
    expect(plan.timeoutMs).toBe(5000);
    expect(plan.launchArgs).toMatchObject({
      kind: "chat",
      mode: "background",
      launchId: launchId.toLowerCase(),
      prompt: "fix the flaky test",
      laneName: "flaky-test",
      laneConfig: { mode: "new", start: { from: "branch", branch: "main", on: "local" } },
      chat: {
        create: {
          provider: "claude",
          model: "anthropic/claude-opus-5",
          reasoningEffort: "high",
          permissionMode: "full-auto",
          fastMode: true,
        },
        message: { text: "fix the flaky test" },
      },
    });
    expect(typeof plan.launchArgs.laneId).toBe("string");
    const parsed = parseChatLaunchArgs(plan.launchArgs);
    expect(parsed.launchId).toBe(launchId.toLowerCase());
    expect(parsed.laneId).toBe(plan.launchArgs.laneId);
    expect(parsed.laneConfig).toEqual({ mode: "new", start: { from: "branch", branch: "main", on: "local" } });
    expect(parsed.chat?.create).toMatchObject({ provider: "claude", reasoningEffort: "high", fastMode: true });
    expect(parsed.chat?.message.text).toBe("fix the flaky test");
  });

  it("chat launch generates fresh ids, defaults to codex, and validates its inputs (a model is required)", () => {
    const model = ["--model", "openai/gpt-5.6-sol"];
    const first = buildCliPlan(["chat", "launch", "--prompt", "hello", ...model]);
    const second = buildCliPlan(["chat", "launch", "--prompt", "hello", ...model]);
    if (first.kind !== "chat-launch" || second.kind !== "chat-launch") throw new Error("expected chat-launch");
    // No lane flags: the brain applies the saved defaults and names the lane.
    expect(first.launchArgs.laneConfig).toBeUndefined();
    const existing = buildCliPlan(["chat", "launch", "hello", "--existing-branch", "origin/topic", ...model]);
    if (existing.kind !== "chat-launch") throw new Error("expected chat-launch");
    expect(existing.launchArgs.laneConfig).toEqual({ mode: "existing", branchRef: "origin/topic" });
    const partial = buildCliPlan(["chat", "launch", "hello", "--on", "local", ...model]);
    if (partial.kind !== "chat-launch") throw new Error("expected chat-launch");
    // A partial start is completed from the saved defaults at launch time.
    expect(partial.startOverrides).toEqual({ on: "local" });
    expect(partial.launchArgs.laneConfig).toBeUndefined();
    expect(() => buildCliPlan(["chat", "launch", "hello", "--existing-branch", "topic", "--from", "main", ...model])).toThrow(/cannot be combined/);
    expect(() => buildCliPlan(["chat", "launch", "hello", "--base", "main", ...model])).toThrow(/Unsupported/);
    const auto = buildCliPlan(["new", "chat", "--auto-create-lane", "--existing-branch", "topic", "--no-parent", ...model]);
    if (auto.kind !== "execute") throw new Error("expected execute");
    const create = auto.steps[0]?.params;
    expect(typeof create === "function" ? create({}) : create).toMatchObject({ name: "import_lane", arguments: { branchRef: "topic" } });
    expect(first.wait).toBe(false);
    expect(first.launchArgs.launchId).not.toBe(second.launchArgs.launchId);
    expect((first.launchArgs.chat as { create: { provider: string } }).create.provider).toBe("codex");
    expect(() => buildCliPlan(["chat", "launch"])).toThrow(/prompt/);
    // ADE never picks the model; the check runs on the merged plan, so the
    // --arg escape hatch counts too.
    expect(() => buildCliPlan(["chat", "launch", "hi"])).toThrow(/Pass --model/);
    expect(buildCliPlan(["chat", "launch", "hi", "--arg", "chat.create.model=openai/gpt-5.6-sol"]).kind).toBe("chat-launch");
    expect(() => buildCliPlan(["chat", "launch", "hi", "--launch-id", "nope", ...model])).toThrow(/--launch-id must be a UUID/);
    expect(() => buildCliPlan(["chat", "launch", "hi", "--provider", "shell", ...model])).toThrow();
    const dryRun = buildCliPlan(["chat", "launch", "hi", "--print-config", ...model]);
    expect(dryRun.kind).toBe("static");
  });

  it.each([
    {
      label: "rejects malformed chat.create input",
      args: ["--arg", "chat.create=not-an-object"],
      error: /chat launch needs chat.create to be an object/,
    },
    {
      label: "lets the top-level provider override --provider",
      args: ["--provider", "claude", "--arg", "provider=antigravity"],
      provider: "antigravity",
    },
    {
      label: "lets chat.create.provider override --provider",
      args: ["--provider", "claude", "--arg", "chat.create.provider=antigravity"],
      provider: "antigravity",
    },
    {
      label: "rejects two disagreeing provider overrides",
      args: ["--arg", "provider=claude", "--arg", "chat.create.provider=antigravity"],
      error: /disagree/,
    },
  ])("chat launch $label", ({ args, error, provider }) => {
    const build = () => buildCliPlan(["chat", "launch", "prompt", "--model", "gemini-3-pro", "--print-config", ...args]);
    if (error) {
      expect(build).toThrow(error);
      return;
    }
    const plan = build();
    if (plan.kind !== "static") throw new Error("expected a dry-run plan");
    expect(plan.value).toMatchObject({
      input: {
        provider,
        chat: { create: { provider } },
      },
    });
  });

  it("builds chat launches / launch-status / launch-cancel over the launch actions", () => {
    const list = buildCliPlan(["chat", "launches"]);
    if (list.kind !== "execute") throw new Error("expected execute");
    expect(list.formatter).toBe("chat-launches");
    expect(list.steps[0]?.params).toMatchObject({ arguments: { domain: "chat", action: "listLaunches" } });
    for (const [verb, action] of [["launch-status", "getLaunch"], ["launch-cancel", "cancelLaunch"]] as const) {
      const plan = buildCliPlan(["chat", verb, "launch-1"]);
      if (plan.kind !== "execute") throw new Error("expected execute");
      expect(plan.formatter).toBe("chat-launch");
      expect(plan.steps[0]?.params).toEqual({
        name: "run_ade_action",
        arguments: { domain: "chat", action, args: { launchId: "launch-1" } },
      });
      expect(plan.exitCodeFromResult?.({ launchId: "launch-1", phase: "running" })).toBe(0);
      expect(plan.exitCodeFromResult?.(null)).toBe(1);
    }
    const byFlag = buildCliPlan(["chat", "launch-status", "--launch-id", "launch-2"]);
    if (byFlag.kind !== "execute") throw new Error("expected execute");
    expect(byFlag.steps[0]?.params).toMatchObject({ arguments: { args: { launchId: "launch-2" } } });
  });

  it("formats a chat launch snapshot and the launch list compactly", () => {
    const snapshot = {
      launchId: "l-1",
      phase: "running",
      laneId: "lane-1",
      laneName: "flaky-test",
      baseRef: "origin/main",
      sessionId: "l-1",
      title: "Fix flaky test",
      stages: [
        { id: "fetch", status: "done", percent: null },
        { id: "checkout", status: "running", percent: 42.4 },
        { id: "agent", status: "pending", percent: null },
      ],
      queuedMessages: [],
      error: null,
    };
    const text = formatChatLaunch(snapshot);
    expect(text).toContain("DAEX chat launch l-1 · running");
    expect(text).toContain("fetch done · checkout running 42% · agent pending");
    expect(text).toContain("flaky-test (lane-1)");
    expect(formatChatLaunch({ ok: false, error: "timed_out", elapsedMs: 5000, launch: snapshot })).toContain("timed out after 5000ms");
    expect(formatChatLaunch(null)).toContain("(no launch)");
    expect(formatChatLaunches([snapshot])).toContain("flaky-test");
    expect(formatChatLaunches([])).toContain("(no launches)");
  });

  it("builds chat continue-on-account as chat.continueUsageLimitOnAlternate", () => {
    const plan = buildCliPlan(["chat", "continue-on-account", "chat-9"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.label).toBe("chat continue-on-account");
    expect(plan.formatter).toBe("chat-continue-on-account");
    expect(inferFormatter(plan)).toBe("chat-continue-on-account");
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "continueUsageLimitOnAlternate",
        args: { sessionId: "chat-9" },
      },
    });
    expect(plan.exitCodeFromResult?.({ ok: true, sessionId: "chat-10" })).toBe(0);
    expect(plan.exitCodeFromResult?.({ ok: false, reason: "no_alternate_account" })).toBe(1);
  });

  it.each([
    [["chat", "switch-account", "chat-9", "--account", "work"]],
    [["chat", "switch-account", "--account", "work", "chat-9"]],
  ])("builds chat switch-account as chat.switchAccount whatever the argument order (%j)", (argv) => {
    const plan = buildCliPlan(argv);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(inferFormatter(plan)).toBe("chat-switch-account");
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "chat", action: "switchAccount", args: { sessionId: "chat-9", instanceId: "work" } },
    });
    expect(plan.exitCodeFromResult?.({ ok: true, instanceId: "work" })).toBe(0);
    expect(plan.exitCodeFromResult?.({ ok: false, reason: "busy", message: "Wait for this turn to finish." })).toBe(1);
  });

  it("formats chat continue-on-account as the chat it continues on, or the host's refusal", () => {
    expect(formatChatContinueOnAccount({ ok: true, sessionId: "chat-10" }))
      .toBe("Continuing on the other account · chat chat-10");
    expect(formatChatContinueOnAccount({
      ok: false,
      reason: "no_alternate_account",
      message: "No other account has room for this chat.",
    })).toBe("No other account has room for this chat.");
    expect(formatChatContinueOnAccount({ ok: false })).toBe("No other account can take this chat.");
  });

  it("formats chat resume-now as a sent turn, or a one-line reason when it was refused", () => {
    expect(formatChatResumeNow({ ok: true, turnId: "turn-3" })).toBe("Resume sent · turn turn-3");
    expect(formatChatResumeNow({ result: { ok: true, turnId: null } })).toBe("Resume sent · turn pending");
    // `message` is the host's ready-to-render sentence; `reason` is the refusal
    // CODE, so it is only a fallback for a brain that sent no message.
    expect(formatChatResumeNow({
      ok: false,
      reason: "no_live_usage_limit",
      message: "No usage limit is live\n for chat-9.",
    })).toBe("No usage limit is live for chat-9.");
    expect(formatChatResumeNow({ ok: false, reason: "resume_in_flight" })).toBe("resume_in_flight");
    expect(formatChatResumeNow({ ok: false })).toBe("No live usage limit to resume.");
  });

  it("prints one resume line per usage-limit state, from an injected clock", () => {
    const NOW = Date.parse("2026-09-07T23:28:30.000Z");
    const turn = { sessionId: "chat-1", phase: "idle", queuedMessageCount: 0, subagents: [] };
    // `chat status` renders one FLAT record: the turn status plus the summary
    // step's `usageLimitResume` / `timeZone` as siblings.
    const resume = (overrides: Record<string, unknown> = {}) => ({
      ...turn,
      usageLimitResume: {
        state: "armed",
        provider: "claude",
        fireAt: "2026-09-07T23:31:30.000Z",
        resetAt: "2026-09-07T23:30:00.000Z",
        scheduleId: "auto-resume:chat-1",
        attempts: 1,
        providerDetail: null,
        turnId: "turn-1",
        updatedAt: "2026-09-07T23:28:00.000Z",
        ...overrides,
      },
    });

    expect(formatChatStatus(resume(), NOW)).toContain(
      "  resume     resumes 2026-09-07T23:31:30.000Z (in 3 min) · usage limit · attempts 1/2",
    );
    expect(formatChatStatus(resume({ state: "resuming" }), NOW)).toContain(
      "  resume     resuming now · usage limit · attempts 1/2",
    );
    expect(formatChatStatus(resume({ state: "paused", attempts: 2 }), NOW)).toContain(
      "  resume     paused after 2 tries · turn auto-resume back on"
      + " to try at 2026-09-07T23:31:30.000Z (in 3 min)",
    );
    expect(formatChatStatus(resume({ state: "opted_out" }), NOW)).toContain(
      "  resume     won't auto-resume (opted out)",
    );
    expect(formatChatStatus(resume({ state: "no_reset", fireAt: null, resetAt: null }), NOW)).toContain(
      "  resume     usage limit · no reset time",
    );
    // A paused streak with no published reset still says what to do.
    expect(formatChatStatus(resume({ state: "paused", fireAt: null, resetAt: null }), NOW)).toContain(
      "turn auto-resume back on to try at the next reset",
    );
    // A past instant reads as elapsed rather than a negative countdown.
    expect(formatChatStatus(resume(), Date.parse("2026-09-07T23:41:30.000Z"))).toContain(
      "(10 min ago)",
    );
    // One unit table now, and only the long wording takes an `s`: a two-day wait
    // reads `in 2 days` (it printed `in 2 day`), while `min`/`hr`/`sec` never do.
    expect(formatChatStatus(
      resume({ fireAt: "2026-09-09T23:31:30.000Z", resetAt: null }),
      NOW,
    )).toContain("(in 2 days)");
    expect(formatChatResumeRelativeDelta("2026-09-08T23:31:30.000Z", NOW)).toBe("in 1 day");
    expect(formatChatResumeRelativeDelta("2026-09-07T23:29:30.000Z", NOW)).toBe("in 1 min");
    expect(formatChatResumeRelativeDelta("2026-09-08T01:31:30.000Z", NOW)).toBe("in 2 hr");
    expect(formatChatResumeRelativeDelta("2026-09-07T23:28:32.000Z", NOW)).toBe("now");
  });

  it("omits the resume line when no usage limit is live, and adds the brain zone when the host sends one", () => {
    const turn = { sessionId: "chat-1", phase: "idle", queuedMessageCount: 0, subagents: [] };
    expect(formatChatStatus(turn)).not.toContain("resume");
    expect(formatChatStatus({ ...turn, usageLimitResume: null })).not.toContain("resume");
    // An unrecognised state is not printed rather than rendered as a blank row.
    expect(formatChatStatus({ ...turn, usageLimitResume: { state: "wat" } }))
      .not.toContain("resume");
    // Old brain: the optional summary step contributed nothing at all.
    expect(formatChatStatus(turn)).toContain("IDLE");

    const withZone = formatChatStatus(
      {
        ...turn,
        timeZone: "America/New_York",
        usageLimitResume: {
          state: "armed",
          provider: "claude",
          fireAt: "2026-09-07T23:31:30.000Z",
          resetAt: null,
          scheduleId: null,
          attempts: 1,
          providerDetail: null,
          turnId: null,
          updatedAt: "2026-09-07T23:28:00.000Z",
        },
      },
      Date.parse("2026-09-07T23:28:30.000Z"),
    );
    expect(withZone).toContain("brain local");
    expect(withZone).toContain("(America/New_York)");
  });

  it("keeps the resume line in the header block, above the subagent tree", () => {
    const text = formatChatStatus(
      {
        sessionId: "chat-1",
        phase: "running",
        queuedMessageCount: 0,
        subagents: [{
          taskId: "task-1",
          agentId: "agent-1",
          description: "Explore",
          status: "running",
          durationMs: 1_000,
          children: [],
        }],
        usageLimitResume: {
          state: "opted_out",
          provider: "claude",
          fireAt: null,
          resetAt: null,
          scheduleId: null,
          attempts: 0,
          providerDetail: null,
          turnId: null,
          updatedAt: "2026-09-07T23:28:00.000Z",
        },
      },
      Date.parse("2026-09-07T23:28:30.000Z"),
    );
    const lines = text.split("\n");
    const resumeIndex = lines.findIndex((line) => line.includes("resume"));
    const blankIndex = lines.indexOf("");
    expect(resumeIndex).toBeGreaterThanOrEqual(0);
    expect(blankIndex).toBeGreaterThan(resumeIndex);
  });

  it("carries the raw usageLimitResume object into chat status --json", () => {
    const plan = buildCliPlan(["chat", "status", "chat-1"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    const usageLimitResume = {
      state: "armed",
      provider: "claude",
      fireAt: "2026-09-07T23:31:30.000Z",
      resetAt: "2026-09-07T23:30:00.000Z",
      scheduleId: "auto-resume:chat-1",
      attempts: 1,
      providerDetail: null,
      turnId: "turn-1",
      updatedAt: "2026-09-07T23:28:00.000Z",
    };
    const json = summarizeExecution({
      plan,
      connection: chatStatusConnectionStub(),
      values: {
        result: { domain: "chat", action: "getTurnStatus", result: { sessionId: "chat-1", phase: "idle" } },
        summary: {
          domain: "chat",
          action: "getSessionSummary",
          result: { sessionId: "chat-1", usageLimitResume, timeZone: "America/New_York" },
        },
      },
    }) as Record<string, unknown>;
    // Flat: `--json` parsers read `.phase` at the top level, with the summary
    // step's enrichment beside it rather than nested under `summary`.
    expect(json).toEqual({
      sessionId: "chat-1",
      phase: "idle",
      usageLimitResume,
      timeZone: "America/New_York",
    });

    // A brain that could not answer the optional step contributes no enrichment.
    const withoutSummary = summarizeExecution({
      plan,
      connection: chatStatusConnectionStub(),
      values: {
        result: { domain: "chat", action: "getTurnStatus", result: { sessionId: "chat-1", phase: "idle" } },
      },
    }) as Record<string, unknown>;
    expect(withoutSummary).toEqual({ sessionId: "chat-1", phase: "idle" });
  });

  it("formats chat turn status as a RUNNING/BLOCKED/IDLE tree", () => {
    const text = formatOutput(
      {
        sessionId: "chat-1",
        phase: "running",
        turnElapsedMs: 12_000,
        lastActivityMsAgo: 1_000,
        queuedMessageCount: 0,
        currentTool: { name: "Bash" },
        subagents: [],
      },
      { ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true },
      "chat-status",
    );
    expect(text).toContain("RUNNING");
    expect(text).toContain("Bash");
  });

  it("formats a tracked CLI session's status with its terminal facts and read hint", () => {
    const text = formatOutput(
      {
        sessionId: "cli-1",
        phase: "idle",
        provider: "codex",
        lastActivityMsAgo: 5_000,
        queuedMessageCount: 0,
        subagents: [],
        cliSession: {
          toolType: "codex",
          provider: "codex",
          status: "failed",
          exitCode: 2,
          laneId: "lane-1",
          title: "Fix flaky tests",
          endedAt: "2026-09-23T10:00:00.000Z",
          parentSessionId: "chat-1",
          spawnKind: "subagent",
          readHint: "ade terminal read cli-1",
        },
      },
      { ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true },
      "chat-status",
    );
    expect(text).toContain("IDLE");
    expect(text).toMatch(/cli\s+codex · failed · exit 2/);
    expect(text).toMatch(/parent\s+chat-1 \(subagent\)/);
    expect(text).toMatch(/output\s+ade terminal read cli-1/);
  });

  it("merges a lane's tracked CLI children into chat list", () => {
    const plan = expectExecutePlan(buildCliPlan(["chat", "list", "--lane", "lane-1"]));
    expect(plan.steps[1]).toMatchObject({
      key: "cli",
      optional: true,
      params: {
        name: "run_ade_action",
        arguments: { domain: "chat", action: "listCliChildSessions", args: { laneId: "lane-1" } },
      },
    });
    const connection = {
      mode: "runtime-socket" as const,
      projectRoot: "/unused",
      workspaceRoot: "/unused",
      socketPath: "/tmp/ade.sock",
      request: async () => null,
      close: () => {},
    };
    const chat = { sessionId: "chat-1", provider: "claude", laneId: "lane-1", title: "Coordinator" };
    const cli = {
      sessionId: "cli-1",
      kind: "cli",
      provider: "codex",
      laneId: "lane-1",
      title: "Fix flaky tests",
      status: "completed",
      exitCode: 0,
      parentSessionId: "chat-1",
      spawnKind: "subagent",
    };
    const merged = summarizeExecution({
      plan,
      connection,
      values: {
        result: { domain: "chat", action: "listSessions", result: [chat] },
        cli: { domain: "chat", action: "listCliChildSessions", result: [cli] },
      },
    });
    expect(merged).toEqual([chat, cli]);
    const text = formatOutput(merged, { ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true }, "chat-list");
    expect(text).toContain("cli · completed (exit 0)");
    expect(text).toContain("Fix flaky tests");

    // An older brain without the CLI step keeps the plain chat list.
    expect(summarizeExecution({
      plan,
      connection,
      values: { result: { domain: "chat", action: "listSessions", result: [chat] } },
    })).toEqual([chat]);
  });

  it("maps chat list filters to the listSessions action", () => {
    const plan = buildCliPlan([
      "chat",
      "list",
      "--lane",
      "lane-1",
      "--include-automation",
      "--include-identity",
      "--no-archived",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "listSessions",
        args: {
          laneId: "lane-1",
          includeAutomation: true,
          includeIdentity: true,
          includeArchived: false,
        },
      },
    });

    expect(() =>
      buildCliPlan(["chat", "list", "--include-archived", "--no-archived"]),
    ).toThrow(/Use either --include-archived or --no-archived/);
  });

  it("builds complete machine-only personal chat plans without project registration", async () => {
    const list = expectExecutePlan(buildCliPlan([
      "chat",
      "list",
      "--personal",
      "--no-archived",
    ]));
    expect(list).toMatchObject({
      machineOnly: true,
      label: "personal chat list",
      formatter: "chat-list",
      steps: [{
        method: "personalChats.call",
        params: { action: "list", args: { includeArchived: false } },
      }],
    });
    expect(shouldAutoRegisterProjectForPlan(list)).toBe(false);

    const create = expectExecutePlan(buildCliPlan([
      "chat",
      "create",
      "--personal",
      "--provider",
      "codex",
      "--model",
      "openai/gpt-5.5",
      "--prompt",
      "Plan a trip",
    ]));
    expect(create.steps).toEqual([{
      key: "result",
      method: "personalChats.call",
      params: {
        action: "create",
        args: {
          personalProfile: "assistant",
          provider: "codex",
          model: "openai/gpt-5.5",
          modelId: "openai/gpt-5.5",
          title: null,
          reasoningEffort: null,
          permissionMode: null,
          kickoffText: "Plan a trip",
        },
      },
    }]);

    const send = expectExecutePlan(buildCliPlan([
      "chat",
      "send",
      "personal-1",
      "--personal",
      "--text",
      "hello",
    ]));
    expect(send.steps[0]).toMatchObject({
      method: "personalChats.call",
      params: {
        action: "send",
        args: { sessionId: "personal-1", text: "hello" },
      },
    });

    const actions = expectStaticPlan(buildCliPlan(["chat", "actions", "--personal"]));
    expect(actions.value).toMatchObject({
      actions: expect.arrayContaining([
        expect.objectContaining({ name: "personalChats.create" }),
        expect.objectContaining({ name: "personalChats.saveTempAttachment" }),
        expect.objectContaining({ name: "personalChats.terminalDispose" }),
      ]),
    });
    expect(formatOutput(actions.value, {
      ...baseResolveOpts(),
      projectRoot: null,
      workspaceRoot: null,
      text: true,
    }, actions.formatter)).toContain(
      "daex chat action --personal <action>",
    );

    const rawTerminalDispose = expectExecutePlan(buildCliPlan([
      "chat",
      "action",
      "--personal",
      "terminalDispose",
      "--input-json",
      '{"ptyId":"pty-1","sessionId":"terminal-1"}',
    ]));
    expect(rawTerminalDispose.steps[0]).toEqual({
      key: "result",
      method: "personalChats.call",
      params: {
        action: "terminalDispose",
        args: { ptyId: "pty-1", sessionId: "terminal-1" },
      },
    });

    const steer = expectExecutePlan(buildCliPlan([
      "chat",
      "steer",
      "personal-1",
      "--personal",
      "--text",
      "focus",
      "--image-url",
      "https://example.test/image.png",
    ]));
    expect(steer.steps[0]).toMatchObject({
      params: {
        action: "steer",
        args: {
          sessionId: "personal-1",
          text: "focus",
          attachments: [{
            type: "image-url",
            url: "https://example.test/image.png",
            path: "https://example.test/image.png",
          }],
        },
      },
    });

    const recover = expectExecutePlan(buildCliPlan([
      "chat",
      "recover",
      "personal-1",
      "--personal",
      "--turn",
      "turn-1",
      "--action",
      "retry",
    ]));
    expect(recover.steps[0]).toMatchObject({
      params: {
        action: "recoverTurn",
        args: {
          sessionId: "personal-1",
          turnId: "turn-1",
          action: "retry_same_runtime",
        },
      },
    });

    const resolveUnprocessed = expectExecutePlan(buildCliPlan([
      "chat",
      "resolve-unprocessed",
      "personal-1",
      "--personal",
      "--steer",
      "steer-1",
      "--action",
      "dismiss",
    ]));
    expect(resolveUnprocessed.steps[0]).toMatchObject({
      params: {
        action: "resolveUnprocessedMessage",
        args: {
          sessionId: "personal-1",
          steerId: "steer-1",
          action: "dismiss",
        },
      },
    });

    const models = expectExecutePlan(buildCliPlan([
      "chat",
      "models",
      "--personal",
      "--provider",
      "codex",
    ]));
    expect(models.steps[0]).toMatchObject({
      params: { action: "models", args: { provider: "codex" } },
    });

    const update = expectExecutePlan(buildCliPlan([
      "chat",
      "update",
      "personal-1",
      "--personal",
      "--title",
      "Trip planning",
      "--tag",
      "review-ready",
      "--reasoning-effort",
      "high",
      "--fast",
    ]));
    expect(update.steps[0]).toMatchObject({
      params: {
        action: "updateSession",
        args: {
          sessionId: "personal-1",
          title: "Trip planning",
          tag: "review-ready",
          reasoningEffort: "high",
          fastMode: true,
        },
      },
    });

    // `--tag ""` clears the Claude session tag (empty string is forwarded, not dropped).
    const clearTag = expectExecutePlan(buildCliPlan([
      "chat",
      "update",
      "personal-1",
      "--personal",
      "--tag",
      "",
    ]));
    expect(clearTag.steps[0]).toMatchObject({
      params: {
        action: "updateSession",
        args: {
          sessionId: "personal-1",
          tag: "",
        },
      },
    });

    expect(() => buildCliPlan([
      "chat",
      "list",
      "--personal",
      "--lane",
      "lane-1",
    ])).toThrow(/cannot be combined with --lane/);
    expect(() => buildCliPlan([
      "chat",
      "create",
      "--personal",
      "--provider",
      "codex",
    ])).toThrow(/Pass --model/);
    expect(() => buildCliPlan([
      "chat",
      "action",
      "--personal",
      "not-real",
    ])).toThrow(/Unknown personal chat action/);
    expect(() => buildCliPlan([
      "chat",
      "typo",
      "--personal",
    ])).toThrow(/Personal chats support.*got 'typo'/);
    await expect(runCli([
      "--headless",
      "chat",
      "list",
      "--personal",
    ])).rejects.toThrow(/require the machine-owned DAEX brain/);

    // `--arg personalProfile=embedded` asks for the SDK-host surface instead
    // of the assistant default a chat started from ADE's own CLI gets.
    const embedded = expectExecutePlan(buildCliPlan([
      "chat",
      "create",
      "--personal",
      "--provider",
      "codex",
      "--model",
      "openai/gpt-5.5",
      "--arg",
      "personalProfile=embedded",
    ]));
    expect(embedded.steps[0]).toMatchObject({
      method: "personalChats.call",
      params: { action: "create", args: { personalProfile: "embedded", provider: "codex" } },
    });
  });

  it.each([
    [["chat", "ask", "Which", "branch?"], "requestSessionAttention", { sessionId: "personal-env", message: "Which branch?" }],
    [["chat", "note", "--note", "Drafting the email"], "setSessionStatusNote", { sessionId: "personal-env", note: "Drafting the email" }],
    [["chat", "activity", "testing"], "setSessionActivity", { sessionId: "personal-env", value: "testing" }],
    [["chat", "activity", "clear", "--session", "personal-2"], "setSessionActivity", { sessionId: "personal-2", value: null }],
  ])("routes %j from inside a personal chat to its own row", (argv, action, args) => {
    const previousScope = process.env.ADE_CHAT_SCOPE;
    const previousChat = process.env.ADE_CHAT_SESSION_ID;
    try {
      process.env.ADE_CHAT_SESSION_ID = "personal-env";
      process.env.ADE_CHAT_SCOPE = "personal";
      const plan = expectExecutePlan(buildCliPlan(argv));
      expect(plan.machineOnly).toBe(true);
      expect(plan.steps).toEqual([{
        key: "result",
        method: "personalChats.call",
        params: { action, args },
      }]);
      // A personal chat's report must never register its scratch folder as a project.
      expect(shouldAutoRegisterProjectForPlan(plan)).toBe(false);

      // The same command from a project chat keeps reporting to the project.
      delete process.env.ADE_CHAT_SCOPE;
      const projectPlan = buildCliPlan(argv);
      expect(JSON.stringify(projectPlan)).not.toContain("personalChats.call");
    } finally {
      if (previousScope === undefined) delete process.env.ADE_CHAT_SCOPE;
      else process.env.ADE_CHAT_SCOPE = previousScope;
      if (previousChat === undefined) delete process.env.ADE_CHAT_SESSION_ID;
      else process.env.ADE_CHAT_SESSION_ID = previousChat;
    }
  });

  posixIt("executes personal chat commands over the machine socket without project registration", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-personal-chat-sock-"));
    const socketPath = path.join(root, "ade.sock");
    const requests: Array<{ method: string; params?: unknown }> = [];
    const stop = await startHeadlessRpcSocketServer({
      socketPath,
      createHandler: () => (async (request: any) => {
        requests.push({ method: request.method, params: request.params });
        if (request.method === "ade/initialize") return {};
        if (request.method === "personalChats.call") {
          return { action: "list", result: [] };
        }
        throw new Error(`Unexpected method: ${request.method}`);
      }) as any,
    });

    try {
      const result = await runCli([
        "--socket",
        socketPath,
        "chat",
        "list",
        "--personal",
        "--text",
      ]);
      expect(result.exitCode).toBe(0);
      expect(requests.filter((request) => request.method === "ade/initialize")).toHaveLength(2);
      expect(requests.at(-1)).toEqual({
        method: "personalChats.call",
        params: { action: "list", args: {} },
      });
      expect(requests.some((request) => request.method === "projects.add")).toBe(false);
    } finally {
      stop?.();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails instead of opening a headless runtime when its own brain cannot serve the requested role", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-own-brain-"));
    vi.stubEnv("ADE_HOME", root);
    vi.stubEnv("ADE_RUNTIME_SOCKET_PATH", "");
    vi.stubEnv("ADE_RPC_SOCKET_PATH", "");
    vi.stubEnv("ADE_RPC_URL", "");
    vi.stubEnv("ADE_ALLOW_RUNTIME_SERVICE_SELF_MUTATION", "");
    vi.stubEnv("ADE_DISABLE_RUNTIME_SERVICE_INSTALL", "1");
    const requests: string[] = [];
    const stop = await startHeadlessRpcSocketServer({
      socketPath: resolveMachineAdeLayout().socketPath,
      createHandler: () => (async (request: any) => {
        requests.push(request.method);
        if (request.method === "ade/initialize") return { runtimeInfo: {
          version: "0.0.0", defaultRole: "agent", pid: process.pid,
          minCompatibleProtocol: RUNTIME_COMPAT_LEVEL, protocolVersion: RUNTIME_COMPAT_LEVEL,
        } };
        throw new Error(`Unexpected method: ${request.method}`);
      }) as any,
    });
    try {
      await expect(runCli(["--project-root", root, "--role", "cto", "chat", "list"]))
        .rejects.toThrow(/default role agent cannot serve CLI role cto/);
      expect(requests).toContain("ade/initialize");
      expect(requests).not.toContain("shutdown");
    } finally {
      stop?.();
      vi.unstubAllEnvs();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  posixIt("runs typed account status as CTO and passes project config root for token creation", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-account-status-sock-"));
    const socketPath = path.join(root, "ade.sock");
    const requests: Array<{ method: string; params?: unknown }> = [];
    const stop = await startHeadlessRpcSocketServer({
      socketPath,
      createHandler: () => (async (request: any) => {
        requests.push({ method: request.method, params: request.params });
        if (request.method === "ade/initialize") {
          return {
            runtimeInfo: {
              version: process.env.ADE_CLI_VERSION?.trim() || "0.0.0",
              buildHash: null,
              defaultRole: "cto",
              packageChannel: null,
              projectRoot: null,
              pid: process.pid,
            },
          };
        }
        if (request.method === "account.call") {
          const action = request.params?.action;
          if (action === "createToken") {
            return {
              domain: "account",
              action,
              result: {
                token: "durable-token-output",
                source: "refresh_token",
                guidance: "Store it in a secret manager.",
              },
              statusHints: {},
            };
          }
          return {
            domain: "account",
            action,
            result: {
              signedIn: true,
              userId: "typed-status-user",
              email: "typed-status@example.com",
              name: "Typed Status User",
              expiresAt: "2026-07-15T10:00:00.000Z",
              source: "env-token",
            },
            statusHints: {},
          };
        }
        throw new Error(`Unexpected method: ${request.method}`);
      }) as any,
    });

    try {
      const result = await runCli([
        "--socket",
        socketPath,
        "--headless",
        "auth",
        "status",
        "--text",
      ]);
      expect(result).toEqual({
        output: "Signed in as typed-status@example.com (env-token)\n",
        exitCode: 0,
      });
      const initializeRequests = requests.filter((request) => request.method === "ade/initialize");
      expect(initializeRequests.length).toBeGreaterThan(0);
      for (const request of initializeRequests) {
        expect(request.params).toMatchObject({ identity: { role: "cto" } });
      }
      expect(requests.at(-2)).toEqual({
        method: "account.call",
        params: { action: "status", args: {} },
      });
      // The refusal read is optional: this server refuses it, and the sign-in
      // answer above is unchanged.
      expect(requests.at(-1)).toEqual({
        method: "sync.getStatus",
        params: { includeTransferReadiness: false },
      });
      expect(requests.some((request) => request.method === "projects.add")).toBe(false);

      requests.length = 0;
      const tokenResult = await runCli([
        "--project-root",
        root,
        "--socket",
        socketPath,
        "account",
        "token",
        "create",
        "--text",
      ]);
      expect(tokenResult.exitCode).toBe(0);
      expect(tokenResult.output).toContain("durable-token-output");
      expect(requests.at(-1)).toEqual({
        method: "account.call",
        params: {
          action: "createToken",
          args: { projectRoot: root },
        },
      });
      expect(requests.some((request) => request.method === "projects.add")).toBe(false);
    } finally {
      stop?.();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  posixIt("rejects an inherited expired ADE_ACCOUNT_TOKEN instead of reporting login success", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-account-env-token-sock-"));
    const socketPath = path.join(root, "ade.sock");
    const requests: Array<{ method: string; params?: unknown }> = [];
    const stop = await startHeadlessRpcSocketServer({
      socketPath,
      createHandler: () => (async (request: any) => {
        requests.push({ method: request.method, params: request.params });
        if (request.method === "ade/initialize") {
          return {
            runtimeInfo: {
              version: process.env.ADE_CLI_VERSION?.trim() || "0.0.0",
              buildHash: null,
              defaultRole: "cto",
              packageChannel: null,
              projectRoot: null,
              pid: process.pid,
            },
          };
        }
        if (request.method === "account.call") {
          if (request.params?.action === "getToken") {
            throw new Error("expired token rejected");
          }
          return {
            domain: "account",
            action: "status",
            result: {
              signedIn: false,
              userId: null,
              email: null,
              name: null,
              expiresAt: "2026-07-14T11:59:00.000Z",
              source: "env-token",
            },
            statusHints: {},
          };
        }
        throw new Error(`Unexpected method: ${request.method}`);
      }) as any,
    });
    const previousToken = process.env.ADE_ACCOUNT_TOKEN;
    const expiredToken = "expired-token-that-must-not-appear";

    try {
      process.env.ADE_ACCOUNT_TOKEN = expiredToken;
      let caught: unknown;
      try {
        await runCli(["--socket", socketPath, "login", "--text"]);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toBe("DAEX_ACCOUNT_TOKEN is expired or invalid.");
      expect(JSON.stringify(caught)).not.toContain(expiredToken);
      expect(requests.filter((request) => request.method === "account.call")).toEqual([
        { method: "account.call", params: { action: "status", args: {} } },
        { method: "account.call", params: { action: "getToken", args: {} } },
      ]);
    } finally {
      if (previousToken === undefined) delete process.env.ADE_ACCOUNT_TOKEN;
      else process.env.ADE_ACCOUNT_TOKEN = previousToken;
      stop?.();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  posixIt("uses a valid machine-brain env token when the invoking CLI did not inherit it", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-account-brain-env-token-sock-"));
    const socketPath = path.join(root, "ade.sock");
    const requests: Array<{ method: string; params?: unknown }> = [];
    const stop = await startHeadlessRpcSocketServer({
      socketPath,
      createHandler: () => (async (request: any) => {
        requests.push({ method: request.method, params: request.params });
        if (request.method === "ade/initialize") {
          return {
            runtimeInfo: {
              version: process.env.ADE_CLI_VERSION?.trim() || "0.0.0",
              defaultRole: "cto",
              projectRoot: null,
              pid: process.pid,
            },
          };
        }
        if (request.method === "account.call" && request.params?.action === "status") {
          return {
            domain: "account",
            action: "status",
            result: {
              signedIn: true,
              userId: "brain-env-user",
              email: "brain-env@example.com",
              name: "Brain Env User",
              expiresAt: "2026-07-14T13:00:00.000Z",
              source: "env-token",
            },
            statusHints: {},
          };
        }
        throw new Error(`Unexpected method: ${request.method}`);
      }) as any,
    });
    const previousToken = process.env.ADE_ACCOUNT_TOKEN;
    const stderrWrite = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    try {
      delete process.env.ADE_ACCOUNT_TOKEN;
      const result = await runCli(["--socket", socketPath, "login", "--text"]);

      expect(result).toEqual({
        output: "Signed in as brain-env@example.com (env-token)\n",
        exitCode: 0,
      });
      expect(requests.filter((request) => request.method === "account.call")).toEqual([
        { method: "account.call", params: { action: "status", args: {} } },
      ]);
      expect(stderrWrite.mock.calls.flat().join("")).toContain(
        "Using DAEX_ACCOUNT_TOKEN; no interactive sign-in is required.",
      );
    } finally {
      stderrWrite.mockRestore();
      if (previousToken === undefined) delete process.env.ADE_ACCOUNT_TOKEN;
      else process.env.ADE_ACCOUNT_TOKEN = previousToken;
      stop?.();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  posixIt("verifies a refresh-token env credential before reporting login success", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-account-env-refresh-sock-"));
    const socketPath = path.join(root, "ade.sock");
    const requests: Array<{ method: string; params?: any }> = [];
    let verified = false;
    const stop = await startHeadlessRpcSocketServer({
      socketPath,
      createHandler: () => (async (request: any) => {
        requests.push({ method: request.method, params: request.params });
        if (request.method === "ade/initialize") {
          return {
            runtimeInfo: {
              version: process.env.ADE_CLI_VERSION?.trim() || "0.0.0",
              defaultRole: "cto",
              projectRoot: null,
              pid: process.pid,
            },
          };
        }
        if (request.method === "account.call") {
          const action = request.params?.action;
          if (action === "getToken") {
            verified = true;
            return { domain: "account", action, result: "access-token-must-not-print", statusHints: {} };
          }
          if (action === "status") {
            return {
              domain: "account",
              action,
              result: {
                signedIn: verified,
                userId: verified ? "env-user" : null,
                email: verified ? "env@example.com" : null,
                name: null,
                expiresAt: verified ? "2026-07-14T13:00:00.000Z" : null,
                source: "env-token",
              },
              statusHints: {},
            };
          }
        }
        throw new Error(`Unexpected method: ${request.method}`);
      }) as any,
    });
    const previousToken = process.env.ADE_ACCOUNT_TOKEN;
    const stderrWrite = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    try {
      process.env.ADE_ACCOUNT_TOKEN = "refresh-env-secret-must-not-print";
      const result = await runCli(["--socket", socketPath, "login", "--text"]);
      expect(result).toEqual({
        output: "Signed in as env@example.com (env-token)\n",
        exitCode: 0,
      });
      expect(JSON.stringify(result)).not.toContain("access-token-must-not-print");
      expect(JSON.stringify(result)).not.toContain("refresh-env-secret-must-not-print");
      const stderr = stderrWrite.mock.calls
        .map(([chunk]) => String(chunk))
        .join("");
      expect(stderr).not.toContain("access-token-must-not-print");
      expect(stderr).not.toContain("refresh-env-secret-must-not-print");
      expect(requests.filter((request) => request.method === "account.call"))
        .toEqual([
          { method: "account.call", params: { action: "status", args: {} } },
          { method: "account.call", params: { action: "getToken", args: {} } },
          { method: "account.call", params: { action: "status", args: {} } },
        ]);
    } finally {
      stderrWrite.mockRestore();
      if (previousToken === undefined) delete process.env.ADE_ACCOUNT_TOKEN;
      else process.env.ADE_ACCOUNT_TOKEN = previousToken;
      stop?.();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  posixIt("runs explicit headless login despite local and brain env auth", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-account-explicit-device-sock-"));
    const socketPath = path.join(root, "ade.sock");
    const requests: Array<{ method: string; params?: any }> = [];
    const stop = await startHeadlessRpcSocketServer({
      socketPath,
      createHandler: () => (async (request: any) => {
        requests.push({ method: request.method, params: request.params });
        if (request.method === "ade/initialize") {
          return {
            runtimeInfo: {
              version: process.env.ADE_CLI_VERSION?.trim() || "0.0.0",
              defaultRole: "cto",
              projectRoot: null,
              pid: process.pid,
            },
          };
        }
        if (request.method === "account.call") {
          const action = request.params?.action;
          if (action === "status") {
            return {
              domain: "account",
              action,
              result: {
                signedIn: true,
                userId: "brain-env-user",
                email: "brain-env@example.com",
                name: null,
                expiresAt: "2026-07-14T13:00:00.000Z",
                source: "env-token",
              },
              statusHints: {},
            };
          }
          if (action === "startDeviceLogin") {
            return {
              domain: "account",
              action,
              result: {
                sessionId: "device-at-deadline",
                userCode: "DEAD-LINE",
                verificationUri: "https://directory.example.test/device",
                expiresAt: new Date(Date.now() + 10).toISOString(),
                intervalSec: 1,
              },
              statusHints: {},
            };
          }
          if (action === "pollDeviceLogin") {
            return {
              domain: "account",
              action,
              result: {
                status: "signed_in",
                authStatus: {
                  signedIn: true,
                  userId: "headless-user",
                  email: "headless@example.com",
                  name: null,
                  expiresAt: "2026-07-14T13:00:00.000Z",
                  source: "device",
                },
              },
              statusHints: {},
            };
          }
        }
        throw new Error(`Unexpected method: ${request.method}`);
      }) as any,
    });
    const previousToken = process.env.ADE_ACCOUNT_TOKEN;
    const stderrWrite = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    try {
      process.env.ADE_ACCOUNT_TOKEN = "inherited-token-that-must-not-short-circuit";
      const result = await runCli([
        "--socket",
        socketPath,
        "login",
        "--headless",
        "--text",
      ]);
      expect(result).toEqual({
        output: "Signed in as headless@example.com (device)\n",
        exitCode: 0,
      });
      expect(requests.filter((request) => request.method === "account.call")).toEqual([
        {
          method: "account.call",
          params: {
            action: "startDeviceLogin",
            // A headless sign-in keeps trying an account directory it can't reach yet (a fresh cloud computer).
            args: { projectRoot: expect.any(String), ignoreEnvCredential: true, retryUnreachableForMs: 45_000 },
          },
        },
        {
          method: "account.call",
          params: { action: "pollDeviceLogin", args: { sessionId: "device-at-deadline" } },
        },
      ]);
    } finally {
      stderrWrite.mockRestore();
      if (previousToken === undefined) delete process.env.ADE_ACCOUNT_TOKEN;
      else process.env.ADE_ACCOUNT_TOKEN = previousToken;
      stop?.();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  posixIt("autostarts a machine brain for socketless headless login", async () => {
    const adeHome = fs.mkdtempSync(path.join(os.tmpdir(), "ade-local-runtime-account-login-"));
    const projectRoot = path.join(adeHome, "project");
    const socketPath = path.join(adeHome, "sock", "ade.sock");
    fs.mkdirSync(projectRoot, { recursive: true });
    const accessToken = [
      Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url"),
      Buffer.from(JSON.stringify({
        sub: "socketless-headless-user",
        email: "socketless@example.com",
        exp: Math.floor(Date.now() / 1000) + 3600,
      })).toString("base64url"),
      "signature",
    ].join(".");
    let codeRequests = 0;
    let tokenRequests = 0;
    const directory = createServer((request, response) => {
      response.setHeader("content-type", "application/json");
      if (request.url === "/device/code") {
        codeRequests += 1;
        response.end(JSON.stringify({
          device_code: "socketless-device-code",
          user_code: "SOCK-LESS",
          verification_uri: "https://directory.example.test/device",
          expires_in: 60,
          interval: 1,
        }));
        return;
      }
      if (request.url === "/device/token") {
        tokenRequests += 1;
        response.end(JSON.stringify({
          access_token: accessToken,
          refresh_token: "socketless-refresh-token",
          token_type: "Bearer",
          expires_in: 3600,
        }));
        return;
      }
      response.statusCode = 404;
      response.end(JSON.stringify({ error: "not_found" }));
    });
    await new Promise<void>((resolve, reject) => {
      directory.once("error", reject);
      directory.listen(0, "127.0.0.1", () => {
        directory.off("error", reject);
        resolve();
      });
    });
    const address = directory.address();
    if (!address || typeof address === "string") {
      throw new Error("Failed to start the account directory test server.");
    }

    const envKeys = [
      "ADE_HOME",
      "ADE_PROJECT_ROOT",
      "ADE_RUNTIME_SOCKET_PATH",
      "ADE_RPC_SOCKET_PATH",
      "ADE_RPC_URL",
      "ADE_ACCOUNT_DIRECTORY_URL",
      "ADE_ACCOUNT_TOKEN",
      "ADE_CHAT_SESSION_ID",
      "NODE_OPTIONS",
    ] as const;
    const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
    const previousArgvEntry = process.argv[1];
    const stderrWrite = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      process.env.ADE_HOME = adeHome;
      process.env.ADE_PROJECT_ROOT = projectRoot;
      delete process.env.ADE_RUNTIME_SOCKET_PATH;
      delete process.env.ADE_RPC_SOCKET_PATH;
      delete process.env.ADE_RPC_URL;
      delete process.env.ADE_ACCOUNT_TOKEN;
      delete process.env.ADE_CHAT_SESSION_ID;
      process.env.ADE_ACCOUNT_DIRECTORY_URL = `http://127.0.0.1:${address.port}`;
      process.env.NODE_OPTIONS = process.env.NODE_OPTIONS?.includes("--import tsx")
        ? process.env.NODE_OPTIONS
        : `${process.env.NODE_OPTIONS?.trim() ?? ""} --import tsx`.trim();
      process.argv[1] = path.join(path.dirname(new URL(import.meta.url).pathname), "cli.ts");

      expect(fs.existsSync(socketPath)).toBe(false);
      const result = await runCli([
        "--project-root",
        projectRoot,
        "login",
        "--headless",
        "--text",
      ]);

      expect(result).toEqual({
        output: "Signed in as socketless@example.com (device)\n",
        exitCode: 0,
      });
      expect(fs.existsSync(socketPath)).toBe(true);
      expect(codeRequests).toBe(1);
      expect(tokenRequests).toBe(1);
    } finally {
      // Read the pid BEFORE the stop: a clean shutdown removes the heartbeat
      // file on its way out.
      const brainPid = readBrainHeartbeat(path.join(adeHome, "runtime"))?.pid ?? null;
      try {
        await runCli(["--socket", socketPath, "runtime", "stop", "--text"]);
      } catch {
        // Best-effort cleanup if the detached test runtime never became available.
      }
      // The brain writes into `adeHome` for as long as it lives. Removing the
      // directory under a live one is what fails this teardown with ENOTEMPTY.
      await waitForDetachedProcessExit(brainPid);
      stderrWrite.mockRestore();
      process.argv[1] = previousArgvEntry;
      for (const [key, value] of previousEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await new Promise<void>((resolve) => directory.close(() => resolve()));
      fs.rmSync(adeHome, { recursive: true, force: true });
    }
    // The teardown above waits for a detached brain to leave, which costs up to
    // 12 seconds on its own before the login flow's own budget is counted.
  }, 45_000);

  posixIt("accepts current-session deadline success but rejects a stale signed-in account", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-account-deadline-sock-"));
    const socketPath = path.join(root, "ade.sock");
    const requests: Array<{ method: string; params?: any }> = [];
    let completeCurrentSessionAtDeadline = true;
    let devicePollCount = 0;
    const stop = await startHeadlessRpcSocketServer({
      socketPath,
      createHandler: () => (async (request: any) => {
        requests.push({ method: request.method, params: request.params });
        if (request.method === "ade/initialize") {
          return {
            runtimeInfo: {
              version: process.env.ADE_CLI_VERSION?.trim() || "0.0.0",
              defaultRole: "cto",
              projectRoot: null,
              pid: process.pid,
            },
          };
        }
        if (request.method === "account.call") {
          const action = request.params?.action;
          if (action === "startDeviceLogin") {
            return {
              domain: "account",
              action,
              result: {
                sessionId: "device-at-deadline",
                userCode: "DEAD-LINE",
                verificationUri: "https://directory.example.test/device",
                expiresAt: new Date(Date.now()).toISOString(),
                intervalSec: 1,
              },
              statusHints: {},
            };
          }
          if (action === "pollDeviceLogin") {
            devicePollCount += 1;
            if (completeCurrentSessionAtDeadline && devicePollCount === 2) {
              return {
                domain: "account",
                action,
                result: {
                  status: "signed_in",
                  authStatus: {
                    signedIn: true,
                    userId: "deadline-user",
                    email: "deadline@example.com",
                    name: null,
                    expiresAt: "2026-07-14T13:00:00.000Z",
                    source: "device",
                  },
                },
                statusHints: {},
              };
            }
            return {
              domain: "account",
              action,
              result: {
                status: "pending",
                authStatus: completeCurrentSessionAtDeadline
                  ? { signedIn: false }
                  : {
                      signedIn: true,
                      userId: "stale-user",
                      email: "stale@example.com",
                      source: "device",
                    },
              },
              statusHints: {},
            };
          }
          if (action === "cancelLogin") {
            return {
              domain: "account",
              action,
              result: { signedIn: true, source: "device" },
              statusHints: {},
            };
          }
        }
        throw new Error(`Unexpected method: ${request.method}`);
      }) as any,
    });
    const previousToken = process.env.ADE_ACCOUNT_TOKEN;
    const stderrWrite = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    try {
      delete process.env.ADE_ACCOUNT_TOKEN;
      const result = await runCli(["--socket", socketPath, "login", "--headless", "--text"]);
      expect(result).toEqual({
        output: "Signed in as deadline@example.com (device)\n",
        exitCode: 0,
      });
      expect(requests.filter((request) => request.method === "account.call")
        .map((request) => request.params?.action)).toEqual([
        "startDeviceLogin",
        "pollDeviceLogin",
        "pollDeviceLogin",
      ]);

      requests.length = 0;
      completeCurrentSessionAtDeadline = false;
      devicePollCount = 0;
      const staleAccountResult = await runCli([
        "--socket",
        socketPath,
        "login",
        "--headless",
        "--text",
      ]);
      expect(staleAccountResult).toEqual({
        output: "Not signed in — run `daex login`.\n",
        exitCode: 1,
      });
      expect(requests.filter((request) => request.method === "account.call")
        .map((request) => request.params?.action)).toEqual([
        "startDeviceLogin",
        "pollDeviceLogin",
        "pollDeviceLogin",
        "cancelLogin",
      ]);
    } finally {
      stderrWrite.mockRestore();
      if (previousToken === undefined) delete process.env.ADE_ACCOUNT_TOKEN;
      else process.env.ADE_ACCOUNT_TOKEN = previousToken;
      stop?.();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  posixIt("keeps loopback login active when browser and device startup both fail", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-account-login-sock-"));
    const socketPath = path.join(root, "ade.sock");
    const authorizeUrl = "https://accounts.example/authorize";
    const requests: Array<{ method: string; params?: any }> = [];
    const stop = await startHeadlessRpcSocketServer({
      socketPath,
      createHandler: () => (async (request: any) => {
        requests.push({ method: request.method, params: request.params });
        if (request.method === "ade/initialize") {
          return {
            runtimeInfo: {
              version: process.env.ADE_CLI_VERSION?.trim() || "0.0.0",
              buildHash: null,
              defaultRole: "cto",
              packageChannel: null,
              projectRoot: null,
              pid: process.pid,
            },
          };
        }
        if (request.method === "account.call") {
          const action = request.params?.action;
          if (action === "status") {
            return {
              domain: "account",
              action,
              result: {
                signedIn: false,
                userId: null,
                email: null,
                name: null,
                expiresAt: null,
                source: null,
              },
              statusHints: {},
            };
          }
          if (action === "startLogin") {
            return {
              domain: "account",
              action,
              result: {
                sessionId: "loopback-1",
                authorizeUrl,
                expiresAt: new Date(Date.now() + 60_000).toISOString(),
              },
              statusHints: {},
            };
          }
          if (action === "startDeviceLogin") {
            throw new Error("ADE account device login is not configured.");
          }
          if (action === "pollLogin") {
            return {
              domain: "account",
              action,
              result: {
                status: "signed_in",
                authStatus: {
                  signedIn: true,
                  email: "person@example.com",
                  source: "loopback",
                },
              },
              statusHints: {},
            };
          }
        }
        throw new Error(`Unexpected method: ${request.method}`);
      }) as any,
    });
    const envKeys = [
      "ADE_ACCOUNT_TOKEN",
      "DISPLAY",
      "PATH",
      "SSH_CLIENT",
      "SSH_CONNECTION",
      "SSH_TTY",
      "WAYLAND_DISPLAY",
    ] as const;
    const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
    const stderrWrite = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    try {
      delete process.env.ADE_ACCOUNT_TOKEN;
      process.env.DISPLAY = ":0";
      process.env.PATH = "";
      delete process.env.SSH_CLIENT;
      delete process.env.SSH_CONNECTION;
      delete process.env.SSH_TTY;
      delete process.env.WAYLAND_DISPLAY;

      const result = await runCli([
        "--socket",
        socketPath,
        "login",
        "--max-wait",
        "2",
        "--text",
      ]);

      expect(result).toEqual({
        output: "Signed in as person@example.com (loopback)\n",
        exitCode: 0,
      });
      const accountActions = requests
        .filter((request) => request.method === "account.call")
        .map((request) => request.params?.action);
      expect(accountActions).toEqual(["status", "startLogin", "startDeviceLogin", "pollLogin"]);
      expect(stderrWrite.mock.calls.flat().join("")).toContain(authorizeUrl);
    } finally {
      stderrWrite.mockRestore();
      for (const [key, value] of previousEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      stop?.();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  posixIt("signs in from another device while the browser sign-in on this machine is still pending", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-account-login-both-"));
    const socketPath = path.join(root, "ade.sock");
    // A stand-in for the OS opener, so the browser handoff succeeds and no
    // real browser opens.
    const binDir = path.join(root, "bin");
    fs.mkdirSync(binDir);
    for (const opener of ["open", "xdg-open"]) {
      fs.writeFileSync(path.join(binDir, opener), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    }
    const authorizeUrl = "https://accounts.example/authorize";
    const verificationUri = "https://directory.example/device";
    const requests: Array<{ method: string; params?: any }> = [];
    const answer = (action: string, result: unknown) => ({ domain: "account", action, result, statusHints: {} });
    const stop = await startHeadlessRpcSocketServer({
      socketPath,
      createHandler: () => (async (request: any) => {
        requests.push({ method: request.method, params: request.params });
        if (request.method === "ade/initialize") {
          return {
            runtimeInfo: {
              version: process.env.ADE_CLI_VERSION?.trim() || "0.0.0",
              buildHash: null,
              defaultRole: "cto",
              packageChannel: null,
              projectRoot: null,
              pid: process.pid,
            },
          };
        }
        if (request.method === "account.call") {
          const action = request.params?.action;
          if (action === "status") {
            return answer(action, { signedIn: false, userId: null, email: null, name: null, expiresAt: null, source: null });
          }
          if (action === "startLogin") {
            return answer(action, {
              sessionId: "loopback-1",
              authorizeUrl,
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            });
          }
          if (action === "startDeviceLogin") {
            return answer(action, {
              sessionId: "device-1",
              userCode: "ABCD-EFGH",
              verificationUri,
              verificationUriComplete: `${verificationUri}?user_code=ABCD-EFGH`,
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
              intervalSec: 0.01,
            });
          }
          // Nobody uses the browser on this machine.
          if (action === "pollLogin") return answer(action, { status: "pending", message: null });
          if (action === "pollDeviceLogin") {
            return answer(action, {
              status: "signed_in",
              authStatus: { signedIn: true, email: "person@example.com", source: "device" },
            });
          }
          if (action === "cancelLogin") return answer(action, { signedIn: true });
        }
        throw new Error(`Unexpected method: ${request.method}`);
      }) as any,
    });
    const envKeys = [
      "ADE_ACCOUNT_TOKEN",
      "DISPLAY",
      "PATH",
      "SSH_CLIENT",
      "SSH_CONNECTION",
      "SSH_TTY",
      "WAYLAND_DISPLAY",
    ] as const;
    const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
    const stderrWrite = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    try {
      delete process.env.ADE_ACCOUNT_TOKEN;
      process.env.DISPLAY = ":0";
      process.env.PATH = binDir;
      delete process.env.SSH_CLIENT;
      delete process.env.SSH_CONNECTION;
      delete process.env.SSH_TTY;
      delete process.env.WAYLAND_DISPLAY;

      const result = await runCli(["--socket", socketPath, "login", "--max-wait", "5", "--text"]);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("person@example.com");
      // Both ways in were offered by the one command.
      const printed = stderrWrite.mock.calls.flat().join("");
      expect(printed).toContain(authorizeUrl);
      expect(printed).toContain(verificationUri);
      expect(printed).toContain("ABCD-EFGH");
      // The listener on this machine is closed, so the browser tab that is
      // still open here cannot finish a second sign-in.
      const cancelled = requests
        .filter((request) => request.method === "account.call" && request.params?.action === "cancelLogin")
        .map((request) => request.params?.args?.sessionId);
      expect(cancelled).toEqual(["loopback-1"]);
    } finally {
      stderrWrite.mockRestore();
      for (const [key, value] of previousEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      stop?.();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  posixIt("advises starting the machine brain when a personal chat connection fails", async () => {
    const socketPath = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-personal-chat-missing-")),
      "missing.sock",
    );
    try {
      await runCli([
        "--socket",
        socketPath,
        "--timeout-ms",
        "25",
        "chat",
        "list",
        "--personal",
      ]);
      throw new Error("Expected the personal chat command to fail without a machine brain.");
    } catch (error) {
      expect((error as { details?: { nextAction?: string } }).details?.nextAction).toContain(
        "daex brain start",
      );
    } finally {
      fs.rmSync(path.dirname(socketPath), { recursive: true, force: true });
    }
  });

  it("requires a chat session id for chat show", () => {
    expect(() => buildCliPlan(["chat", "show"])).toThrow(
      /session id/,
    );
  });

  it("builds chat slash commands for a positional session id", () => {
    const plan = buildCliPlan(["chat", "slash", "chat-1"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.label).toBe("chat slash commands");
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "getSlashCommands",
        args: { sessionId: "chat-1" },
      },
    });
    expect(() => buildCliPlan(["chat", "slash"])).toThrow(
      /session id/,
    );
  });

  it("builds typed goal chat commands", () => {
    const setGoal = expectExecutePlan(buildCliPlan([
      "chat",
      "goal",
      "chat-1",
      "--objective",
      "Ship the Codex upgrade",
    ]));
    expect(setGoal.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "setGoal",
        args: {
          sessionId: "chat-1",
          objective: "Ship the Codex upgrade",
        },
      },
    });

    const pause = expectExecutePlan(buildCliPlan(["chat", "goal", "chat-1", "--status", "paused"]));
    expect(pause.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "pauseGoal",
        args: {
          sessionId: "chat-1",
        },
      },
    });

    const inspect = expectExecutePlan(buildCliPlan(["chat", "goal", "chat-1"]));
    expect(inspect.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "getCodexGoal",
        args: { sessionId: "chat-1" },
      },
    });

    const clear = expectExecutePlan(buildCliPlan(["chat", "clear-goal", "chat-1"]));
    expect(clear.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "clearGoal",
        args: { sessionId: "chat-1" },
      },
    });

    expect(() => buildCliPlan(["chat", "goal", "chat-1", "--status", "done"]))
      .toThrow(/status must be active, paused, blocked, or complete/);
  });

  it("builds typed chat handoff and fork commands", () => {
    const handoff = expectExecutePlan(buildCliPlan([
      "chat",
      "handoff",
      "chat-1",
      "--model",
      "openai/gpt-5.5-codex",
      "--reasoning-effort",
      "xhigh",
      "--no-fast",
      "--note",
      "Focus on the failing handoff tests first.",
    ]));
    expect(handoff.label).toBe("chat handoff");
    expect(handoff.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "handoffSession",
        args: {
          sourceSessionId: "chat-1",
          targetModelId: "openai/gpt-5.5-codex",
          mode: "brief",
          reasoningEffort: "xhigh",
          fastMode: false,
          codexFastMode: false,
          handoffNote: "Focus on the failing handoff tests first.",
        },
      },
    });

    const fork = expectExecutePlan(buildCliPlan([
      "chat",
      "fork",
      "chat-1",
      "openai/gpt-5.5-codex",
      "--permissions",
      "full-auto",
      "--sandbox",
      "danger-full-access",
    ]));
    expect(fork.label).toBe("chat fork");
    expect(fork.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "handoffSession",
        args: {
          sourceSessionId: "chat-1",
          targetModelId: "openai/gpt-5.5-codex",
          mode: "fork",
          permissionMode: "full-auto",
          codexSandbox: "danger-full-access",
        },
      },
    });
  });

  // The move form keeps --machine (it names the destination), so the session
  // must resolve the same whichever side of the flag it is written on.
  it.each([
    ["session first", ["chat-1", "--machine", "Mac mini"]],
    ["machine first", ["--machine", "Mac mini", "chat-1"]],
    ["inline machine", ["--machine=Mac mini", "chat-1"]],
    // A prompt that reads like a flag is text, not --cancel.
    ["prompt that looks like a flag", ["chat-1", "--machine", "Mac mini", "--prompt", "--cancel"]],
    ["note that looks like a flag", ["chat-1", "--machine", "Mac mini", "--note", "--cancel"]],
    ["prompt that names a setting flag", ["chat-1", "--machine", "Mac mini", "--prompt", "--fork"]],
  ])("builds a move to another machine with the %s", (_label, head) => {
    const move = expectExecutePlan(buildCliPlan([
      "chat",
      "handoff",
      ...head,
      "--model",
      "anthropic/claude-haiku-4-5",
      "--when-turn-ends",
    ]));
    expect(move.label).toBe("chat handoff to another machine");
    const args = (move.steps[0]?.params as { arguments: { action: string; args: Record<string, unknown> } }).arguments;
    expect(args.action).toBe("startCrossMachineHandoff");
    expect(args.args).toMatchObject({
      sourceSessionId: "chat-1",
      machine: "Mac mini",
      targetModelId: "anthropic/claude-haiku-4-5",
      whenTurnEnds: true,
      // The default mode, whatever the free text says.
      mode: "brief",
    });
  });

  it("passes --target-lane through a brief handoff and rejects it for fork", () => {
    const handoff = expectExecutePlan(buildCliPlan([
      "chat",
      "handoff",
      "chat-1",
      "--model",
      "openai/gpt-5.5-codex",
      "--target-lane",
      "lane-42",
    ]));
    expect(handoff.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "handoffSession",
        args: {
          sourceSessionId: "chat-1",
          targetModelId: "openai/gpt-5.5-codex",
          mode: "brief",
          targetLaneId: "lane-42",
        },
      },
    });

    expect(() =>
      buildCliPlan([
        "chat",
        "fork",
        "chat-1",
        "openai/gpt-5.5-codex",
        "--target-lane",
        "lane-42",
      ]),
    ).toThrow(/--target-lane is only valid for brief handoffs/);
  });

  it("builds typed chat rewind and subagent commands", () => {
    const rewind = expectExecutePlan(buildCliPlan([
      "chat",
      "rewind-files",
      "chat-1",
      "--message",
      "user-msg-1",
      "--dry-run",
    ]));
    expect(rewind.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "rewindFiles",
        args: {
          sessionId: "chat-1",
          userMessageId: "user-msg-1",
          dryRun: true,
        },
      },
    });

    const list = expectExecutePlan(buildCliPlan(["chat", "subagents", "chat-1"]));
    expect(list.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "listSubagents",
        args: { sessionId: "chat-1" },
      },
    });

    const transcript = expectExecutePlan(buildCliPlan([
      "chat",
      "subagent-transcript",
      "chat-1",
      "--agent",
      "agent-1",
      "--limit",
      "25",
    ]));
    expect(transcript.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "getSubagentTranscript",
        args: {
          sessionId: "chat-1",
          agentId: "agent-1",
          limit: 25,
        },
      },
    });
  });

  it("builds typed chat scheduled-work pause/resume/status commands", () => {
    const pause = expectExecutePlan(buildCliPlan(["chat", "scheduled-work", "pause", "chat-1"]));
    expect(pause.label).toBe("chat scheduled-work pause");
    expect(pause.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "setScheduledWorkPaused",
        args: { sessionId: "chat-1", paused: true },
      },
    });

    const resume = expectExecutePlan(buildCliPlan(["chat", "scheduled-work", "resume", "chat-1"]));
    expect(resume.label).toBe("chat scheduled-work resume");
    expect(resume.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "setScheduledWorkPaused",
        args: { sessionId: "chat-1", paused: false },
      },
    });

    const inspect = expectExecutePlan(buildCliPlan(["chat", "scheduled-work", "status", "chat-1"]));
    expect(inspect.label).toBe("chat scheduled-work status");
    expect(inspect.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "getScheduledWorkState",
        args: { sessionId: "chat-1" },
      },
    });

    expect(() => buildCliPlan(["chat", "scheduled-work", "chat-1"])).toThrow(
      /needs one of: list, create, cancel, status, pause, resume/,
    );

    const list = expectExecutePlan(buildCliPlan(["chat", "scheduled-work", "list", "chat-1", "--all"]));
    expect(list.label).toBe("chat scheduled-work list");
    expect(list.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "listScheduledWork",
        args: { sessionId: "chat-1", includeTerminal: true },
      },
    });

    const listAllChats = expectExecutePlan(buildCliPlan(["chat", "scheduled-work", "list", "--all"]));
    expect(listAllChats.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "listScheduledWork",
        args: { includeTerminal: true },
      },
    });

    const create = expectExecutePlan(buildCliPlan([
      "chat",
      "scheduled-work",
      "create",
      "--cron",
      "9,29,49 * * * *",
      "--prompt",
      "Check CI and report",
    ]));
    expect(create.label).toBe("chat scheduled-work create");
    expect(create.formatter).toBe("scheduled-work-create");
    expect(create.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "createScheduledWork",
        args: {
          cron: "9,29,49 * * * *",
          prompt: "Check CI and report",
          recurring: true,
        },
      },
    });

    const createOnce = expectExecutePlan(buildCliPlan([
      "chat",
      "scheduled-work",
      "create",
      "--cron",
      "15 10 * * 1",
      "--prompt",
      "Prepare the weekly report",
      "--once",
      "--reason",
      "Weekly report",
      "--session",
      "chat-1",
    ]));
    expect(createOnce.steps[0]?.params).toMatchObject({
      arguments: {
        action: "createScheduledWork",
        args: {
          sessionId: "chat-1",
          cron: "15 10 * * 1",
          prompt: "Prepare the weekly report",
          recurring: false,
          reason: "Weekly report",
        },
      },
    });
    const createRelative = expectExecutePlan(buildCliPlan([
      "chat",
      "scheduled-work",
      "create",
      "--in",
      "12m",
      "--prompt",
      "Check CI and report",
    ]));
    expect(createRelative.steps[0]?.params).toMatchObject({
      arguments: {
        action: "createScheduledWork",
        args: {
          delaySeconds: 720,
          prompt: "Check CI and report",
          recurring: false,
        },
      },
    });
    const createAbsolute = expectExecutePlan(buildCliPlan([
      "chat",
      "scheduled-work",
      "create",
      "--at",
      "2026-07-23T01:05:00-04:00",
      "--prompt",
      "Check CI and report",
    ]));
    expect(createAbsolute.steps[0]?.params).toMatchObject({
      arguments: {
        action: "createScheduledWork",
        args: {
          runAt: "2026-07-23T01:05:00-04:00",
          prompt: "Check CI and report",
          recurring: false,
        },
      },
    });
    expect(formatOutput({
      item: {
        id: "schedule-1",
        kind: "cron",
        status: "scheduled",
        cron: "5 21 * * *",
        nextRunAt: "2026-07-23T01:05:00.000Z",
      },
      timeZone: "America/New_York",
    }, { text: true } as any, create.formatter)).toMatch(/Scheduled work created[\s\S]*schedule-1[\s\S]*brain timezone[\s\S]*America\/New_York[\s\S]*next run \(brain local\)[\s\S]*2026-07-23T01:05:00\.000Z/i);
    const actionCreate = expectExecutePlan(buildCliPlan([
      "actions",
      "run",
      "chat.createScheduledWork",
      "--input-json",
      "{\"delaySeconds\":720,\"prompt\":\"Check CI\"}",
    ]));
    expect(actionCreate.formatter).toBe("scheduled-work-create");
    expect(formatOutput({
      domain: "chat",
      action: "createScheduledWork",
      result: {
        item: {
          id: "action-schedule-1",
          kind: "wakeup",
          status: "scheduled",
          nextRunAt: "2026-07-23T01:05:00.000Z",
        },
        timeZone: "America/New_York",
      },
    }, { text: true } as any, actionCreate.formatter)).toMatch(/action-schedule-1[\s\S]*America\/New_York[\s\S]*2026-07-23T01:05:00\.000Z/i);
    expect(() => buildCliPlan([
      "chat",
      "scheduled-work",
      "create",
      "--cron",
      "0 * * * *",
      "--in",
      "12m",
      "--prompt",
      "Ambiguous",
    ])).toThrow(/exactly one of --cron, --at, or --in/i);
    expect(() => buildCliPlan([
      "chat",
      "scheduled-work",
      "create",
      "--in",
      "0m",
      "--prompt",
      "Invalid delay",
    ])).toThrow(/positive, safely representable/i);
    expect(() => buildCliPlan([
      "chat",
      "scheduled-work",
      "create",
      "--prompt",
      "Missing cron",
    ])).toThrow(/exactly one of --cron, --at, or --in/i);
    expect(() => buildCliPlan([
      "chat",
      "scheduled-work",
      "create",
      "--cron",
      "0 * * * *",
    ])).toThrow(/prompt is required/);

    const cancel = expectExecutePlan(buildCliPlan([
      "chat",
      "scheduled-work",
      "cancel",
      "chat-1",
      "cron-1",
    ]));
    expect(cancel.label).toBe("chat scheduled-work cancel");
    expect(cancel.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "cancelScheduledWork",
        args: { sessionId: "chat-1", scheduleId: "cron-1" },
      },
    });
    // One positional is the job id: outside a chat there is no owner to name.
    expect(() => buildCliPlan(["chat", "scheduled-work", "cancel", "cron-1"])).toThrow(
      /needs the chat that owns the job/,
    );
    process.env.ADE_CHAT_SESSION_ID = "chat-self";
    const ownCancel = expectExecutePlan(buildCliPlan(["chat", "scheduled-work", "cancel", "cron-1"]));
    expect(ownCancel.steps[0]?.params).toMatchObject({
      arguments: { args: { sessionId: "chat-self", scheduleId: "cron-1" } },
    });
  });

  it("builds typed ade drafts commands", () => {
    const textOptions = {
      projectRoot: null,
      workspaceRoot: null,
      role: "agent" as const,
      headless: false,
      requireSocket: false,
      socketPath: null,
      pretty: false,
      text: true,
      json: false,
      timeoutMs: 1000,
    };
    const entries = [
      {
        id: "draft-1",
        text: "Standup digest",
        status: "scheduled",
        kind: "scheduled",
        scheduledAt: "2026-07-23T13:00:00.000Z",
        targetKind: "existing",
        targetSessionId: "chat-9",
        deliveryPolicy: "wait",
      },
      {
        id: "draft-2",
        text: "tonight's migration",
        status: "blocked",
        kind: "scheduled",
        targetKind: "existing",
        targetSessionId: "chat-gone",
        lastError: "target chat deleted",
      },
      {
        id: "draft-3",
        text: "refactor the sync layer",
        status: "draft",
        kind: "draft",
        createdAt: new Date(Date.now() - 120_000).toISOString(),
      },
    ];

    const list = expectExecutePlan(buildCliPlan(["drafts", "list"]));
    expect(list.label).toBe("drafts list");
    expect(list.formatter).toBe("drafts-list");
    expect(list.steps[0]?.params).toMatchObject({
      arguments: { domain: "chat", action: "listDrafts", args: {} },
    });
    expect(list.shapeResult?.({ result: { domain: "chat", action: "listDrafts", result: entries } }))
      .toEqual(entries);
    expect(list.tableText?.(entries)).toMatch(/status[\s\S]*scheduled[\s\S]*needs you[\s\S]*draft/);
    expect(formatOutput(entries, textOptions, list.formatter)).toMatch(
      /scheduled[\s\S]*→ chat chat-9[\s\S]*"Standup digest"[\s\S]*needs you[\s\S]*target chat deleted[\s\S]*"tonight's migration"[\s\S]*draft[\s\S]*"refactor the sync layer"/,
    );

    const scheduled = expectExecutePlan(buildCliPlan(["drafts", "list", "--scheduled"]));
    expect(scheduled.shapeResult?.({ result: { domain: "chat", action: "listDrafts", result: entries } }))
      .toEqual([entries[0]]);
    expect(() => buildCliPlan(["drafts", "list", "--scheduled", "--needs-you"])).toThrow(
      /not both/,
    );
    const needsYou = expectExecutePlan(buildCliPlan(["drafts", "list", "--needs-you"]));
    expect(needsYou.shapeResult?.({ result: { domain: "chat", action: "listDrafts", result: entries } }))
      .toEqual([entries[1]]);

    const create = expectExecutePlan(buildCliPlan([
      "drafts",
      "create",
      "--prompt",
      "Ship it",
      "--image",
      "./shot.png",
      "--provider",
      "codex",
    ]));
    expect(create.label).toBe("drafts create");
    expect(create.formatter).toBe("drafts-entry");
    expect(create.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "chat",
        action: "createDraft",
        args: {
          text: "Ship it",
          attachments: [{ path: path.resolve("./shot.png"), type: "image" }],
          provider: "codex",
        },
      },
    });

    const createScheduled = expectExecutePlan(buildCliPlan([
      "drafts",
      "create",
      "--prompt",
      "Ship it",
      "--at",
      "2999-07-23T01:05:00-04:00",
      "--target",
      "chat-9",
    ]));
    const createScheduleArgs = (createScheduled.steps[0]?.params as any).arguments.args.schedule;
    expect(createScheduleArgs).toMatchObject({
      scheduledAt: "2999-07-23T01:05:00-04:00",
      targetKind: "existing",
      targetSessionId: "chat-9",
      deliveryPolicy: "wait",
    });

    expect(() => buildCliPlan([
      "drafts",
      "create",
      "--prompt",
      "Ship it",
      "--at",
      "2999-07-23T01:05:00-04:00",
    ])).toThrow(/explicit target/);

    const schedule = expectExecutePlan(buildCliPlan([
      "drafts",
      "schedule",
      "draft-1",
      "--in",
      "90m",
      "--target",
      "chat-9",
    ]));
    expect(schedule.label).toBe("drafts schedule");
    const scheduleArgs = (schedule.steps[0]?.params as any).arguments.args;
    expect(scheduleArgs.id).toBe("draft-1");
    const fireAt = Date.parse(scheduleArgs.schedule.scheduledAt as string);
    expect((scheduleArgs.schedule.scheduledAt as string).endsWith("Z")).toBe(true);
    expect(fireAt).toBeGreaterThan(Date.now() + 89 * 60_000);
    expect(fireAt).toBeLessThan(Date.now() + 91 * 60_000);
    expect(scheduleArgs.schedule).toMatchObject({
      targetKind: "existing",
      targetSessionId: "chat-9",
      deliveryPolicy: "wait",
    });

    const scheduleNewChat = expectExecutePlan(buildCliPlan([
      "drafts",
      "schedule",
      "draft-1",
      "--in",
      "2h",
      "--new-chat",
      "--lane",
      "lane-7",
      "--provider",
      "codex",
      "--model",
      "openai/gpt-5.6-sol",
    ]));
    expect((scheduleNewChat.steps[0]?.params as any).arguments.args.schedule).toMatchObject({
      targetKind: "new",
      targetLaneId: "lane-7",
      provider: "codex",
      model: "openai/gpt-5.6-sol",
    });

    expect(() => buildCliPlan([
      "drafts",
      "schedule",
      "draft-1",
      "--at",
      "2999-07-23T01:05:00Z",
      "--new-chat",
      "--lane",
      "lane-7",
      "--provider",
      "codex",
    ])).toThrow(/needs --model/);
    expect(() => buildCliPlan([
      "drafts",
      "schedule",
      "draft-1",
      "--in",
      "90m",
      "--target",
      "chat-9",
      "--new-chat",
      "--lane",
      "lane-7",
    ])).toThrow(/Choose one target/);
    expect(() => buildCliPlan([
      "drafts",
      "schedule",
      "draft-1",
      "--in",
      "90m",
      "--target",
      "chat-9",
      "--at",
      "2999-07-23T01:05:00Z",
    ])).toThrow(/not both/);
    expect(() => buildCliPlan([
      "drafts",
      "schedule",
      "draft-1",
      "--at",
      "2999-07-23 01:05",
      "--target",
      "chat-9",
    ])).toThrow(/explicit offset or Z/);
    expect(() => buildCliPlan([
      "drafts",
      "schedule",
      "draft-1",
      "--in",
      "90m",
      "--if-late",
      "grace",
      "--target",
      "chat-9",
    ])).toThrow(/needs --grace/);

    const updateText = expectExecutePlan(buildCliPlan(["drafts", "update", "draft-1", "--prompt", "better text"]));
    expect(updateText.steps[0]?.params).toMatchObject({
      arguments: { action: "updateDraft", args: { id: "draft-1", text: "better text" } },
    });
    const unschedule = expectExecutePlan(buildCliPlan(["drafts", "update", "draft-1", "--unschedule"]));
    expect(unschedule.steps[0]?.params).toMatchObject({
      arguments: { action: "updateDraft", args: { id: "draft-1", unschedule: true } },
    });
    expect(() => buildCliPlan(["drafts", "update", "draft-1"])).toThrow(/needs --prompt/);
    expect(() => buildCliPlan(["drafts", "update", "draft-1", "--unschedule", "--in", "30m"])).toThrow(
      /not both/,
    );

    // Retiming reads the existing row first, then carries its target into the update.
    const retime = expectExecutePlan(buildCliPlan(["drafts", "update", "draft-1", "--in", "30m"]));
    expect(retime.steps[0]?.params).toMatchObject({
      arguments: { action: "listDrafts" },
    });
    const retimeStep = retime.steps[1]?.params;
    expect(typeof retimeStep).toBe("function");
    // The key is read off the first step rather than written again here. The
    // executor publishes a step's result under that step's OWN key after its
    // params run, so a plan whose two steps disagree about the name fails with
    // "No draft <id> on this machine" — and a test that spells the key itself
    // passes under either wiring.
    const listedKey = retime.steps[0]?.key as string;
    expect(listedKey).toBeTruthy();
    const retimeParams = (retimeStep as (values: any) => any)({
      [listedKey]: { domain: "chat", action: "listDrafts", result: [entries[0]] },
    });
    expect(retimeParams.arguments.args).toMatchObject({
      id: "draft-1",
      schedule: { targetKind: "existing", targetSessionId: "chat-9", deliveryPolicy: "wait" },
    });
    expect(() => (retimeStep as (values: any) => any)({
      [listedKey]: { domain: "chat", action: "listDrafts", result: [] },
    })).toThrow(/No draft draft-1/);

    const del = expectExecutePlan(buildCliPlan(["drafts", "delete", "draft-1"]));
    expect(del.label).toBe("drafts delete");
    expect(del.steps[0]?.params).toMatchObject({
      arguments: { action: "deleteDraft", args: { id: "draft-1" } },
    });
    expect(del.shapeResult?.({ result: true })).toEqual({ id: "draft-1", deleted: true });
    expect(del.shapeResult?.({ result: false })).toEqual({ id: "draft-1", deleted: false });
    expect(formatOutput({ id: "draft-1", deleted: true }, textOptions, del.formatter)).toMatch(
      /Deleted draft draft-1/,
    );

    const now = expectExecutePlan(buildCliPlan(["drafts", "now", "draft-1"]));
    expect(now.label).toBe("drafts now");
    expect(now.steps[0]?.params).toMatchObject({
      arguments: { action: "sendDraftNow", args: { id: "draft-1" } },
    });
    expect(now.shapeResult?.({ result: { ok: true } })).toEqual({ id: "draft-1", ok: true });
    expect(now.shapeResult?.({ result: { ok: false, error: "no such chat" } })).toEqual({
      id: "draft-1",
      ok: false,
      error: "no such chat",
    });
    expect(formatOutput({ id: "draft-1", ok: false, error: "no such chat" }, textOptions, now.formatter))
      .toMatch(/Could not deliver draft draft-1 — no such chat/);

    const show = expectExecutePlan(buildCliPlan(["drafts", "show", "draft-2"]));
    expect(show.label).toBe("drafts show");
    expect(show.formatter).toBe("drafts-show");
    expect(show.shapeResult?.({ result: { domain: "chat", action: "listDrafts", result: entries } }))
      .toEqual(entries[1]);
    expect(() => show.shapeResult?.({ result: { domain: "chat", action: "listDrafts", result: [] } }))
      .toThrow(/No draft draft-2/);
    expect(formatOutput(entries[0], textOptions, show.formatter)).toMatch(/DAEX draft draft-1[\s\S]*Standup digest/);

    expect(() => buildCliPlan(["drafts", "frobnicate"])).toThrow(/Unknown drafts subcommand/);
    expect(() => buildCliPlan(["drafts", "delete"])).toThrow(/a draft id is required/);
  });

  it("rejects prototype-sensitive generic ADE action arg paths", () => {
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    for (const arg of [
      "__proto__.polluted=true",
      "safe.__proto__.polluted=true",
      "constructor.prototype.polluted=true",
    ]) {
      expect(() =>
        buildCliPlan(["actions", "run", "git.status", "--arg", arg]),
      ).toThrow(/not allowed/);
    }

    expect(() =>
      buildCliPlan([
        "actions",
        "run",
        "git.status",
        "--arg-json",
        "prototype.polluted=true",
      ]),
    ).toThrow(/not allowed/);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("validates required arguments before service execution", () => {
    expect(() => buildCliPlan(["lanes", "create"])).toThrow(/name is required/);
    expect(() => buildCliPlan(["diff", "file", "--lane", "main"])).toThrow(
      /path is required/,
    );
    expect(() => buildCliPlan(["diff", "patch", "--lane", "main"])).toThrow(
      /path is required/,
    );
    expect(() => buildCliPlan(["files", "write", "src/index.ts"])).toThrow(
      /--text, --from-file, or --stdin/,
    );
    expect(() => buildCliPlan(["chat", "send", "hello"])).toThrow(
      /message text is required/,
    );
    expect(() => buildCliPlan(["tests", "run", "--lane", "main"])).toThrow(
      /--suite <id> or --command/,
    );
  });

  it("keeps quick-open flags out of the positional query", () => {
    // Option readers SPLICE the token out of `args`, and `query` falls back to
    // whatever is left (`args.join(" ")`). Assembling the query before the
    // flags were consumed sent "src --include-directories" to `file.quickOpen`,
    // so the folder search matched nothing.
    const quickOpenArgs = (argv: string[]) =>
      (expectExecutePlan(buildCliPlan(argv)).steps[0] as {
        params: { arguments: { action: string; args: Record<string, unknown> } };
      }).params.arguments;

    expect(quickOpenArgs(["files", "quick-open", "src", "--include-directories"])).toMatchObject({
      action: "quickOpen",
      args: { query: "src", includeDirectories: true },
    });

    expect(
      quickOpenArgs([
        "files",
        "quick-open",
        "app",
        "--include-ignored",
        "--limit",
        "5",
        "--include-directories",
      ]),
    ).toMatchObject({
      action: "quickOpen",
      args: { query: "app", limit: 5, includeIgnored: true, includeDirectories: true },
    });

    expect(
      quickOpenArgs(["files", "quick-open", "--query", "readme", "--include-directories"]),
    ).toMatchObject({
      action: "quickOpen",
      args: { query: "readme", includeDirectories: true },
    });

    expect(quickOpenArgs(["files", "quick-open", "src/lib"])).toMatchObject({
      action: "quickOpen",
      args: { query: "src/lib", includeDirectories: false },
    });
  });

  it("unwraps typed ADE action results while preserving actions run envelopes", () => {
    const connection = {
      mode: "headless" as const,
      projectRoot: "/tmp/project",
      workspaceRoot: "/tmp/project",
      socketPath: "/tmp/project/.ade/ade.sock",
      request: async () => null,
      close: () => {},
    };

    const typed = summarizeExecution({
      plan: { kind: "execute", label: "git status", steps: [] },
      connection,
      values: {
        result: {
          domain: "git",
          action: "getStatus",
          result: { clean: true },
          statusHints: {},
        },
      },
    } as any);
    expect(typed).toEqual({ clean: true });

    const escapeHatch = summarizeExecution({
      plan: { kind: "execute", label: "action run", steps: [] },
      connection,
      values: {
        result: {
          domain: "git",
          action: "getStatus",
          result: { clean: true },
          statusHints: {},
        },
      },
    } as any);
    expect(escapeHatch).toMatchObject({
      domain: "git",
      action: "getStatus",
      result: { clean: true },
    });

    for (const mode of ["headless", "desktop-socket"] as const) {
      const chatConnection = { ...connection, mode };
      const accountMachines = summarizeExecution({
        plan: expectExecutePlan(buildCliPlan(["machines", "list"])),
        connection: chatConnection,
        values: {
          result: {
            domain: "account",
            action: "listMachines",
            result: {
              state: "auth_expired",
              machines: [],
              message: "The machine directory rejected your ADE account session. Sign in again. Reason: invalid audience",
            },
            statusHints: {},
          },
        },
      } as any);
      expect(accountMachines).toEqual({
        state: "auth_expired",
        machines: [],
        message: "The machine directory rejected your ADE account session. Sign in again. Reason: invalid audience",
      });

      const chatCreateWithKickoff = summarizeExecution({
        plan: { kind: "execute", label: "chat create", steps: [] },
        connection: chatConnection,
        values: {
          session: {
            domain: "chat",
            action: "createSession",
            result: { sessionId: "chat-new" },
          },
          result: {
            domain: "chat",
            action: "messageSession",
            result: { ok: true, accepted: true, sessionId: "chat-new" },
          },
        },
      } as any);
      expect(chatCreateWithKickoff).toEqual({
        ok: true,
        session: { sessionId: "chat-new" },
        kickoff: { ok: true, accepted: true, sessionId: "chat-new" },
      });

      const newChatWithLaneAndKickoff = summarizeExecution({
        plan: { kind: "execute", label: "new chat", steps: [] },
        connection: chatConnection,
        values: {
          lane: { id: "lane-new", name: "fix-login" },
          session: {
            domain: "chat",
            action: "createSession",
            result: { sessionId: "chat-new" },
          },
          result: {
            domain: "chat",
            action: "messageSession",
            result: { ok: true, accepted: true, sessionId: "chat-new" },
          },
        },
      } as any);
      expect(newChatWithLaneAndKickoff).toEqual({
        ok: true,
        lane: { id: "lane-new", name: "fix-login" },
        session: { sessionId: "chat-new" },
        kickoff: { ok: true, accepted: true, sessionId: "chat-new" },
      });

      const chatRead = summarizeExecution({
        plan: { kind: "execute", label: "chat read", steps: [] },
        connection: chatConnection,
        values: {
          result: {
            domain: "chat",
            action: "readTranscript",
            result: { entries: [{ role: "user", text: mode }] },
          },
        },
      } as any);
      expect(chatRead).toEqual({ entries: [{ role: "user", text: mode }] });
    }
  });


  it("turns ADE action failure envelopes into CLI tool errors", () => {
    expect(() =>
      unwrapToolResult({
        ok: false,
        error: {
          code: -32011,
          message: "Action 'git.nonexistent_action' is not callable.",
        },
      }),
    ).toThrow(/not callable/);
  });

  it("renders richer doctor text", () => {
    const output = formatOutput(
      {
        ok: true,
        cliVersion: "0.0.0",
        mode: "headless",
        projectRoot: "/tmp/project",
        workspaceRoot: "/tmp/project",
        project: { projectInitialized: true },
        desktop: {
          socketAvailable: false,
          socketPath: "/tmp/project/.ade/ade.sock",
        },
        actions: { rpcActionCount: 10, actionCount: 42 },
        git: { message: "Git repository detected on main." },
        github: {
          message:
            "GitHub remote detected and a local auth mechanism is available.",
        },
        linear: { message: "Linear credentials are present locally." },
        providers: {
          message:
            "AI provider configuration or provider CLI availability was detected locally.",
        },
        computerUse: {
          message: "Local macOS computer-use fallback commands are available.",
        },
        path: { message: "ade is available on PATH." },
        recommendation: "Using live ADE desktop state.",
        recommendations: [],
      },
      {
        projectRoot: null,
        workspaceRoot: null,
        role: "agent",
        headless: false,
        requireSocket: false,
        socketPath: null,
        pretty: true,
        text: true,
        json: false,
        timeoutMs: 1000,
      },
      "doctor",
    );

    expect(output).toContain("DAEX doctor");
    expect(output).toContain("cli version");
    expect(output).toContain("service actions");
    expect(output).toContain("Git repository detected");
  });

  it("builds doctor as a read-only local command and keeps online checks explicit", () => {
    expect(buildCliPlan(["doctor"])).toEqual({ kind: "doctor", online: false });
    expect(buildCliPlan(["doctor", "--online"])).toEqual({ kind: "doctor", online: true });
  });

  // `ade triage` is the command for a machine where the brain is down, so its
  // parse must stay local: no socket, no project, and a bad `--provider` has to
  // surface as usage ("Run 'ade help'") rather than a stack trace.
  it("builds triage locally and resolves provider aliases at parse time", () => {
    expect(buildCliPlan(["triage"])).toEqual({ kind: "triage", agent: false, provider: null });
    expect(buildCliPlan(["triage", "--agent", "--provider", "cursor"]))
      .toEqual({ kind: "triage", agent: true, provider: "cursor-agent" });
    expect(() => buildCliPlan(["triage", "--provider", "gemini"]))
      .toThrow(/Unknown provider 'gemini'/);
  });

  it.skipIf(process.platform === "win32")("bounds doctor when a dead socket accepts a connection but never responds", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-doctor-dead-sock-"));
    const socketPath = path.join(root, "ade.sock");
    const acceptedSockets = new Set<net.Socket>();
    const server = net.createServer((socket) => {
      acceptedSockets.add(socket);
      socket.once("close", () => acceptedSockets.delete(socket));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
    const startedAt = Date.now();
    try {
      const result = await runCli(["--socket", socketPath, "doctor", "--json"]);
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.output)).toMatchObject({
        ok: false,
        rows: expect.arrayContaining([
          expect.objectContaining({ key: "brain", status: "fail" }),
        ]),
      });
      expect(Date.now() - startedAt).toBeLessThan(2_750);
    } finally {
      for (const socket of acceptedSockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 5_000);

  it("detects project-local Linear credentials in doctor readiness", () => {
    const previousAdeLinearApi = process.env.ADE_LINEAR_API;
    const previousLinearApiKey = process.env.LINEAR_API_KEY;
    const previousAdeLinearToken = process.env.ADE_LINEAR_TOKEN;
    const previousLinearToken = process.env.LINEAR_TOKEN;
    delete process.env.ADE_LINEAR_API;
    delete process.env.LINEAR_API_KEY;
    delete process.env.ADE_LINEAR_TOKEN;
    delete process.env.LINEAR_TOKEN;
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-linear-readiness-"));
    const store = new EncryptedFileCredentialStore({
      secretsDir: path.join(projectRoot, ".ade", "secrets"),
    });
    store.setSync("linear.token.v1", "lin_project_token");

    try {
      const readiness = checkLinearReadiness(projectRoot);
      expect(readiness.ready).toBe(true);
      expect(readiness.details).toMatchObject({
        projectCredentialStoreTokenPresent: true,
        tokenEnvPresent: false,
      });
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
      if (previousAdeLinearApi === undefined) delete process.env.ADE_LINEAR_API;
      else process.env.ADE_LINEAR_API = previousAdeLinearApi;
      if (previousLinearApiKey === undefined) delete process.env.LINEAR_API_KEY;
      else process.env.LINEAR_API_KEY = previousLinearApiKey;
      if (previousAdeLinearToken === undefined) delete process.env.ADE_LINEAR_TOKEN;
      else process.env.ADE_LINEAR_TOKEN = previousAdeLinearToken;
      if (previousLinearToken === undefined) delete process.env.LINEAR_TOKEN;
      else process.env.LINEAR_TOKEN = previousLinearToken;
    }
  });

  it("attempts Windows named-pipe desktop sockets without filesystem existence checks", () => {
    expect(shouldAttemptDesktopSocketConnection("\\\\.\\pipe\\ade-123")).toBe(
      true,
    );
    expect(shouldAttemptDesktopSocketConnection("//./pipe/ade-123")).toBe(true);
  });

  it("finds the Windows desktop executable beside a packaged CLI resource", () => {
    const installRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-windows-desktop-"));
    const cliEntry = path.join(installRoot, "resources", "ade-cli", "cli.cjs");
    const appPath = path.join(installRoot, "ADE.exe");
    fs.mkdirSync(path.dirname(cliEntry), { recursive: true });
    fs.writeFileSync(cliEntry, "");
    fs.writeFileSync(appPath, "");

    try {
      expect(resolveWindowsDesktopExecutable({
        appName: "ADE",
        env: {},
        execPath: path.join(installRoot, "node.exe"),
        entryPath: cliEntry,
      })).toBe(appPath);
    } finally {
      fs.rmSync(installRoot, { recursive: true, force: true });
    }
  });

  it("does not reuse a Stable executable when ADE Beta was requested", () => {
    const installRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-windows-beta-desktop-"));
    const stableRoot = path.join(installRoot, "Programs", "ADE");
    const stablePath = path.join(stableRoot, "ADE.exe");
    const stableEntryPath = path.join(stableRoot, "resources", "ade-cli", "cli.cjs");
    const betaPath = path.join(installRoot, "Programs", "ADE Beta", "ADE Beta.exe");
    fs.mkdirSync(path.dirname(stableEntryPath), { recursive: true });
    fs.writeFileSync(stablePath, "");
    fs.writeFileSync(stableEntryPath, "");
    fs.mkdirSync(path.dirname(betaPath), { recursive: true });
    fs.writeFileSync(betaPath, "");

    try {
      expect(resolveWindowsDesktopExecutable({
        appName: "ADE Beta",
        env: { LOCALAPPDATA: installRoot },
        execPath: stablePath,
        entryPath: stableEntryPath,
      })).toBe(betaPath);
    } finally {
      fs.rmSync(installRoot, { recursive: true, force: true });
    }
  });

  it("lists lanes one per line with id and branch", () => {
    const listed = renderLaneGraph({
      lanes: [
        { id: "main", name: "main", branchRef: "main" },
        { id: "feature", name: "feature", branchRef: "feature-1" },
      ],
    });

    expect(listed.split("\n")).toEqual([
      "DAEX lanes",
      "main (id: main) [main]",
      "feature (id: feature) [feature-1]",
    ]);
  });

  it("renders linked Linear issue identifiers in lane graph and detail text", () => {
    const lane = {
      id: "lane-linear",
      name: "ADE-69 Fix linked lane",
      branchRef: "ade-69-fix-linked-lane",
      linearIssue: {
        id: "issue-69",
        identifier: "ADE-69",
        title: "Fix linked lane",
      },
      linearIssueLinks: [
        {
          id: "link-70",
          issue: { id: "issue-70", identifier: "ADE-70", title: "Follow-up" },
        },
      ],
    };

    expect(renderLaneGraph({ lanes: [lane] })).toContain(
      "ADE-69 Fix linked lane (id: lane-linear) [ade-69-fix-linked-lane] {ADE-69, ADE-70}",
    );

    const detail = formatOutput(
      { lane },
      {
        projectRoot: null,
        workspaceRoot: null,
        role: "agent",
        headless: false,
        requireSocket: false,
        socketPath: null,
        pretty: false,
        text: true,
        json: false,
        timeoutMs: 1000,
      },
      "lane-detail",
    );
    expect(detail).toContain("linear issue");
    expect(detail).toContain("ADE-69: Fix linked lane");
    expect(detail).toContain("ADE-70: Follow-up");
  });

  it("accepts --option=value syntax equivalently to --option value", () => {
    const spaced = parseCliArgs([
      "--project-root",
      "/tmp/project",
      "--role",
      "cto",
      "lanes",
      "list",
    ]);
    const joined = parseCliArgs([
      "--project-root=/tmp/project",
      "--role=cto",
      "lanes",
      "list",
    ]);
    expect(joined.options.projectRoot).toBe(spaced.options.projectRoot);
    expect(joined.options.role).toBe("cto");
    expect(joined.command).toEqual(["lanes", "list"]);
  });

  it("prefers headless mode for local proof capture commands", () => {
    const screenshot = buildCliPlan(["proof", "screenshot"]);
    const capture = buildCliPlan([
      "proof",
      "capture",
      "--caption",
      "Done",
      "--owner-kind",
      "chat",
      "--owner-id",
      "chat-1",
    ]);
    const record = buildCliPlan(["proof", "record", "--seconds", "3"]);
    const list = buildCliPlan(["proof", "list"]);

    expect(screenshot.kind).toBe("execute");
    expect(capture.kind).toBe("execute");
    expect(record.kind).toBe("execute");
    expect(list.kind).toBe("execute");
    if (
      screenshot.kind !== "execute" ||
      capture.kind !== "execute" ||
      record.kind !== "execute" ||
      list.kind !== "execute"
    )
      return;

    // The lane display lives in the running brain, so the default path does
    // not force an in-process runtime; only --real-screen still prefers one.
    expect(screenshot.preferHeadless).toBeUndefined();
    expect(capture.preferHeadless).toBeUndefined();
    expect(capture.steps[0]?.params).toMatchObject({
      name: "screenshot_environment",
      arguments: {
        name: "Done",
        ownerKind: "chat",
        ownerId: "chat-1",
        // Only a proof-named command files a drawer record; the bare tool is
        // scratch agent vision.
        proof: true,
      },
    });
    expect((screenshot.steps[0]?.params as any)?.arguments?.proof).toBe(true);
    expect((record.steps[0]?.params as any)?.arguments?.proof).toBe(true);
    expect((capture.steps[0]?.params as any)?.arguments?.realScreen).toBeUndefined();
    expect((record.steps[0]?.params as any)?.arguments?.realScreen).toBeUndefined();
    expect(record.preferHeadless).toBeUndefined();
    expect(list.preferHeadless).toBeUndefined();

    for (const argv of [
      ["proof", "capture", "--real-screen", "--caption", "Done"],
      ["proof", "record", "--real-screen", "--seconds", "3"],
    ]) {
      const plan = buildCliPlan(argv);
      if (plan.kind !== "execute") throw new Error("expected an execute plan");
      expect((plan.steps[0]?.params as any)?.arguments).toMatchObject({ proof: true, realScreen: true });
      expect(plan.preferHeadless).toBe(true);
    }
  });

  it("maps proof attach to visual artifact ingestion", () => {
    const plan = buildCliPlan([
      "proof",
      "attach",
      "/tmp/done.png",
      "--caption",
      "Checkout complete",
      "--owner-kind",
      "chat",
      "--owner-id",
      "chat-1",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;

    expect(plan.steps[0]?.params).toMatchObject({
      name: "ingest_computer_use_artifacts",
      arguments: {
        backendStyle: "manual",
        backendName: "ade-cli",
        toolName: "proof attach",
        ownerKind: "chat",
        ownerId: "chat-1",
        inputs: [
          {
            kind: "screenshot",
            title: "Checkout complete",
            description: "Checkout complete",
            path: path.resolve("/tmp/done.png"),
          },
        ],
      },
    });
  });

  describe("proof callerRoot derivation", () => {
    const laneEnvKeys = ["ADE_WORKSPACE_ROOT", "ADE_LANE_ID"] as const;
    const previous = new Map<string, string | undefined>();

    beforeEach(() => {
      for (const key of laneEnvKeys) {
        previous.set(key, process.env[key]);
        delete process.env[key];
      }
    });

    afterEach(() => {
      for (const key of laneEnvKeys) {
        const value = previous.get(key);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    it("passes the caller cwd when ingesting proof with no lane env", () => {
      const plan = buildCliPlan([
        "proof",
        "ingest",
        "--input-json",
        JSON.stringify({
          backendStyle: "external_cli",
          backendName: "agent-browser",
          inputs: [{ kind: "screenshot", path: "shots/proof.png" }],
        }),
      ]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") throw new Error("Expected proof ingest to produce an execute plan");

      expect(plan.steps[0]?.params).toMatchObject({
        name: "ingest_computer_use_artifacts",
        arguments: {
          callerRoot: process.cwd(),
          callerRootSource: "cwd",
          inputs: [{ kind: "screenshot", path: "shots/proof.png" }],
        },
      });
    });

    it("resolves a relative proof attach path against the caller's cwd", () => {
      // The agent's cwd is its lane worktree; the runtime storing the artifact
      // runs at the project root. Resolving here is what stops the runtime from
      // having to guess which tree a bare "shots/proof.png" belongs to.
      const plan = buildCliPlan(["proof", "attach", "shots/proof.png"]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") throw new Error("Expected proof attach to produce an execute plan");

      const args = plan.steps[0]?.params?.arguments as Record<string, unknown>;
      expect(args.callerRoot).toBe(process.cwd());
      expect((args.inputs as Array<{ path: string }>)[0]?.path).toBe(
        path.resolve(process.cwd(), "shots/proof.png"),
      );
    });

    it("prefers the lane worktree in ADE_WORKSPACE_ROOT over the shell cwd", () => {
      // A coordinator can spawn `ade proof attach` from a shell parked outside
      // the lane worktree while still carrying the lane's env. Sending the cwd
      // there is what got six attaches rejected as an unauthorized callerRoot.
      process.env.ADE_WORKSPACE_ROOT = "/repo/.ade/worktrees/lane-9";
      const plan = buildCliPlan(["proof", "attach", "/tmp/shot.png"]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") throw new Error("Expected proof attach to produce an execute plan");

      const args = plan.steps[0]?.params?.arguments as Record<string, unknown>;
      expect(args.callerRoot).toBe(path.resolve("/repo/.ade/worktrees/lane-9"));
      expect(args.callerRootSource).toBe("env DAEX_WORKSPACE_ROOT");
    });

    it("lets the runtime resolve the worktree when only ADE_LANE_ID is set", () => {
      // Only the runtime can map a lane id to a worktree path, so omitting
      // callerRoot is the env-derived answer — not a silent fallback to cwd,
      // which is the path that was never authorized.
      process.env.ADE_LANE_ID = "lane-9";
      const plan = buildCliPlan(["proof", "attach", "/tmp/shot.png"]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") throw new Error("Expected proof attach to produce an execute plan");

      const args = plan.steps[0]?.params?.arguments as Record<string, unknown>;
      expect(args.callerRoot).toBeUndefined();
      expect(args.callerRootSource).toBe(
        "env DAEX_LANE_ID=lane-9 (runtime-resolved lane worktree)",
      );
    });
  });

  describe("proof filing confirmation", () => {
    const connection = {
      mode: "runtime-socket" as const,
      projectRoot: "/unused",
      workspaceRoot: "/unused",
      socketPath: "/tmp/ade.sock",
      request: async () => null,
      close: () => {},
    };
    const textOpts = () => ({
      ...baseResolveOpts(),
      projectRoot: null,
      workspaceRoot: null,
      text: true,
    });
    const ingestResult = {
      artifacts: [
        {
          id: "artifact-1",
          kind: "screenshot",
          title: "roots check",
          uri: ".ade/artifacts/computer-use/artifact-1.png",
          laneId: "lane-9",
        },
      ],
      links: [
        { artifactId: "artifact-1", ownerKind: "lane", ownerId: "lane-9" },
        {
          artifactId: "artifact-1",
          ownerKind: "chat_session",
          ownerId: "8f3c2a11-4d5e-4f60-9a1b-2c3d4e5f6071",
        },
      ],
    };

    it("verifies the record by re-reading it and ends with the confirmation line", () => {
      const plan = expectExecutePlan(
        buildCliPlan(["proof", "attach", "/tmp/shot.png", "--caption", "roots check"]),
      );
      expect(plan.proofFiling).toEqual({ command: "proof attach", verify: true });
      expect(plan.steps[1]?.params).toMatchObject({
        name: "list_computer_use_artifacts",
      });

      const summarized = summarizeExecution({
        plan,
        connection,
        values: {
          result: ingestResult,
          verify: { artifacts: [{ id: "artifact-1" }] },
        },
      });
      const output = formatOutput(summarized, textOpts(), inferFormatter(plan));
      expect(output.trimEnd().split("\n").at(-1)).toBe(
        "Attached 1 artifact to lane lane-9 / chat 8f3c2a11 (roots check)",
      );
    });

    it("prints the broker's warning about an older video before the confirmation line", () => {
      const plan = expectExecutePlan(buildCliPlan(["proof", "attach", "/tmp/clip.mp4"]));
      const warning = "This video was recorded at 5:19 AM, before this request. It will be marked as older in the proof drawer.";
      const summarized = summarizeExecution({
        plan,
        connection,
        values: {
          result: { ...ingestResult, warnings: [warning] },
          verify: { artifacts: [{ id: "artifact-1" }] },
        },
      }) as Record<string, unknown>;
      expect(summarized.warnings).toEqual([warning]);
      const output = formatOutput(summarized, textOpts(), inferFormatter(plan));
      expect(output).toContain(`warning: ${warning}`);
      expect(output.trimEnd().split("\n").at(-1)).toMatch(/^Attached 1 artifact/);
    });

    it("names the lane display a proof capture used", () => {
      const plan = expectExecutePlan(buildCliPlan(["proof", "capture", "--caption", "roots check"]));
      const summarized = summarizeExecution({
        plan,
        connection,
        values: {
          result: {
            ...ingestResult,
            capturedFrom: { kind: "mac_desktop", laneId: "lane-9", displayName: "ADE · lane-9", width: 1440, height: 900 },
          },
          verify: { artifacts: [{ id: "artifact-1" }] },
        },
      }) as Record<string, unknown>;
      expect(summarized.capturedFrom).toBe("Mac Desktop display ADE · lane-9 (1440x900)");
      const output = formatOutput(summarized, textOpts(), inferFormatter(plan));
      expect(output).toContain("captured from: Mac Desktop display ADE · lane-9 (1440x900)");
      expect(output.trimEnd().split("\n").at(-1)).toMatch(/^Attached 1 artifact/);
    });

    it("fails when the filed artifact cannot be read back", () => {
      const plan = expectExecutePlan(buildCliPlan(["proof", "attach", "/tmp/shot.png"]));
      // The word "failed" is load-bearing: a caller grepping stderr for it is
      // the whole reason an empty drawer went unnoticed for six attaches.
      expect(() =>
        summarizeExecution({
          plan,
          connection,
          values: { result: ingestResult, verify: { artifacts: [] } },
        }),
      ).toThrow(/proof attach failed — the runtime reported artifact-1/);
    });

    it("fails when the record lands with no lane and no chat session", () => {
      // The incident this guard exists for. The runtime filed the row, the
      // re-read found it — because the unscoped caller lists project-wide —
      // and the only owner was a process id, so no drawer could show it. The
      // agent read "verified" and told its owner the proof was attached.
      const plan = expectExecutePlan(buildCliPlan(["proof", "attach", "/tmp/shot.png"]));
      const orphaned = {
        artifacts: [{ id: "artifact-1", kind: "screenshot", title: "orphan", laneId: null }],
        links: [
          { artifactId: "artifact-1", ownerKind: "chat_session", ownerId: "ade-cli:56056" },
        ],
      };
      expect(() =>
        summarizeExecution({
          plan,
          connection,
          values: { result: orphaned, verify: { artifacts: [{ id: "artifact-1" }] } },
        }),
      ).toThrow(/proof attach failed — filed artifact-1 with no lane, chat session, automation run, PR or issue/);
    });

    it("accepts the owners the server accepts: an automation run, a PR or an issue", () => {
      // The server stores these, so failing here would turn the retry into a PROOF_DUPLICATE.
      const plan = expectExecutePlan(buildCliPlan(["proof", "attach", "/tmp/shot.png"]));
      for (const ownerKind of ["automation_run", "github_pr", "linear_issue"]) {
        const filed = {
          artifacts: [{ id: "artifact-1", kind: "screenshot", title: "run proof", laneId: null }],
          links: [{ artifactId: "artifact-1", ownerKind, ownerId: "owner-1" }],
        };
        const summarized = summarizeExecution({
          plan,
          connection,
          values: { result: filed, verify: { artifacts: [{ id: "artifact-1" }] } },
        }) as Record<string, unknown>;
        expect(summarized.ok, ownerKind).toBe(true);
      }
    });

    it("fails when the runtime files nothing at all", () => {
      const plan = expectExecutePlan(buildCliPlan(["proof", "capture", "--caption", "x"]));
      expect(plan.proofFiling).toEqual({ command: "proof capture", verify: true });
      expect(() =>
        summarizeExecution({
          plan,
          connection,
          values: {
            result: { proof: false, artifacts: [], links: [], note: "Scratch capture" },
          },
        }),
      ).toThrow(/proof capture failed — the runtime filed no proof record: Scratch capture/);
    });

    it("skips the re-read only when --no-verify is passed", () => {
      const plan = expectExecutePlan(
        buildCliPlan(["proof", "attach", "/tmp/shot.png", "--no-verify"]),
      );
      expect(plan.proofFiling).toEqual({ command: "proof attach", verify: false });
      expect(plan.steps).toHaveLength(1);
      const summarized = summarizeExecution({ plan, connection, values: { result: ingestResult } });
      expect(formatOutput(summarized, textOpts(), inferFormatter(plan))).toContain(
        "verified: skipped (--no-verify)",
      );
    });

    it("headers proof list with the owner scope it listed", () => {
      const listPlan = expectExecutePlan(buildCliPlan(["proof", "list"]));
      const output = formatOutput(
        {
          scope: {
            projectWide: false,
            owners: [
              { kind: "lane", id: "lane-9" },
              { kind: "chat_session", id: "8f3c2a11-4d5e-4f60-9a1b-2c3d4e5f6071" },
            ],
          },
          artifacts: [
            {
              id: "artifact-1",
              kind: "screenshot",
              createdAt: "2026-09-08T10:00:00.000Z",
              title: "roots check",
              uri: ".ade/artifacts/computer-use/artifact-1.png",
              links: [
                { ownerKind: "lane", ownerId: "lane-9" },
                { ownerKind: "chat_session", ownerId: "8f3c2a11-4d5e-4f60-9a1b-2c3d4e5f6071" },
              ],
            },
          ],
        },
        textOpts(),
        inferFormatter(listPlan),
      );
      expect(output).toContain("Proof for lane lane-9 · chat 8f3c2a11: 1 artifact");
      expect(output).toContain("owner");
      expect(output).toContain("lane lane-9 · chat 8f3c2a11");
    });
  });

  it("maps proof rm and prune --broken to the delete actions", () => {
    const rm = buildCliPlan(["proof", "rm", "artifact-1", "artifact-2"]);
    expect(rm.kind).toBe("execute");
    if (rm.kind !== "execute") throw new Error("Expected proof rm to produce an execute plan");
    expect(rm.steps[0]?.params).toMatchObject({
      name: "delete_computer_use_artifacts",
      arguments: { artifactIds: ["artifact-1", "artifact-2"] },
    });

    const prune = buildCliPlan(["proof", "prune", "--broken"]);
    expect(prune.kind).toBe("execute");
    if (prune.kind !== "execute") throw new Error("Expected proof prune --broken to produce an execute plan");
    expect(prune.steps[0]?.params).toMatchObject({
      name: "prune_broken_computer_use_artifacts",
    });

    // Bare `prune` only reports; removal has to be asked for explicitly.
    const dryRun = buildCliPlan(["proof", "prune"]);
    expect(dryRun.kind).toBe("execute");
    if (dryRun.kind !== "execute") throw new Error("Expected bare proof prune to produce an execute plan");
    expect(dryRun.steps[0]?.params).toMatchObject({
      name: "list_broken_computer_use_artifacts",
    });
  });

  it("maps proof broken and recover to artifact repair actions", () => {
    const broken = buildCliPlan(["proof", "broken", "--arg", "limit=25"]);
    expect(broken.kind).toBe("execute");
    if (broken.kind !== "execute") throw new Error("Expected proof broken to produce an execute plan");
    expect(broken.steps[0]?.params).toEqual({
      name: "list_broken_computer_use_artifacts",
      arguments: { limit: 25 },
    });

    const recover = buildCliPlan(["proof", "recover", "artifact-1"]);
    expect(recover.kind).toBe("execute");
    if (recover.kind !== "execute") throw new Error("Expected proof recover to produce an execute plan");
    expect(recover.steps[0]?.params).toEqual({
      name: "recover_computer_use_artifact",
      arguments: { artifactId: "artifact-1" },
    });
  });

  it("rejects invalid --role values", () => {
    expect(() => parseCliArgs(["--role", "bogus", "lanes", "list"])).toThrow(
      /--role must be one of/,
    );
  });

  it("maps default lanes/git/prs subcommands to the right RPC actions", () => {
    const lanes = buildCliPlan(["lanes", "list"]);
    expect(lanes.kind).toBe("execute");
    if (lanes.kind !== "execute") return;
    expect(lanes.visualizer).toBe("lanes");
    expect(lanes.steps[0]?.params).toEqual({
      name: "list_lanes",
      arguments: { includeArchived: false },
    });

    const git = buildCliPlan(["git", "status"]);
    expect(git.kind).toBe("execute");
    if (git.kind !== "execute") return;
    expect(git.steps[0]?.params).toEqual({
      name: "git_get_sync_status",
      arguments: {},
    });

    const prs = buildCliPlan(["prs", "list"]);
    expect(prs.kind).toBe("execute");
    if (prs.kind !== "execute") return;
    expect(prs.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "pr", action: "listAll", args: {} },
    });
  });

  it("maps prs comment-edit and comment-react to pr domain actions", () => {
    const edit = buildCliPlan([
      "prs",
      "comment-edit",
      "pr-1",
      "--comment",
      "555",
      "--body",
      "Edited body",
      "--source",
      "review",
    ]);
    expect(edit.kind).toBe("execute");
    if (edit.kind !== "execute") throw new Error("Expected prs comment-edit to produce an execute plan");
    expect(edit.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "pr",
        action: "updateComment",
        args: {
          prId: "pr-1",
          commentId: "555",
          body: "Edited body",
          source: "review",
        },
      },
    });

    const react = buildCliPlan([
      "prs",
      "comment-react",
      "pr-1",
      "--comment-id",
      "555",
      "--content",
      "+1",
    ]);
    expect(react.kind).toBe("execute");
    if (react.kind !== "execute") throw new Error("Expected prs comment-react to produce an execute plan");
    expect(react.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "pr",
        action: "reactToComment",
        args: {
          prId: "pr-1",
          commentId: "555",
          content: "+1",
        },
      },
    });

    expect(() =>
      buildCliPlan(["prs", "comment-edit", "pr-1", "--comment", "1", "--body", "x", "--source", "gist"]),
    ).toThrow(/--source must be issue or review/);
  });

  it("keeps the remote branch on prs land unless --delete-remote-branch is passed", () => {
    const kept = buildCliPlan(["prs", "land", "gh:acme/ade#42", "--method", "squash"]);
    expect(kept.kind).toBe("execute");
    if (kept.kind !== "execute") throw new Error("Expected prs land to produce an execute plan");
    expect(kept.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "pr",
        action: "land",
        args: { prId: "gh:acme/ade#42", method: "squash", deleteRemoteBranch: false },
      },
    });

    const deleted = buildCliPlan([
      "prs",
      "land",
      "pr-1",
      "--method",
      "squash",
      "--delete-remote-branch",
    ]);
    expect(deleted.kind).toBe("execute");
    if (deleted.kind !== "execute") throw new Error("Expected prs land to produce an execute plan");
    expect(deleted.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "pr",
        action: "land",
        args: { prId: "pr-1", method: "squash", deleteRemoteBranch: true },
      },
    });
  });

  it("routes prs close/reopen/cleanup-branch to pr actions with a synthetic GitHub id", () => {
    // Merging no longer deletes the head branch, so cleanup has to be reachable
    // on its own — and all three run on a PR that has no ADE row.
    const closed = buildCliPlan(["prs", "close", "gh:acme/ade#42"]);
    if (closed.kind !== "execute") throw new Error("Expected prs close to produce an execute plan");
    expect(closed.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "pr", action: "closePr", args: { prId: "gh:acme/ade#42" } },
    });

    const reopened = buildCliPlan(["prs", "reopen", "gh:acme/ade#42"]);
    if (reopened.kind !== "execute") throw new Error("Expected prs reopen to produce an execute plan");
    expect(reopened.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "pr", action: "reopenPr", args: { prId: "gh:acme/ade#42" } },
    });

    // Service defaults, made explicit: local branch goes, remote branch stays.
    const cleanup = buildCliPlan(["prs", "cleanup-branch", "gh:acme/ade#42"]);
    if (cleanup.kind !== "execute") throw new Error("Expected prs cleanup-branch to produce an execute plan");
    expect(cleanup.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "pr",
        action: "cleanupBranch",
        args: { prId: "gh:acme/ade#42", deleteLocalBranch: true, deleteRemoteBranch: false },
      },
    });

    const cleanupBoth = buildCliPlan([
      "prs",
      "cleanup-branch",
      "pr-1",
      "--delete-remote-branch",
      "--keep-local",
      "--remote",
      "upstream",
    ]);
    if (cleanupBoth.kind !== "execute") throw new Error("Expected prs cleanup-branch to produce an execute plan");
    expect(cleanupBoth.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "pr",
        action: "cleanupBranch",
        args: {
          prId: "pr-1",
          deleteLocalBranch: false,
          deleteRemoteBranch: true,
          remoteName: "upstream",
        },
      },
    });
  });

  it("routes prs draft/ready/auto-merge and assignees to pr actions", () => {
    const argsOf = (argv: string[]) => {
      const plan = buildCliPlan(argv);
      if (plan.kind !== "execute") throw new Error(`Expected ${argv.join(" ")} to produce an execute plan`);
      return plan.steps[0]?.params;
    };
    expect(argsOf(["prs", "draft", "pr-1"])).toEqual({
      name: "run_ade_action",
      arguments: { domain: "pr", action: "setDraft", args: { prId: "pr-1", draft: true } },
    });
    expect(argsOf(["prs", "ready", "gh:acme/ade#42"])).toEqual({
      name: "run_ade_action",
      arguments: { domain: "pr", action: "setDraft", args: { prId: "gh:acme/ade#42", draft: false } },
    });
    expect(argsOf(["prs", "auto-merge", "pr-1", "on", "--method", "rebase"])).toEqual({
      name: "run_ade_action",
      arguments: { domain: "pr", action: "setAutoMerge", args: { prId: "pr-1", enabled: true, method: "rebase" } },
    });
    expect(argsOf(["prs", "auto-merge", "pr-1"])).toEqual({
      name: "run_ade_action",
      arguments: { domain: "pr", action: "setAutoMerge", args: { prId: "pr-1", enabled: true } },
    });
    expect(argsOf(["prs", "auto-merge", "pr-1", "off"])).toEqual({
      name: "run_ade_action",
      arguments: { domain: "pr", action: "setAutoMerge", args: { prId: "pr-1", enabled: false } },
    });
    expect(() => buildCliPlan(["prs", "auto-merge", "pr-1", "maybe"])).toThrow(/on or off/);
    expect(() => buildCliPlan(["prs", "auto-merge", "pr-1", "off", "--method", "squash"])).toThrow(/--method/);
    expect(() => buildCliPlan(["prs", "auto-merge", "pr-1", "--method", "fast"])).toThrow(/merge, squash, or rebase/);
    expect(argsOf(["prs", "assignees", "pr-1", "--add", "alice,bob", "--remove", "carol"])).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "pr",
        action: "setAssignees",
        args: { prId: "pr-1", add: ["alice", "bob"], remove: ["carol"] },
      },
    });
    expect(argsOf(["prs", "assignees", "pr-1", "--add-assignee", "alice", "--add", "bob"])).toEqual({
      name: "run_ade_action",
      arguments: { domain: "pr", action: "setAssignees", args: { prId: "pr-1", add: ["alice", "bob"] } },
    });
    expect(() => buildCliPlan(["prs", "assignees", "pr-1"])).toThrow(/--add or --remove/);
  });

  it("maps git user-identity and prs list-open to typed RPC tools", () => {
    const identity = buildCliPlan(["git", "user-identity"]);
    expect(identity.kind).toBe("execute");
    if (identity.kind !== "execute") return;
    expect(identity.steps[0]?.params).toEqual({
      name: "git_get_user_identity",
      arguments: {},
    });

    const openPrs = buildCliPlan(["prs", "list-open"]);
    expect(openPrs.kind).toBe("execute");
    if (openPrs.kind !== "execute") return;
    expect(openPrs.steps[0]?.params).toEqual({
      name: "prs_list_open",
      arguments: {},
    });
  });

  it("maps lane delete flags to the shared lane action", () => {
    const plan = buildCliPlan([
      "lanes",
      "delete",
      "lane-old",
      "--force",
      "--delete-branch",
      "--delete-remote-branch",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") throw new Error(`expected execute plan, got ${plan.kind}`);
    expect(plan.label).toBe("lane delete");
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "lane",
        action: "delete",
        args: {
          laneId: "lane-old",
          force: true,
          deleteBranch: true,
          deleteRemoteBranch: true,
        },
      },
    });
  });

  it("forwards bounded PR GitHub snapshot options to the runtime action", () => {
    const snapshot = buildCliPlan([
      "prs",
      "github-snapshot",
      "--include-external-closed",
      "--history-page-limit",
      "4",
      "--include-state-counts",
      "--no-revalidate",
    ]);
    expect(snapshot.kind).toBe("execute");
    if (snapshot.kind !== "execute") return;
    expect(snapshot.label).toBe("PR GitHub snapshot");
    expect(snapshot.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "pr",
        action: "getGithubSnapshot",
        args: {
          force: false,
          includeExternalClosed: true,
          historyPageLimit: 4,
          includeStateCounts: true,
          revalidate: false,
        },
      },
    });

    expect(() => buildCliPlan([
      "prs",
      "github-snapshot",
      "--history-page-limit",
      "0",
    ])).toThrow("--history-page-limit must be a positive integer.");
  });

  it("maps typed GitHub stack commands to PR actions", () => {
    const create = buildCliPlan([
      "prs",
      "stacks",
      "create",
      "--owner",
      "arul28",
      "--repo",
      "ADE",
      "--pulls",
      "964,965",
    ]);
    expect(create.kind).toBe("execute");
    if (create.kind !== "execute") return;
    expect(create.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "pr",
        action: "createGithubStack",
        args: {
          repoOwner: "arul28",
          repoName: "ADE",
          pullRequests: [964, 965],
        },
      },
    });

    const unstack = buildCliPlan([
      "prs",
      "stacks",
      "unstack",
      "--stack",
      "12",
    ]);
    expect(unstack.kind).toBe("execute");
    if (unstack.kind !== "execute") return;
    expect(unstack.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "pr",
        action: "unstackGithubStack",
        args: { stackNumber: 12 },
      },
    });

    expect(() => buildCliPlan([
      "prs",
      "stacks",
      "create",
      "--pulls",
      "964,nope",
    ])).toThrow("--pulls must contain only positive pull request numbers.");
  });

  it("maps discoverable git status, sync, and conflict helpers to existing actions", () => {
    const fullStatus = buildCliPlan([
      "git",
      "status",
      "--full",
      "--lane",
      "lane-1",
    ]);
    expect(fullStatus.kind).toBe("execute");
    if (fullStatus.kind !== "execute") return;
    expect(fullStatus.label).toBe("lane status");
    expect(fullStatus.steps[0]?.params).toEqual({
      name: "get_lane_status",
      arguments: { laneId: "lane-1" },
    });

    const sync = buildCliPlan([
      "git",
      "sync",
      "--lane",
      "lane-1",
      "--rebase",
      "--base",
      "main",
    ]);
    expect(sync.kind).toBe("execute");
    if (sync.kind !== "execute") return;
    expect(sync.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "git",
        action: "sync",
        args: { laneId: "lane-1", mode: "rebase", baseRef: "main" },
      },
    });

    const pull = buildCliPlan([
      "git",
      "pull",
      "--lane",
      "lane-1",
      "--rebase",
    ]);
    expect(pull.kind).toBe("execute");
    if (pull.kind !== "execute") return;
    expect(pull.steps[0]?.params).toEqual({
      name: "git_pull",
      arguments: { laneId: "lane-1", mode: "rebase" },
    });
    expect(() =>
      buildCliPlan([
        "git",
        "pull",
        "--lane",
        "lane-1",
        "--mode",
        "merge",
        "--rebase",
      ]),
    ).toThrow(/either --mode or a mode flag/);

    const undo = buildCliPlan([
      "git",
      "undo",
      "--lane",
      "lane-1",
    ]);
    expect(undo.kind).toBe("execute");
    if (undo.kind !== "execute") return;
    expect(undo.steps[0]?.params).toEqual({
      name: "git_undo_last_head_change",
      arguments: { laneId: "lane-1" },
    });

    const redo = buildCliPlan([
      "git",
      "redo",
      "--lane",
      "lane-1",
    ]);
    expect(redo.kind).toBe("execute");
    if (redo.kind !== "execute") return;
    expect(redo.steps[0]?.params).toEqual({
      name: "git_redo_last_head_change",
      arguments: { laneId: "lane-1" },
    });

    const conflictShow = buildCliPlan([
      "git",
      "conflict",
      "show",
      "--lane",
      "lane-1",
    ]);
    expect(conflictShow.kind).toBe("execute");
    if (conflictShow.kind !== "execute") return;
    expect(conflictShow.steps[0]?.params).toEqual({
      name: "get_lane_conflict_state",
      arguments: { laneId: "lane-1" },
    });

    const conflictResolve = buildCliPlan([
      "git",
      "conflict",
      "resolve",
      "--lane",
      "lane-1",
      "--kind",
      "rebase",
    ]);
    expect(conflictResolve.kind).toBe("execute");
    if (conflictResolve.kind !== "execute") return;
    expect(conflictResolve.steps[0]?.params).toEqual({
      name: "rebase_continue",
      arguments: { laneId: "lane-1" },
    });

    const push = buildCliPlan([
      "git",
      "push",
      "--lane",
      "lane-1",
      "--set-upstream",
      "--force-with-lease",
    ]);
    expect(push.kind).toBe("execute");
    if (push.kind !== "execute") return;
    expect(push.steps[0]?.params).toEqual({
      name: "git_push",
      arguments: { laneId: "lane-1", forceWithLease: true, setUpstream: true },
    });

    const tag = buildCliPlan([
      "git",
      "tag",
      "abc123",
      "--name",
      "v1.2.3",
      "--message",
      "Release 1.2.3",
      "--lane",
      "lane-1",
    ]);
    expect(tag.kind).toBe("execute");
    if (tag.kind !== "execute") return;
    expect(tag.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "git",
        action: "createTag",
        args: { laneId: "lane-1", commitSha: "abc123", tagName: "v1.2.3", message: "Release 1.2.3" },
      },
    });

    const reset = buildCliPlan([
      "git",
      "reset",
      "def456",
      "--hard",
      "--lane",
      "lane-1",
    ]);
    expect(reset.kind).toBe("execute");
    if (reset.kind !== "execute") return;
    expect(reset.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "git",
        action: "resetToCommit",
        args: { laneId: "lane-1", commitSha: "def456", mode: "hard" },
      },
    });

    const reachable = buildCliPlan([
      "git",
      "is-reachable",
      "fed789",
      "--lane",
      "lane-1",
    ]);
    expect(reachable.kind).toBe("execute");
    if (reachable.kind !== "execute") return;
    expect(reachable.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "git",
        action: "isCommitInLaneHistory",
        args: { laneId: "lane-1", commitSha: "fed789" },
      },
    });
  });

  it("resolves stash OIDs before CLI pop and drop actions", () => {
    const pop = buildCliPlan([
      "git",
      "stash",
      "pop",
      "stash@{0}",
      "--lane",
      "lane-1",
    ]);
    expect(pop.kind).toBe("execute");
    if (pop.kind !== "execute") return;
    expect(pop.steps[0]?.params).toEqual({
      name: "list_stashes",
      arguments: { laneId: "lane-1" },
    });
    const popParams = typeof pop.steps[1]?.params === "function"
      ? pop.steps[1].params({ stashes: { stashes: [{ ref: "stash@{0}", oid: "oid-0" }] } })
      : pop.steps[1]?.params;
    expect(popParams).toEqual({
      name: "stash_pop",
      arguments: {
        laneId: "lane-1",
        stashRef: "stash@{0}",
        stashOid: "oid-0",
      },
    });

    const drop = buildCliPlan([
      "git",
      "stash",
      "drop",
      "stash@{1}",
      "--lane",
      "lane-1",
    ]);
    expect(drop.kind).toBe("execute");
    if (drop.kind !== "execute") return;
    const dropParams = typeof drop.steps[1]?.params === "function"
      ? drop.steps[1].params({ stashes: { stashes: [{ ref: "stash@{1}", oid: "oid-1" }] } })
      : drop.steps[1]?.params;
    expect(dropParams).toEqual({
      name: "stash_drop",
      arguments: {
        laneId: "lane-1",
        stashRef: "stash@{1}",
        stashOid: "oid-1",
      },
    });
  });

  it("uses the latest lane stash when CLI pop omits a stash ref", () => {
    const plan = buildCliPlan([
      "git",
      "stash",
      "pop",
      "--lane",
      "lane-1",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    const params = typeof plan.steps[1]?.params === "function"
      ? plan.steps[1].params({ stashes: { stashes: [{ ref: "stash@{3}", oid: "oid-3" }] } })
      : plan.steps[1]?.params;
    expect(params).toEqual({
      name: "stash_pop",
      arguments: {
        laneId: "lane-1",
        stashRef: "stash@{3}",
        stashOid: "oid-3",
      },
    });
  });

  it("resolves a stash ref from an explicit OID when CLI stash omits the ref", () => {
    const plan = buildCliPlan([
      "git",
      "stash",
      "drop",
      "--stash-oid",
      "oid-3",
      "--lane",
      "lane-1",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    const params = typeof plan.steps[1]?.params === "function"
      ? plan.steps[1].params({
        stashes: {
          stashes: [
            { ref: "stash@{0}", oid: "oid-0" },
            { ref: "stash@{3}", oid: "oid-3" },
          ],
        },
      })
      : plan.steps[1]?.params;
    expect(params).toEqual({
      name: "stash_drop",
      arguments: {
        laneId: "lane-1",
        stashRef: "stash@{3}",
        stashOid: "oid-3",
      },
    });
  });

  it("keeps explicit stash OIDs on direct CLI stash calls", () => {
    const plan = buildCliPlan([
      "git",
      "stash",
      "drop",
      "stash@{0}",
      "--oid",
      "oid-0",
      "--lane",
      "lane-1",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]?.params).toEqual({
      name: "stash_drop",
      arguments: {
        laneId: "lane-1",
        stashRef: "stash@{0}",
        stashOid: "oid-0",
      },
    });
  });

  it("throws a clear CLI error when a stash ref cannot be resolved to an OID", () => {
    const plan = buildCliPlan([
      "git",
      "stash",
      "pop",
      "stash@{2}",
      "--lane",
      "lane-1",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(() => {
      if (typeof plan.steps[1]?.params !== "function") throw new Error("Expected resolver params.");
      plan.steps[1].params({ stashes: { stashes: [{ ref: "stash@{0}", oid: "oid-0" }] } });
    }).toThrow(/Stash stash@\{2\} is not saved for this lane/);
  });

  it("throws a clear CLI error when a stash OID cannot be resolved to a ref", () => {
    const plan = buildCliPlan([
      "git",
      "stash",
      "drop",
      "--stash-oid",
      "oid-9",
      "--lane",
      "lane-1",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(() => {
      if (typeof plan.steps[1]?.params !== "function") throw new Error("Expected resolver params.");
      plan.steps[1].params({ stashes: { stashes: [{ ref: "stash@{0}", oid: "oid-0" }] } });
    }).toThrow(/Stash OID oid-9 is not saved for this lane/);
  });

  it("throws a clear CLI error when no default lane stash exists", () => {
    const plan = buildCliPlan([
      "git",
      "stash",
      "drop",
      "--lane",
      "lane-1",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(() => {
      if (typeof plan.steps[1]?.params !== "function") throw new Error("Expected resolver params.");
      plan.steps[1].params({ stashes: { stashes: [] } });
    }).toThrow(/No saved stashes were found for this lane/);
  });

  it("preserves the public git push --set-upstream flag", () => {
    const plan = buildCliPlan([
      "git",
      "push",
      "--lane",
      "lane-1",
      "--set-upstream",
      "--force-with-lease",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") throw new Error(`expected execute plan, got ${plan.kind}`);
    expect(plan.steps[0]?.params).toEqual({
      name: "git_push",
      arguments: {
        laneId: "lane-1",
        forceWithLease: true,
        setUpstream: true,
      },
    });
  });

  it("maps action and operation wait aliases to the ADE status poller", () => {
    const actionWait = buildCliPlan([
      "actions",
      "wait",
      "--operation",
      "op-1",
      "--previous-hash",
      "abc",
    ]);
    expect(actionWait.kind).toBe("execute");
    if (actionWait.kind !== "execute") return;
    expect(actionWait.steps[0]?.params).toEqual({
      name: "get_ade_action_status",
      arguments: {
        operationId: "op-1",
        previousHash: "abc",
        waitForMs: 30_000,
      },
    });

    const operationStatus = buildCliPlan([
      "operations",
      "status",
      "--test-run",
      "test-1",
      "--wait-ms",
      "5000",
    ]);
    expect(operationStatus.kind).toBe("execute");
    if (operationStatus.kind !== "execute") return;
    expect(operationStatus.steps[0]?.params).toEqual({
      name: "get_ade_action_status",
      arguments: { testRunId: "test-1", waitForMs: 5000 },
    });
  });

  it("uses the parent ADE project when invoked inside an ADE-managed lane worktree", () => {
    const rawRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-roots-"));
    // findProjectRoots canonicalizes symlinks (e.g. /var -> /private/var on macOS).
    const root = fs.realpathSync.native(rawRoot);
    const worktree = path.join(root, ".ade", "worktrees", "feature-lane");
    const nested = path.join(worktree, "apps", "ade-cli");
    fs.mkdirSync(path.join(root, ".ade"), { recursive: true });
    fs.mkdirSync(path.join(worktree, ".ade"), { recursive: true });
    fs.mkdirSync(nested, { recursive: true });

    expect(findProjectRoots(nested)).toEqual({
      projectRoot: root,
      workspaceRoot: worktree,
    });
  });

  it("uses the parent ADE project for a registered sibling Git worktree", () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-linked-roots-")));
    const parent = path.join(root, "repository");
    const worktree = path.join(root, "repo-worktrees", "feature-lane");
    const nested = path.join(worktree, "apps", "ade-cli");
    const admin = path.join(parent, ".git", "worktrees", "feature-lane");
    const parentAde = path.join(parent, ".ade");
    const DatabaseSync = createRequire(import.meta.url)("node:sqlite").DatabaseSync as new (file: string) => {
      exec(sql: string): void;
      prepare(sql: string): { run(...values: unknown[]): void };
      close(): void;
    };

    try {
      fs.mkdirSync(path.join(parent, ".git"), { recursive: true });
      fs.mkdirSync(parentAde, { recursive: true });
      fs.mkdirSync(admin, { recursive: true });
      fs.mkdirSync(nested, { recursive: true });
      fs.mkdirSync(path.join(worktree, ".ade"), { recursive: true });
      fs.writeFileSync(path.join(worktree, ".git"), `gitdir: ${path.relative(worktree, admin)}\n`);
      fs.writeFileSync(path.join(admin, "gitdir"), `${path.relative(admin, path.join(worktree, ".git"))}\n`);
      fs.writeFileSync(path.join(worktree, ".ade", "ade.yaml"), "project: true\n");

      const db = new DatabaseSync(path.join(parentAde, "ade.db"));
      db.exec("create table lanes (worktree_path text, attached_root_path text, archived_at text)");
      db.prepare("insert into lanes (worktree_path, attached_root_path, archived_at) values (?, null, null)")
        .run(worktree);
      db.close();

      expect(findProjectRoots(nested)).toEqual({
        projectRoot: parent,
        workspaceRoot: worktree,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  it("defaults workspaceRoot to projectRoot when ADE_PROJECT_ROOT overrides discovery", () => {
    const prevProject = process.env.ADE_PROJECT_ROOT;
    const prevWorkspace = process.env.ADE_WORKSPACE_ROOT;
    try {
      delete process.env.ADE_WORKSPACE_ROOT;
      process.env.ADE_PROJECT_ROOT = "/explicit/project-root";
      const roots = resolveRoots({
        ...baseResolveOpts(),
        projectRoot: null,
        workspaceRoot: null,
      });
      expect(roots.projectRoot).toBe(path.resolve("/explicit/project-root"));
      expect(roots.workspaceRoot).toBe(path.resolve("/explicit/project-root"));
    } finally {
      if (prevProject === undefined) delete process.env.ADE_PROJECT_ROOT;
      else process.env.ADE_PROJECT_ROOT = prevProject;
      if (prevWorkspace === undefined) delete process.env.ADE_WORKSPACE_ROOT;
      else process.env.ADE_WORKSPACE_ROOT = prevWorkspace;
    }
  });

  it("defaults workspaceRoot to CLI projectRoot when only --project-root is set", () => {
    const prevProject = process.env.ADE_PROJECT_ROOT;
    const prevWorkspace = process.env.ADE_WORKSPACE_ROOT;
    try {
      delete process.env.ADE_PROJECT_ROOT;
      delete process.env.ADE_WORKSPACE_ROOT;
      const roots = resolveRoots({
        ...baseResolveOpts(),
        projectRoot: "/cli/project-root",
        workspaceRoot: null,
      });
      expect(roots.projectRoot).toBe("/cli/project-root");
      expect(roots.workspaceRoot).toBe("/cli/project-root");
    } finally {
      if (prevProject === undefined) delete process.env.ADE_PROJECT_ROOT;
      else process.env.ADE_PROJECT_ROOT = prevProject;
      if (prevWorkspace === undefined) delete process.env.ADE_WORKSPACE_ROOT;
      else process.env.ADE_WORKSPACE_ROOT = prevWorkspace;
    }
  });

  it("still honors ADE_WORKSPACE_ROOT when both project and workspace overrides exist", () => {
    const prevProject = process.env.ADE_PROJECT_ROOT;
    const prevWorkspace = process.env.ADE_WORKSPACE_ROOT;
    try {
      process.env.ADE_PROJECT_ROOT = "/explicit/project-root";
      process.env.ADE_WORKSPACE_ROOT = "/explicit/workspace-root";
      const roots = resolveRoots({
        ...baseResolveOpts(),
        projectRoot: null,
        workspaceRoot: null,
      });
      expect(roots.projectRoot).toBe(path.resolve("/explicit/project-root"));
      expect(roots.workspaceRoot).toBe(path.resolve("/explicit/workspace-root"));
    } finally {
      if (prevProject === undefined) delete process.env.ADE_PROJECT_ROOT;
      else process.env.ADE_PROJECT_ROOT = prevProject;
      if (prevWorkspace === undefined) delete process.env.ADE_WORKSPACE_ROOT;
      else process.env.ADE_WORKSPACE_ROOT = prevWorkspace;
    }
  });

  it("maps PR link arguments to the service contract", () => {
    const plan = buildCliPlan([
      "prs",
      "link",
      "--lane",
      "lane-1",
      "--url",
      "https://github.com/acme/ade/pull/123",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;

    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "pr",
        action: "linkToLane",
        args: {
          laneId: "lane-1",
          prUrlOrNumber: "https://github.com/acme/ade/pull/123",
        },
      },
    });
  });

  it("maps `git checkout <branch>` to git_checkout_branch with mode=existing by default", () => {
    const plan = buildCliPlan([
      "git",
      "checkout",
      "feature/foo",
      "--lane",
      "lane-1",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;

    expect(plan.steps[0]?.params).toEqual({
      name: "git_checkout_branch",
      arguments: {
        laneId: "lane-1",
        branchName: "feature/foo",
        mode: "existing",
        acknowledgeActiveWork: false,
      },
    });
  });

  it("maps `git checkout --create` to mode=create with optional --from/--base", () => {
    const plan = buildCliPlan([
      "git",
      "checkout",
      "feature/new",
      "--lane",
      "lane-1",
      "--create",
      "--from",
      "main",
      "--base",
      "main",
      "--ack-active-work",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;

    expect(plan.steps[0]?.params).toEqual({
      name: "git_checkout_branch",
      arguments: {
        laneId: "lane-1",
        branchName: "feature/new",
        mode: "create",
        startPoint: "main",
        baseRef: "main",
        acknowledgeActiveWork: true,
      },
    });
  });

  it("accepts the `-b` short flag as an alias for --create", () => {
    const plan = buildCliPlan([
      "git",
      "checkout",
      "topic-1",
      "--lane",
      "lane-1",
      "-b",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    const args = (
      plan.steps[0]?.params as { arguments: Record<string, unknown> }
    ).arguments;
    expect(args.mode).toBe("create");
    expect(args.branchName).toBe("topic-1");
  });

  it("omits startPoint and baseRef from the call when not supplied", () => {
    const plan = buildCliPlan([
      "git",
      "checkout",
      "feature/x",
      "--lane",
      "lane-1",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    const args = (
      plan.steps[0]?.params as { arguments: Record<string, unknown> }
    ).arguments;
    expect(args).not.toHaveProperty("startPoint");
    expect(args).not.toHaveProperty("baseRef");
  });

  it("rejects `git checkout` without a branch name", () => {
    expect(() => buildCliPlan(["git", "checkout", "--lane", "lane-1"])).toThrow(
      /branchName/,
    );
  });

  it("maps PR create Linear close flag to the typed RPC tool", () => {
    const plan = buildCliPlan([
      "prs",
      "create",
      "--lane",
      "lane-1",
      "--title",
      "Linked PR",
      "--body",
      "Body",
      "--close-linear-issue-on-merge",
    ]);

    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toEqual({
      name: "create_pr_from_lane",
      arguments: {
        laneId: "lane-1",
        title: "Linked PR",
        body: "Body",
        draft: false,
        closeLinearIssueOnMerge: true,
      },
    });
  });

  it("uploads the proof a PR text cites after the PR is made, and only then", () => {
    const steps = (argv: string[]) => {
      const plan = buildCliPlan(argv);
      expect(plan.kind, "an executable plan").toBe("execute");
      return plan.kind === "execute" ? plan.steps.map((step) => [step.key, Boolean(step.optional)]) : [];
    };
    const cited = "## Evidence\n![The list](ade-proof://pic-1)";
    // The upload is optional on both commands: a PR that was made or a text
    // that was replaced stays a success when GitHub refuses the pictures.
    expect(steps(["prs", "create", "--lane", "lane-1", "--body", cited])).toEqual([
      ["result", false],
      ["proofList", true],
      ["proofLink", true],
    ]);
    expect(steps(["prs", "body", "12", "--body", cited])).toEqual([
      ["result", false],
      ["proofList", true],
      ["proofLink", true],
    ]);
    expect(steps(["prs", "create", "--lane", "lane-1", "--body", "No pictures here."])).toEqual([["result", false]]);
    // The explicit command fails loudly when it cannot read the proof.
    expect(steps(["proof", "publish", "--pr", "12", "--in-body"])).toEqual([["proofList", false], ["proofLink", true]]);
    expect(() => buildCliPlan(["proof", "publish", "--pr", "12", "--in-body", "pic-1"])).toThrow(/takes no ids/);
    // A missing flag must not replace the PR text with nothing; an explicit empty text may.
    expect(() => buildCliPlan(["prs", "body", "12"])).toThrow(/needs --body/);
    expect(steps(["prs", "body", "12", "--body", ""])).toEqual([["result", false]]);
  });

  it("summarizes PR create output with GitHub and ADE links", () => {
    const connection = {
      mode: "headless" as const,
      projectRoot: "/tmp/project",
      workspaceRoot: "/tmp/project",
      socketPath: "/tmp/project/.ade/ade.sock",
      request: async () => null,
      close: () => {},
    };
    const summarized = summarizeExecution({
      plan: { kind: "execute", label: "PR create", steps: [] },
      connection,
      values: {
        result: {
          pr: {
            id: "pr-42",
            laneId: "lane-1",
            repoOwner: "acme",
            repoName: "ade",
            githubPrNumber: 42,
            githubUrl: "https://github.com/acme/ade/pull/42",
            title: "Add PR deeplinks",
            state: "open",
          },
        },
      },
    } as any);

    expect(summarized).toMatchObject({
      githubUrl: "https://github.com/acme/ade/pull/42",
      adeUrl: "https://ade-app.dev/open?type=pr&repo=acme%2Fade&number=42",
    });

    const text = formatOutput(
      summarized,
      { ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true },
      "pr-create",
    );
    expect(text).toContain("DAEX pull request created");
    expect(text).toContain("GitHub URL");
    expect(text).toContain("https://github.com/acme/ade/pull/42");
    expect(text).toContain("DAEX URL");
    expect(text).toContain("https://ade-app.dev/open?type=pr&repo=acme%2Fade&number=42");
  });

  it("maps lane create Linear issue JSON to the typed RPC tool", () => {
    const plan = buildCliPlan([
      "lanes",
      "create",
      "--name",
      "Linked lane",
      "--branch-name",
      "ade-123-linked-lane",
      "--linear-issue-json",
      '{"id":"issue-1","identifier":"ADE-123","title":"Linked lane"}',
    ]);

    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps).toHaveLength(1);
    const params = plan.steps[0]?.params;
    expect(typeof params === "function" ? params({}) : params).toEqual({
      name: "create_lane",
      arguments: {
        name: "Linked lane",
        branchName: "ade-123-linked-lane",
        linearIssue: {
          id: "issue-1",
          identifier: "ADE-123",
          title: "Linked lane",
        },
      },
    });
  });

  it("maps existing lane Linear issue linking to the lane action", () => {
    const plan = buildCliPlan([
      "lanes",
      "link-linear-issue",
      "lane-1",
      "--linear-issue-json",
      '{"id":"issue-1","identifier":"ADE-123","title":"Linked lane"}',
      "--source",
      "manual",
      "--no-include-in-pr",
    ]);

    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "lane",
        action: "linkLinearIssues",
        args: {
          laneId: "lane-1",
          issues: [{
            id: "issue-1",
            identifier: "ADE-123",
            title: "Linked lane",
          }],
          source: "manual",
          includeInPr: false,
        },
      },
    });
  });

  it("accepts attach-linear-issue as a lane-scoped link alias with --issue-id shorthand", () => {
    const plan = buildCliPlan([
      "lanes",
      "attach-linear-issue",
      "lane-7",
      "--issue-id",
      "ENG-431",
      "--close-on-merge",
    ]);

    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "lane",
        action: "linkLinearIssues",
        args: {
          laneId: "lane-7",
          issues: [{ id: "ENG-431", identifier: "ENG-431" }],
          closeOnMerge: true,
        },
      },
    });
  });

  it("maps lane detach-linear-issue to lane.unlinkLinearIssues (all non-primary by default)", () => {
    const detachAll = buildCliPlan(["lanes", "detach-linear-issue", "lane-7"]);
    expect(detachAll.kind).toBe("execute");
    if (detachAll.kind !== "execute") return;
    expect(detachAll.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "lane",
        action: "unlinkLinearIssues",
        args: { laneId: "lane-7" },
      },
    });

    const detachOne = buildCliPlan([
      "lanes",
      "detach-linear-issue",
      "lane-7",
      "--issue-id",
      "ENG-431",
    ]);
    expect(detachOne.kind).toBe("execute");
    if (detachOne.kind !== "execute") return;
    expect(detachOne.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "lane",
        action: "unlinkLinearIssues",
        args: { laneId: "lane-7", issueId: "ENG-431" },
      },
    });
  });

  it("maps chat attach/detach/list to session-scoped lane actions", () => {
    // attachLinearIssueToSession takes an issues array keyed by chatSessionId.
    const attach = buildCliPlan([
      "chat",
      "attach-linear-issue",
      "session-9",
      "--issue-id",
      "ENG-431",
    ]);
    expect(attach.kind).toBe("execute");
    if (attach.kind !== "execute") return;
    expect(attach.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "lane",
        action: "attachLinearIssueToSession",
        args: {
          chatSessionId: "session-9",
          issues: [{ id: "ENG-431", identifier: "ENG-431" }],
        },
      },
    });

    // detach with a specific issueId.
    const detach = buildCliPlan([
      "chat",
      "detach-linear-issue",
      "session-9",
      "--issue-id",
      "ENG-431",
    ]);
    expect(detach.kind).toBe("execute");
    if (detach.kind !== "execute") return;
    expect(detach.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "lane",
        action: "detachLinearIssueFromSession",
        args: { chatSessionId: "session-9", issueId: "ENG-431" },
      },
    });

    // detach with no issueId detaches every issue from the session.
    const detachAll = buildCliPlan(["chat", "detach-linear-issue", "session-9"]);
    expect(detachAll.kind).toBe("execute");
    if (detachAll.kind !== "execute") return;
    expect(detachAll.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "lane",
        action: "detachLinearIssueFromSession",
        args: { chatSessionId: "session-9" },
      },
    });

    // listLinearIssuesForSession takes an object arg.
    const list = buildCliPlan(["chat", "linear-issues", "session-9"]);
    expect(list.kind).toBe("execute");
    if (list.kind !== "execute") return;
    expect(list.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "lane",
        action: "listLinearIssuesForSession",
        args: { chatSessionId: "session-9" },
      },
    });
  });

  it("attaches multiple issues to a session in one call", () => {
    const plan = buildCliPlan([
      "chat",
      "attach-linear-issue",
      "session-9",
      "--linear-issue-json",
      '[{"id":"a","identifier":"ENG-1"},{"id":"b","identifier":"ENG-2"}]',
    ]);
    const executePlan = expectExecutePlan(plan);
    expect(executePlan.steps[0]?.params).toMatchObject({
      arguments: {
        args: {
          chatSessionId: "session-9",
          issues: [
            { id: "a", identifier: "ENG-1" },
            { id: "b", identifier: "ENG-2" },
          ],
        },
      },
    });
  });

  it("resolves the session id from ADE_CHAT_SESSION_ID for chat attach", () => {
    const prev = process.env.ADE_CHAT_SESSION_ID;
    process.env.ADE_CHAT_SESSION_ID = "env-session";
    try {
      const plan = buildCliPlan(["chat", "attach-linear-issue", "--issue-id", "ENG-1"]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") return;
      expect(plan.steps[0]?.params).toMatchObject({
        arguments: { args: { chatSessionId: "env-session" } },
      });
    } finally {
      if (prev === undefined) delete process.env.ADE_CHAT_SESSION_ID;
      else process.env.ADE_CHAT_SESSION_ID = prev;
    }
  });

  it("chains create_lane -> chat createSession -> attach Linear issue -> kickoff for lanes create --linear-issue-json --start-chat", () => {
    const plan = buildCliPlan([
      "lanes",
      "create",
      "--linear-issue-json",
      '{"id":"issue-1","identifier":"ENG-431","title":"Fix OAuth","url":"https://linear.app/x/ENG-431"}',
      "--start-chat",
      "--provider",
      "codex",
      "--model",
      "gpt-5",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps).toHaveLength(4);
    expect(plan.steps[0]?.key).toBe("lane");

    // Step 2 derives laneId from the create_lane result.
    const chatStep = plan.steps[1]!;
    expect(typeof chatStep.params).toBe("function");
    const chatParams = (chatStep.params as (v: Record<string, unknown>) => Record<string, unknown>)({
      lane: { domain: "lane", action: "create", result: { lane: { id: "lane-new" } } },
    });
    expect(chatParams).toMatchObject({
      name: "run_ade_action",
      arguments: {
        domain: "chat",
        action: "createSession",
        args: { laneId: "lane-new", surface: "work", provider: "codex", model: "gpt-5", modelId: "gpt-5" },
      },
    });

    // Step 3 attaches the issue to the chat so the runtime posts chat/lane cards.
    const attachStep = plan.steps[2]!;
    const attachParams = (attachStep.params as (v: Record<string, unknown>) => Record<string, unknown>)({
      chat: { domain: "chat", action: "createSession", result: { id: "session-new" } },
    });
    expect(attachParams).toMatchObject({
      arguments: {
        domain: "lane",
        action: "attachLinearIssueToSession",
        args: {
          chatSessionId: "session-new",
          issues: [{ id: "issue-1", identifier: "ENG-431", title: "Fix OAuth", url: "https://linear.app/x/ENG-431" }],
          role: "worked",
          source: "chat_attach",
        },
      },
    });

    // Step 4 derives sessionId from the createSession result and sends a kickoff.
    const sendStep = plan.steps[3]!;
    const sendParams = (sendStep.params as (v: Record<string, unknown>) => Record<string, unknown>)({
      chat: { domain: "chat", action: "createSession", result: { id: "session-new" } },
    });
    expect(sendParams).toMatchObject({
      arguments: {
        domain: "chat",
        action: "messageSession",
        args: { sessionId: "session-new", kind: "auto" },
      },
    });
    const sendArgs = (sendParams.arguments as { args: { text: string } }).args;
    expect(sendArgs.text).toContain("ENG-431");
    expect(sendArgs.text).toContain("https://linear.app/x/ENG-431");
  });

  it("forwards provider-native Droid autonomy through Linear and personal launches", () => {
    const linearPlan = expectExecutePlan(buildCliPlan([
      "lanes",
      "create",
      "--linear-issue-json",
      '{"id":"issue-1","identifier":"ENG-431","title":"Fix OAuth"}',
      "--start-chat",
      "--provider",
      "droid",
      "--model",
      "droid/model",
      "--droid-permission-mode",
      "auto-high",
    ]));
    const chatParams = (linearPlan.steps[1]?.params as (v: Record<string, unknown>) => Record<string, unknown>)({
      lane: { domain: "lane", action: "create", result: { lane: { id: "lane-new" } } },
    });
    expect(chatParams).toMatchObject({
      arguments: {
        args: {
          provider: "droid",
          droidPermissionMode: "auto-high",
        },
      },
    });

    const personalPlan = expectExecutePlan(buildCliPlan([
      "chat",
      "create",
      "--personal",
      "--provider",
      "droid",
      "--model",
      "droid/model",
      "--droid-permission-mode",
      "auto-medium",
    ]));
    expect(personalPlan.steps[0]).toMatchObject({
      params: {
        action: "create",
        args: {
          droidPermissionMode: "auto-medium",
        },
      },
    });
  });

  it("persists a spawn type, subagent by default, when lanes create --start-chat starts a child chat", () => {
    const baseArgs = [
      "lanes",
      "create",
      "--linear-issue-json",
      '{"id":"issue-1","identifier":"ENG-431","title":"Fix OAuth"}',
      "--start-chat",
      "--model",
      "claude-opus-5-5",
    ];
    withEnv({ ADE_CHAT_SESSION_ID: "parent-chat-1" }, () => {
      const plan = expectExecutePlan(buildCliPlan(baseArgs));
      const chatParams = (plan.steps[1]?.params as (v: Record<string, unknown>) => Record<string, unknown>)({
        lane: { domain: "lane", action: "create", result: { lane: { id: "lane-new" } } },
      });
      expect(chatParams).toMatchObject({
        arguments: {
          domain: "chat",
          action: "createSession",
          args: {
            laneId: "lane-new",
            orchestrationParentSessionId: "parent-chat-1",
            spawnKind: "subagent",
          },
        },
      });
    });
  });

  // `--start-chat` is the one launch surface outside `ade new`/`ade cli
  // create`/`ade chat create`, so it runs the same merged-launch-arg rules:
  // an unknown or mis-cased provider, a shell, a permission mode the provider
  // has no answer for, and a Droid tier on a non-Droid chat are all refused
  // here exactly as they are there.
  it("runs the shared launch-arg rules for lanes create --linear-issue-json --start-chat", () => {
    const baseArgs = [
      "lanes",
      "create",
      "--linear-issue-json",
      '{"id":"issue-1","identifier":"ENG-431","title":"Fix OAuth"}',
      "--start-chat",
      "--model",
      "claude-opus-5-5",
    ];
    expect(() => buildCliPlan([...baseArgs, "--provider", "bogus"])).toThrow(
      /provider must be one of/,
    );
    // ADE never picks the child chat's model.
    expect(() => buildCliPlan([...baseArgs.slice(0, -2), "--provider", "claude"])).toThrow(/Pass --model/);
    // A chat is never a shell session, the same way `ade chat create` refuses one.
    expect(() => buildCliPlan([...baseArgs, "--provider", "shell"])).toThrow(
      /provider must be one of/,
    );
    expect(() =>
      buildCliPlan([...baseArgs, "--provider", "claude", "--droid-permission-mode", "agi"]),
    ).toThrow(/Droid autonomy is only supported for Droid sessions/);
    expect(() =>
      buildCliPlan([...baseArgs, "--provider", "claude", "--permission-mode", "bogus"]),
    ).toThrow(/permissionMode must be one of/);

    // The brain compares provider literals, so a mis-cased spelling has to
    // reach the wire canonicalised rather than verbatim.
    const plan = expectExecutePlan(buildCliPlan([...baseArgs, "--provider", "Claude"]));
    const chatParams = (plan.steps[1]?.params as (v: Record<string, unknown>) => Record<string, unknown>)({
      lane: { domain: "lane", action: "create", result: { lane: { id: "lane-new" } } },
    });
    expect(chatParams).toMatchObject({
      arguments: { args: { provider: "claude" } },
    });
  });

  // Without `--start-chat` this command launches nothing, so a lineage flag
  // has no session to record. Silently ignoring it loses the parentage the
  // caller asked for.
  it("rejects lanes create --linear-issue-json spawn-lineage flags without --start-chat", () => {
    const baseArgs = [
      "lanes",
      "create",
      "--linear-issue-json",
      '{"id":"issue-1","identifier":"ENG-431","title":"Fix OAuth"}',
    ];
    // The error names the flag the caller actually wrote, not a fixed two of
    // the five spellings it covers.
    expect(() => buildCliPlan([...baseArgs, "--type", "subagent"])).toThrow(
      /^--type requires --start-chat: without a chat to launch/,
    );
    expect(() => buildCliPlan([...baseArgs, "--chat-parent", "parent-chat-1"])).toThrow(
      /^--chat-parent requires --start-chat: without a chat to launch/,
    );
    expect(() => buildCliPlan([...baseArgs, "--spawn-type", "peer"])).toThrow(
      /^--spawn-type requires --start-chat/,
    );
    // `--flag=value` is refused by the same scan, and the message names the
    // flag without the value glued to it.
    expect(() => buildCliPlan([...baseArgs, "--parent-session-id=chat-1"])).toThrow(
      /^--parent-session-id requires --start-chat/,
    );
  });

  it("builds a per-issue create_lane step for lanes create --linear-issues-json", () => {
    const plan = buildCliPlan([
      "lanes",
      "create",
      "--linear-issues-json",
      '[{"id":"i1","identifier":"ENG-1","title":"A"},{"id":"i2","identifier":"ENG-2","title":"B"}]',
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps).toHaveLength(2);
    // Each step is keyed by the issue identifier and tolerant of sibling failure.
    expect(plan.steps[0]?.key).toBe("ENG-1");
    expect(plan.steps[0]?.optional).toBe(true);
    expect(plan.steps[1]?.key).toBe("ENG-2");
    const params = plan.steps[0]?.params;
    expect(typeof params === "function" ? params({}) : params).toMatchObject({
      name: "create_lane",
      arguments: { name: "A", linearIssue: { identifier: "ENG-1" } },
    });
  });

  it("rejects --start-chat for the batch create path", () => {
    expect(() =>
      buildCliPlan([
        "lanes",
        "create",
        "--linear-issues-json",
        '[{"id":"i1","identifier":"ENG-1","title":"A"}]',
        "--start-chat",
      ]),
    ).toThrow(/Multiple issues create lanes only/);
  });

  it("maps chat create --from-linear-issue to create + attach + kickoff", () => {
    const plan = buildCliPlan([
      "chat",
      "create",
      "--lane",
      "lane-1",
      "--from-linear-issue",
      "ENG-431",
      "--model",
      "claude-opus-5-5",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    // session, the lane's chats for the shared-lane warning, the lane rows for
    // the main-checkout warnings, attach, kickoff.
    expect(plan.steps).toHaveLength(5);
    expect(plan.steps[0]?.key).toBe("session");
    expect(plan.steps[1]?.key).toBe("laneChats");

    const attachStep = plan.steps[3]!;
    const attachParams = (attachStep.params as (v: Record<string, unknown>) => Record<string, unknown>)({
      session: { domain: "chat", action: "createSession", result: { id: "session-x" } },
    });
    expect(attachParams).toMatchObject({
      arguments: {
        domain: "lane",
        action: "attachLinearIssueToSession",
        args: { chatSessionId: "session-x", issues: [{ identifier: "ENG-431" }] },
      },
    });

    const noKickoffPlan = expectExecutePlan(buildCliPlan([
      "chat",
      "create",
      "--lane",
      "lane-1",
      "--from-linear-issue",
      "ENG-431",
      "--model",
      "claude-opus-5-5",
      "--no-kickoff",
    ]));
    expect(noKickoffPlan.steps).toHaveLength(4);
    expect(noKickoffPlan.steps[3]?.key).toBe("attach");

    const summary = summarizeExecution({
      plan: noKickoffPlan,
      connection: {
        mode: "headless",
        projectRoot: "/tmp/project",
        workspaceRoot: "/tmp/project",
        socketPath: "/tmp/project/.ade/ade.sock",
        request: async () => null,
        close: () => {},
      },
      values: {
        session: {
          domain: "chat",
          action: "createSession",
          result: { sessionId: "session-x" },
        },
        attach: {
          domain: "lane",
          action: "attachLinearIssueToSession",
          result: { linked: true },
        },
      },
    } as any);
    expect(summary).toEqual({
      ok: true,
      session: { sessionId: "session-x" },
      attach: { linked: true },
    });
  });

  it("routes the linear write-bridge commands to linear_issue_tracker positional actions", () => {
    const comment = buildCliPlan(["linear", "comment", "ENG-431", "All green"]);
    expect(comment.kind).toBe("execute");
    if (comment.kind !== "execute") return;
    expect(comment.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "linear_issue_tracker",
        action: "createComment",
        argsList: ["ENG-431", "All green"],
      },
    });

    // A state id goes straight to updateIssueState; a state name is looked up first.
    const stateId = "5f0c2a1e-3b4d-4c6e-8f9a-0b1c2d3e4f50";
    const setState = buildCliPlan(["linear", "set-state", "ENG-431", stateId]);
    expect(setState.kind).toBe("execute");
    if (setState.kind !== "execute") return;
    expect(setState.steps[0]?.params).toMatchObject({
      arguments: { action: "updateIssueState", argsList: ["ENG-431", stateId] },
    });

    const assignNone = buildCliPlan(["linear", "assign", "ENG-431", "none"]);
    expect(assignNone.kind).toBe("execute");
    if (assignNone.kind !== "execute") return;
    expect(assignNone.steps[0]?.params).toMatchObject({
      arguments: { action: "updateIssueAssignee", argsList: ["ENG-431", null] },
    });

    const label = buildCliPlan(["linear", "label", "ENG-431", "needs-review"]);
    expect(label.kind).toBe("execute");
    if (label.kind !== "execute") return;
    expect(label.steps[0]?.params).toMatchObject({
      arguments: { action: "addLabel", argsList: ["ENG-431", "needs-review"] },
    });
  });

  it.each([
    [["linear", "--issue-id", "ENG-1", "--", "issue"]],
    // `--flag=value` carries its own value: the word after it is a positional.
    [["linear", "--issue-id=ENG-1", "ENG-2", "issue"]],
    // `status` and `read` both read a chat: which one was meant is a guess.
    [["chat", "--session", "chat-1", "status", "read"]],
  ])("takes no verb from past `--`, after a positional, or among two verbs: %j", (argv) => {
    expect(() => buildCliPlan(argv)).toThrow(CliUsageError);
  });

  // A read whose verb a value flag hid plans what its verb-first twin plans,
  // the flag's value included. One row per shape: a top level, a nested
  // level, an alias, a verb from a table (`passwords` takes no value flag),
  // and a family that reads its verb with firstStandalonePositional (which
  // skips the values of the flags its reads take, so only an unknown flag
  // hides its verb).
  it.each([
    [["linear"], ["--issue-id", "ADE-298"], ["issue"], "ADE-298"],
    [["prs", "stacks"], ["--owner", "acme"], ["list", "--repo", "web"], "acme"],
    [["chats"], ["--session", "chat-1"], ["status"], "chat-1"],
    [["passwords"], ["--zz", "x"], ["status"], null],
    [["git"], ["--zz", "y"], ["branches", "--lane", "lane-1"], "lane-1"],
  ])("plans the read %j with %j before %j as with the verb first", (parents, flag, verbAndRest, value) => {
    const plan = (argv: string[]): unknown => JSON.parse(JSON.stringify(expectExecutePlan(buildCliPlan(argv))));
    const [verb, ...rest] = verbAndRest;
    const verbFirst = plan([...parents, verb!, ...flag, ...rest]);
    expect(plan([...parents, ...flag, verb!, ...rest])).toEqual(verbFirst);
    if (value) expect(JSON.stringify((verbFirst as { steps: unknown }).steps)).toContain(JSON.stringify(value));
  });

  // A command that changes something is never built from a guess about which
  // word is the verb: it fails as typed. When one verb hides behind a flag,
  // the error says where it goes, naming no flag's value.
  it.each([
    [["chat", "--session", "S1", "--text", "please", "delete", "send"], null],
    [["chat", "--session", "S1", "--text", "please", "stop", "send"], null],
    [["chat", "--session", "S1", "--text", "stop", "send"], null],
    [["chat", "--machine", "X", "--session", "S1", "handoff"], "handoff"],
    [["chat", "--session", "S1", "handoff", "--machine", "X"], "handoff"],
    [["lanes", "--lane", "L", "--name", "my", "delete", "rename"], null],
    [["lanes", "--base", "main", "delete", "feature-x"], "delete"],
    [["prs", "--pr", "12", "--body", "lgtm", "close", "comment"], null],
    [["prs", "--pr", "12", "--body", "land", "comment"], null],
    [["prs", "--pr", "12", "comnent", "close"], null],
    [["linear", "--issue-id", "ENG-1", "--text", "detach", "comment"], null],
    [["secrets", "--value", "sk-live-7Q2wX", "delete", "TOKEN"], "delete"],
    [["secrets", "--name", "TOKEN", "--value", "delete", "set"], null],
    [["drafts", "--zz", "x", "delete", "d1"], "delete"],
    [["git", "--zz", "y", "discard"], "discard"],
  ])("never repairs a command that changes something: %j", (argv, hintVerb) => {
    let error: unknown = null;
    try {
      const targeted = extractMachineTargeting(parseCliArgs(argv));
      buildCliPlan(targeted.command, { socketPath: null, projectRoot: null, machine: targeted.options.machine ?? null });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(CliUsageError);
    const message = (error as Error).message;
    const hint = /Put `.*$/s.exec(message)?.[0] ?? null;
    if (!hintVerb) {
      expect(hint).toBeNull();
      return;
    }
    expect(hint).toContain(`\`${hintVerb}\``);
    const hintWords = new Set(hint!.split(/[\s`:,.…]+/));
    const values = argv.filter((_, index) => argv[index - 1]?.startsWith("--"));
    for (const value of values) expect(hintWords.has(value)).toBe(false);
    if (argv[0] === "secrets") expect(message).not.toContain("sk-live-7Q2wX");
  });

  it("defaults the linear comment issue id from ADE_LINEAR_ISSUE_IDS", () => {
    const prev = process.env.ADE_LINEAR_ISSUE_IDS;
    process.env.ADE_LINEAR_ISSUE_IDS = "ENG-900, ENG-901";
    try {
      const plan = buildCliPlan(["linear", "comment", "done"]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") return;
      expect(plan.steps[0]?.params).toMatchObject({
        arguments: { action: "createComment", argsList: ["ENG-900", "done"] },
      });
    } finally {
      if (prev === undefined) delete process.env.ADE_LINEAR_ISSUE_IDS;
      else process.env.ADE_LINEAR_ISSUE_IDS = prev;
    }
  });

  it("routes linear graphql through the runtime-owned Linear connection", () => {
    const plan = buildCliPlan([
      "linear",
      "graphql",
      "--query",
      "query Viewer { viewer { id name } }",
      "--operation-name",
      "Viewer",
      "--variables-json",
      "{\"includeArchived\":false}",
      "--max-retries",
      "99",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "linear_issue_tracker",
        action: "graphql",
        args: {
          query: "query Viewer { viewer { id name } }",
          operationName: "Viewer",
          variables: { includeArchived: false },
          maxRetries: 10,
        },
      },
    });
  });

  it("revalidates linear graphql payloads after generic argument overrides", () => {
    expect(() =>
      buildCliPlan([
        "linear",
        "graphql",
        "--query",
        "query Viewer { viewer { id name } }",
        "--arg-json",
        "variables=[]",
      ]),
    ).toThrow(/'variables' must be a JSON object/);

    expect(() =>
      buildCliPlan([
        "linear",
        "graphql",
        "--query",
        "query Viewer { viewer { id name } }",
        "--input-json",
        "{\"query\":123}",
      ]),
    ).toThrow(/GraphQL query is required/);

    expect(() =>
      buildCliPlan([
        "linear",
        "graphql",
        "--query",
        "query Viewer { viewer { id name } }",
        "--input-json",
        "{\"maxRetries\":\"many\"}",
      ]),
    ).toThrow(/'maxRetries' must be a number/);
  });

  it("attaches an issue to the current session via linear attach --this-session", () => {
    const prev = process.env.ADE_CHAT_SESSION_ID;
    process.env.ADE_CHAT_SESSION_ID = "current-session";
    try {
      const plan = buildCliPlan(["linear", "attach", "--this-session", "--issue-id", "ENG-431"]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") return;
      expect(plan.steps[0]?.params).toEqual({
        name: "run_ade_action",
        arguments: {
          domain: "lane",
          action: "attachLinearIssueToSession",
          args: {
            chatSessionId: "current-session",
            issues: [{ id: "ENG-431", identifier: "ENG-431" }],
          },
        },
      });
    } finally {
      if (prev === undefined) delete process.env.ADE_CHAT_SESSION_ID;
      else process.env.ADE_CHAT_SESSION_ID = prev;
    }
  });

  it("errors when linear attach --this-session has no session env", () => {
    const prev = process.env.ADE_CHAT_SESSION_ID;
    delete process.env.ADE_CHAT_SESSION_ID;
    try {
      expect(() =>
        buildCliPlan(["linear", "attach", "--this-session", "--issue-id", "ENG-1"]),
      ).toThrow(/DAEX_CHAT_SESSION_ID/);
    } finally {
      if (prev !== undefined) process.env.ADE_CHAT_SESSION_ID = prev;
    }
  });

  it("rejects a Linear issue object missing both id and identifier", () => {
    expect(() =>
      buildCliPlan([
        "lanes",
        "attach-linear-issue",
        "lane-1",
        "--linear-issue-json",
        '{"title":"no ids here"}',
      ]),
    ).toThrow(/missing both "id" and "identifier"/);
  });

  it("maps Linear quick view through the runtime-owned issue tracker action", () => {
    const plan = buildCliPlan(["linear", "quick-view", "--text"]);

    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.label).toBe("Linear quick view");
    expect(plan.formatter).toBe("linear-quick-view");
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "linear_issue_tracker",
        action: "getQuickView",
        args: {},
      },
    });
  });

  it("maps Linear picker data through the runtime-owned issue tracker action", () => {
    const plan = buildCliPlan(["linear", "picker-data", "--text"]);

    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.label).toBe("Linear picker data");
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "linear_issue_tracker",
        action: "getIssuePickerData",
        args: {},
      },
    });
  });

  it("maps Linear search-issues filters through the runtime-owned issue tracker action", () => {
    const plan = buildCliPlan([
      "linear",
      "search-issues",
      "--project-id",
      "proj-1",
      "--state-type",
      "started,unstarted",
      "--query",
      "auth",
      "--first",
      "25",
      "--include-archived",
    ]);

    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.label).toBe("Linear search issues");
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "linear_issue_tracker",
        action: "searchIssues",
        args: {
          projectId: "proj-1",
          stateTypes: ["started", "unstarted"],
          query: "auth",
          first: 25,
          includeArchived: true,
        },
      },
    });
  });

  it("maps Linear issue comments to the scalar issue tracker action", () => {
    const plan = buildCliPlan(["linear", "issue-comments", "ADE-69"]);

    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "linear_issue_tracker",
        action: "fetchIssueComments",
        arg: "ADE-69",
      },
    });
  });

  it("rejects live-start and --backend; stream-start has no backend flag", () => {
    expect(() => buildCliPlan(["apple", "live-start"])).toThrow(
      /live-start is gone; use stream-start/,
    );
    expect(() => buildCliPlan(["ios-sim", "live-start"])).toThrow(
      /live-start is gone; use stream-start/,
    );
    expect(() =>
      buildCliPlan(["apple", "stream-start", "--backend", "idb-h264"]),
    ).toThrow(/--backend is gone/);
    const plan = buildCliPlan(["apple", "stream-start", "--fps", "30"]);
    expect(plan.kind).toBe("execute");
    // stream-start is an explicit start, so it may boot an off device. A
    // viewer (the pane, a phone) never sends this and gets APPLE_DEVICE_OFF.
    expect(JSON.stringify(plan)).toContain('"boot":true');
  });

  it("shell-escapes argv tokens after -- when building shell start commands", () => {
    const plan = buildCliPlan([
      "shell",
      "start",
      "--lane",
      "lane-1",
      "--",
      "cat",
      "file with spaces.txt",
      "literal&name",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "pty",
        action: "create",
        args: expect.objectContaining({
          laneId: "lane-1",
          startupCommand: "cat 'file with spaces.txt' 'literal&name'",
          toolType: "shell",
          cols: 120,
          rows: 36,
          tracked: true,
        }),
      },
    });
  });

  it("maps provider shell launches to start_cli_session", () => {
    const plan = buildCliPlan([
      "shell",
      "start-cli",
      "codex",
      "--lane",
      "lane-1",
      "--model",
      "openai/gpt-5.6-sol",
      "--permission-mode",
      "edit",
      "--message",
      "fix the tests",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toEqual({
      name: "start_cli_session",
      arguments: expect.objectContaining({
        laneId: "lane-1",
        provider: "codex",
        permissionMode: "edit",
        initialInput: "fix the tests",
        title: "Codex",
        cols: 120,
        rows: 36,
        tracked: true,
      }),
    });
  });

  it("forwards spawn type, subagent by default, for inherited start-cli lineage", () => {
    withEnv({ ADE_CHAT_SESSION_ID: "parent-chat-1" }, () => {
      const plan = expectExecutePlan(buildCliPlan([
        "shell",
        "start-cli",
        "codex",
        "--lane",
        "lane-1",
        "--model",
        "openai/gpt-5.6-sol",
      ]));
      expect(plan.steps[0]?.params).toMatchObject({
        name: "start_cli_session",
        arguments: {
          orchestrationParentSessionId: "parent-chat-1",
          spawnKind: "subagent",
        },
      });
      const args = (plan.steps[0]?.params as { arguments: Record<string, unknown> }).arguments;
      expect(args).not.toHaveProperty("permissionMode");

      const explicitMode = expectExecutePlan(buildCliPlan([
        "shell",
        "start-cli",
        "codex",
        "--lane",
        "lane-1",
        "--type",
        "subagent",
        "--permission-mode",
        "plan",
        "--model",
        "openai/gpt-5.6-sol",
      ]));
      expect(
        (explicitMode.steps[0]?.params as { arguments: Record<string, unknown> }).arguments.permissionMode,
      ).toBe("plan");
    });
  });

  it("rejects explicit spawn lineage for plain shell CLI sessions", () => {
    expect(() => buildCliPlan([
      "shell",
      "start-cli",
      "shell",
      "--lane",
      "lane-1",
      "--parent",
      "parent-chat-1",
    ])).toThrow(/--parent applies only to agent providers/);
  });

  it("forwards model and reasoning flags for provider shell launches", () => {
    const plan = buildCliPlan([
      "shell",
      "start-cli",
      "codex",
      "--lane",
      "lane-1",
      "--model",
      "gpt-5.4",
      "--reasoning",
      "high",
      "--no-fast",
      "--message",
      "fix the tests",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") throw new Error(`expected execute plan, got ${plan.kind}`);
    expect(plan.steps[0]?.params).toEqual({
      name: "start_cli_session",
      arguments: expect.objectContaining({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        reasoningEffort: "high",
        fastMode: false,
        initialInput: "fix the tests",
      }),
    });
  });

  it("does not treat option values as start-cli providers", () => {
    expect(() =>
      buildCliPlan([
        "shell",
        "start-cli",
        "--lane",
        "lane-1",
        "--permission-mode",
        "edit",
      ]),
    ).toThrow(/Pass a provider/);
  });

  it("finds a start-cli provider after value-taking options", () => {
    const plan = buildCliPlan([
      "shell",
      "start-cli",
      "--lane",
      "lane-1",
      "--permission-mode",
      "edit",
      "--model",
      "openai/gpt-5.6-sol",
      "codex",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      name: "start_cli_session",
      arguments: {
        laneId: "lane-1",
        provider: "codex",
        permissionMode: "edit",
      },
    });
  });

  it("finds a start-cli provider after initial-input value-taking options", () => {
    const plan = buildCliPlan([
      "shell",
      "start-cli",
      "--lane",
      "lane-1",
      "--initial-input",
      "hello agent",
      "--model",
      "openai/gpt-5.6-sol",
      "codex",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      name: "start_cli_session",
      arguments: {
        laneId: "lane-1",
        provider: "codex",
        initialInput: "hello agent",
      },
    });
  });

  it("accepts Claude auto permission mode for provider CLI launches", () => {
    const plan = buildCliPlan([
      "shell",
      "start-cli",
      "claude",
      "--lane",
      "lane-1",
      "--model",
      "claude-opus-5-5",
      "--permission-mode",
      "auto",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      name: "start_cli_session",
      arguments: {
        laneId: "lane-1",
        provider: "claude",
        permissionMode: "auto",
      },
    });
  });

  it("forwards provider accounts and harness brains for compatibility launches", () => {
    const accountPlan = expectExecutePlan(buildCliPlan([
      "shell",
      "start-cli",
      "codex",
      "--lane",
      "lane-1",
      "--instance",
      "work",
      "--credential",
      "openrouter",
      "--model",
      "openai/gpt-5.6-sol",
    ]));
    expect(accountPlan.steps[0]?.params).toMatchObject({
      name: "start_cli_session",
      arguments: {
        instanceId: "work",
        credentialId: "openrouter",
      },
    });

    withSavedCustomProviders([OPUS_WORK_PROVIDER], () => {
      const presetPlan = expectExecutePlan(buildCliPlan([
        "shell",
        "start-cli",
        "claude",
        "--lane",
        "lane-1",
        "--custom-provider",
        "Opus work",
        "--model",
        "claude-opus-5-5",
      ]));
      expect(presetPlan.steps[0]?.params).toMatchObject({
        name: "start_cli_session",
        arguments: { presetId: "hp_opus_work" },
      });
    });
  });

  it("keeps launch selector-looking prompt text after the terminator", () => {
    const plan = expectExecutePlan(buildCliPlan([
      "shell",
      "start-cli",
      "codex",
      "--lane",
      "lane-1",
      "--model",
      "openai/gpt-5.6-sol",
      "--",
      "--instance",
      "literal prompt",
    ]));
    expect(plan.steps[0]?.params).toMatchObject({
      name: "start_cli_session",
      arguments: {
        initialInput: "--instance literal prompt",
      },
    });
    expect((plan.steps[0]?.params as { arguments?: Record<string, unknown> }).arguments)
      .not.toHaveProperty("instanceId");
  });

  it("validates start-cli account and harness options like new chat", () => {
    expect(() => buildCliPlan([
      "shell",
      "start-cli",
      "cursor",
      "--lane",
      "lane-1",
      "--instance",
      "work",
    ])).toThrow(/single identity per machine/);
    expect(() => buildCliPlan([
      "shell",
      "start-cli",
      "codex",
      "--lane",
      "lane-1",
      "--via",
      "opencode-go",
      "--credential",
      "openrouter",
    ])).toThrow(/Pass at most one/);
  });

  it("accepts --provider on shell start as the CLI-session launcher", () => {
    const plan = buildCliPlan([
      "shell",
      "start",
      "--provider",
      "claude",
      "--lane",
      "lane-1",
      "--model",
      "claude-opus-5-5",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      name: "start_cli_session",
      arguments: {
        laneId: "lane-1",
        provider: "claude",
        permissionMode: "full-auto",
      },
    });
  });

  it("renders an empty lane graph placeholder when no lanes are returned", () => {
    expect(renderLaneGraph({ lanes: [] })).toBe("DAEX lanes\n(no lanes)");
    expect(renderLaneGraph(null)).toBe("DAEX lanes\n(no lanes)");
  });

  it("automations list maps to the automations.list action", () => {
    const plan = buildCliPlan(["automations", "list"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "automations", action: "list", args: {} },
    });
  });

  it("automations show reads the id from a positional or from --id", () => {
    const byPositional = buildCliPlan(["automations", "show", "rule-42"]);
    expect(byPositional.kind).toBe("execute");
    if (byPositional.kind !== "execute") return;
    expect(byPositional.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "automations",
        action: "get",
        args: { id: "rule-42" },
      },
    });

    const byFlag = buildCliPlan(["automations", "show", "--id", "rule-42"]);
    expect(byFlag.kind).toBe("execute");
    if (byFlag.kind !== "execute") return;
    expect(byFlag.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "automations",
        action: "get",
        args: { id: "rule-42" },
      },
    });
  });

  it("automations show errors loudly when id is missing", () => {
    expect(() => buildCliPlan(["automations", "show"])).toThrow(/rule id/);
  });

  it("automations create parses an inline YAML --text body via parseDraftInput", () => {
    // The CLI also accepts --from-file / --stdin; --text is the in-process variant.
    const plan = buildCliPlan([
      "automations",
      "create",
      "--text",
      "id: my-rule\nname: My rule\nenabled: true\n",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "automations",
        action: "saveRule",
        args: {
          draft: { id: "my-rule", name: "My rule", enabled: true },
        },
      },
    });
  });

  it("automations create accepts an inline JSON --text body", () => {
    const plan = buildCliPlan([
      "automations",
      "create",
      "--text",
      '{"id":"json-rule","name":"J"}',
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        args: { draft: { id: "json-rule", name: "J" } },
      },
    });
  });

  it("automations create rejects an empty body with a usage error", () => {
    expect(() =>
      buildCliPlan(["automations", "create", "--text", "   \n  "]),
    ).toThrow(/empty/i);
  });

  it("automations create rejects unparseable YAML/JSON", () => {
    expect(() =>
      buildCliPlan(["automations", "create", "--text", "{ this is: [unclosed"]),
    ).toThrow(/Failed to parse rule body/i);
  });

  it("automations create rejects a top-level non-object body", () => {
    // A bare string/array wouldn't round-trip through saveDraft safely.
    expect(() =>
      buildCliPlan(["automations", "create", "--text", "- one\n- two\n"]),
    ).toThrow(/must be an object/i);
  });

  it("automations update merges the provided id into the draft payload", () => {
    const plan = buildCliPlan([
      "automations",
      "update",
      "rule-42",
      "--text",
      "name: Renamed\n",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "automations",
        action: "saveRule",
        args: {
          draft: { name: "Renamed", id: "rule-42" },
        },
      },
    });
  });

  it("automations delete targets the id", () => {
    const plan = buildCliPlan(["automations", "delete", "rule-42"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "automations",
        action: "deleteRule",
        args: { id: "rule-42" },
      },
    });
  });

  it("automations toggle requires --enabled true|false and coerces to boolean", () => {
    const enabled = buildCliPlan([
      "automations",
      "toggle",
      "rule-42",
      "--enabled",
      "true",
    ]);
    expect(enabled.kind).toBe("execute");
    if (enabled.kind !== "execute") return;
    expect(enabled.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "automations",
        action: "toggleRule",
        args: { id: "rule-42", enabled: true },
      },
    });

    const disabled = buildCliPlan([
      "automations",
      "toggle",
      "rule-42",
      "--enabled",
      "false",
    ]);
    expect(disabled.kind).toBe("execute");
    if (disabled.kind !== "execute") return;
    expect(disabled.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "automations",
        action: "toggleRule",
        args: { id: "rule-42", enabled: false },
      },
    });
  });

  it("automations create merges --lane-mode and preset flags into draft.execution", () => {
    const plan = buildCliPlan([
      "automations",
      "create",
      "--text",
      "id: r1\nname: R\n",
      "--lane-mode",
      "create",
      "--lane-name-preset",
      "issue-title",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        args: {
          draft: {
            id: "r1",
            execution: { laneMode: "create", laneNamePreset: "issue-title" },
          },
        },
      },
    });
  });

  it("automations create with --lane-mode reuse and --lane sets targetLaneId", () => {
    const plan = buildCliPlan([
      "automations",
      "create",
      "--text",
      "id: r1\n",
      "--lane-mode",
      "reuse",
      "--lane",
      "lane-99",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        args: {
          draft: {
            execution: { laneMode: "reuse", targetLaneId: "lane-99" },
          },
        },
      },
    });
  });

  it("automations create with implicit reuse accepts --lane", () => {
    const plan = buildCliPlan([
      "automations",
      "create",
      "--text",
      "id: r1\n",
      "--lane",
      "lane-99",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        args: {
          draft: {
            execution: { targetLaneId: "lane-99" },
          },
        },
      },
    });
  });

  it.each(["require-on-trigger", "pr-branch"])(
    "automations create switches a saved reuse rule to %s and drops its fixed lane",
    (laneMode) => {
      const plan = buildCliPlan([
        "automations",
        "create",
        "--text",
        "id: r1\nexecution:\n  kind: agent-session\n  laneMode: reuse\n  targetLaneId: lane-old\n",
        "--lane-mode",
        laneMode,
      ]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") return;
      const execution = (plan.steps[0]?.params as { arguments: { args: { draft: { execution: Record<string, unknown> } } } })
        .arguments.args.draft.execution;
      expect(execution.laneMode).toBe(laneMode);
      expect(execution.kind).toBe("agent-session");
      // Validation rejects a fixed lane next to these modes, so it must go.
      expect(execution).not.toHaveProperty("targetLaneId");
    },
  );

  it("automations create rejects --lane with --lane-mode require-on-trigger", () => {
    expect(() =>
      buildCliPlan([
        "automations",
        "create",
        "--text",
        "id: r1\n",
        "--lane-mode",
        "require-on-trigger",
        "--lane",
        "lane-1",
      ]),
    ).toThrow(/--lane is only valid with --lane-mode reuse/);
  });

  it("automations create with --lane-name-preset custom accepts --lane-name-template", () => {
    const plan = buildCliPlan([
      "automations",
      "create",
      "--text",
      "id: r1\n",
      "--lane-mode",
      "create",
      "--lane-name-preset",
      "custom",
      "--lane-name-template",
      "{{trigger.issue.author}}/{{trigger.issue.title}}",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        args: {
          draft: {
            execution: {
              laneMode: "create",
              laneNamePreset: "custom",
              laneNameTemplate:
                "{{trigger.issue.author}}/{{trigger.issue.title}}",
            },
          },
        },
      },
    });
  });

  it("automations create rejects --lane with --lane-mode create", () => {
    expect(() =>
      buildCliPlan([
        "automations",
        "create",
        "--text",
        "id: r1\n",
        "--lane-mode",
        "create",
        "--lane",
        "lane-1",
      ]),
    ).toThrow(/--lane is only valid with --lane-mode reuse/);
  });

  it("automations create rejects --lane-naming with --lane-mode reuse", () => {
    expect(() =>
      buildCliPlan([
        "automations",
        "create",
        "--text",
        "id: r1\n",
        "--lane-mode",
        "reuse",
        "--lane-naming",
        "issue-title",
      ]),
    ).toThrow(/--lane-naming is only valid with --lane-mode create/);
  });

  it("automations create rejects --lane-name-template with non-custom lane naming", () => {
    expect(() =>
      buildCliPlan([
        "automations",
        "create",
        "--text",
        "id: r1\n",
        "--lane-mode",
        "create",
        "--lane-naming",
        "issue-title",
        "--lane-name-template",
        "{{trigger.issue.title}}",
      ]),
    ).toThrow(
      /--lane-name-template is only valid with --lane-naming custom/,
    );
  });

  it("automations create rejects unknown --lane-mode value", () => {
    expect(() =>
      buildCliPlan([
        "automations",
        "create",
        "--text",
        "id: r1\n",
        "--lane-mode",
        "bogus",
      ]),
    ).toThrow(/--lane-mode must be one of create, reuse, require-on-trigger/);
  });

  it("automations runs accepts a --status filter", () => {
    const plan = buildCliPlan([
      "automations",
      "runs",
      "--rule",
      "r1",
      "--status",
      "failed",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "automations",
        action: "listRuns",
        args: { automationId: "r1", status: "failed" },
      },
    });
  });

  it("automations runs rejects an unknown --status value", () => {
    expect(() =>
      buildCliPlan(["automations", "runs", "--status", "wat"]),
    ).toThrow(/--status must be one of/);
  });

  it("automations example prints a parseable example rule via help kind", () => {
    const plan = buildCliPlan(["automations", "example"]);
    expect(plan.kind).toBe("help");
    if (plan.kind !== "help") return;
    const parsed = JSON.parse(plan.text);
    expect(parsed).toMatchObject({
      execution: { laneMode: "create", laneNamePreset: "issue-num-title" },
    });
    // The example is what users copy, so it must teach the canonical
    // `modelConfig` shape, not the orchestration-era nested
    // `modelConfig.orchestratorModel` that the reader only still accepts for
    // back-compat.
    expect(parsed.modelConfig).toEqual({
      modelId: "openai/gpt-5.6-sol",
      thinkingLevel: "xhigh",
    });
    expect(plan.text).not.toContain("orchestratorModel");
  });

  it("automations create auto-migrates a legacy create-lane first action into laneMode", () => {
    const draft = JSON.stringify({
      id: "legacy-rule",
      actions: [
        { type: "create-lane", laneNameTemplate: "{{trigger.issue.title}}" },
        { type: "agent-session", modelId: "claude-opus-4-8" },
      ],
    });
    const plan = buildCliPlan(["automations", "create", "--text", draft]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        args: {
          draft: {
            execution: {
              laneMode: "create",
              laneNamePreset: "custom",
              laneNameTemplate: "{{trigger.issue.title}}",
            },
            actions: [{ type: "agent-session" }],
          },
        },
      },
    });
  });

  it("automations create --allow-legacy preserves the legacy create-lane action", () => {
    const draft = JSON.stringify({
      id: "legacy-rule",
      actions: [{ type: "create-lane", laneNameTemplate: "x" }],
    });
    const plan = buildCliPlan([
      "automations",
      "create",
      "--text",
      draft,
      "--allow-legacy",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        args: {
          draft: {
            actions: [{ type: "create-lane", laneNameTemplate: "x" }],
          },
        },
      },
    });
  });

  it("automations run-show wires the automation-run-detail formatter", () => {
    const plan = buildCliPlan(["automations", "run-show", "run-1"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.formatter).toBe("automation-run-detail");
  });

  it("automations ingress status, start, and refresh use the webhook gateway runtime actions", () => {
    const status = buildCliPlan(["automations", "ingress", "status"]);
    expect(status.kind).toBe("execute");
    if (status.kind !== "execute") return;
    expect(status.formatter).toBe("automation-ingress");
    expect(status.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "automations",
        action: "getIngressStatus",
        args: {},
      },
    });

    const start = buildCliPlan(["automations", "ingress", "start"]);
    expect(start.kind).toBe("execute");
    if (start.kind !== "execute") return;
    expect(start.formatter).toBe("automation-ingress");
    expect(start.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "automations",
        action: "startIngress",
        args: {},
      },
    });

    const refresh = buildCliPlan(["automations", "ingress", "refresh"]);
    expect(refresh.kind).toBe("execute");
    if (refresh.kind !== "execute") return;
    expect(refresh.formatter).toBe("automation-ingress");
    expect(refresh.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "automations",
        action: "refreshWebhookGatewayStatus",
        args: {},
      },
    });
  });

  it("automations ingress set-url and clear-url update the public gateway URL", () => {
    const set = buildCliPlan([
      "automations",
      "ingress",
      "set-url",
      "https://ade.example.com/ade-webhooks",
    ]);
    expect(set.kind).toBe("execute");
    if (set.kind !== "execute") return;
    expect(set.formatter).toBe("automation-ingress");
    expect(set.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "automations",
        action: "setWebhookGatewayPublicUrl",
        args: { publicUrl: "https://ade.example.com/ade-webhooks" },
      },
    });

    const clear = buildCliPlan(["automations", "ingress", "clear-url"]);
    expect(clear.kind).toBe("execute");
    if (clear.kind !== "execute") return;
    expect(clear.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "automations",
        action: "setWebhookGatewayPublicUrl",
        args: { publicUrl: null },
      },
    });
  });

  it("automations linear-ingress maps status/connect/disconnect/poll to runtime actions", () => {
    const cases: Array<[string, string]> = [
      ["status", "linearIngressGetStatus"],
      ["connect", "linearIngressSetup"],
      ["disconnect", "linearIngressTeardown"],
      ["poll", "linearIngressPollNow"],
    ];
    for (const [mode, action] of cases) {
      const plan = buildCliPlan(["automations", "linear-ingress", mode]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") return;
      expect(plan.formatter).toBe("automation-linear-ingress");
      expect(plan.steps[0]?.params).toEqual({
        name: "run_ade_action",
        arguments: { domain: "automations", action, args: {} },
      });
    }
  });

  it("automations linear-ingress rejects unknown modes", () => {
    expect(() =>
      buildCliPlan(["automations", "linear-ingress", "nope"]),
    ).toThrow(/status, connect, disconnect, or poll/);
  });

  it("automations cleanups list and cancel map to runtime actions", () => {
    const list = buildCliPlan(["automations", "cleanups", "list"]);
    expect(list.kind).toBe("execute");
    if (list.kind !== "execute") return;
    expect(list.formatter).toBe("automation-cleanups");
    expect(list.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "automations",
        action: "listScheduledCleanups",
        args: {},
      },
    });

    const cancel = buildCliPlan(["automations", "cleanups", "cancel", "cleanup-7"]);
    expect(cancel.kind).toBe("execute");
    if (cancel.kind !== "execute") return;
    expect(cancel.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "automations",
        action: "cancelScheduledCleanup",
        args: { id: "cleanup-7" },
      },
    });
  });

  it("automations cleanups cancel requires an id", () => {
    expect(() => buildCliPlan(["automations", "cleanups", "cancel"])).toThrow(
      /scheduled cleanup id/,
    );
  });

  it("automations toggle errors when --enabled is omitted", () => {
    expect(() => buildCliPlan(["automations", "toggle", "rule-42"])).toThrow(
      /--enabled <true\|false>/,
    );
  });

  it("automations toggle rejects invalid --enabled values", () => {
    expect(() =>
      buildCliPlan(["automations", "toggle", "rule-42", "--enabled", "maybe"]),
    ).toThrow(/must be true or false/);
  });

  it("automations run passes dryRun only when --dry-run is set", () => {
    const plain = buildCliPlan(["automations", "run", "rule-42"]);
    expect(plain.kind).toBe("execute");
    if (plain.kind !== "execute") return;
    expect(plain.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "automations",
        action: "triggerManually",
        args: { id: "rule-42" },
      },
    });

    const dry = buildCliPlan(["automations", "run", "rule-42", "--dry-run"]);
    expect(dry.kind).toBe("execute");
    if (dry.kind !== "execute") return;
    expect(dry.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "automations",
        action: "triggerManually",
        args: { id: "rule-42", dryRun: true },
      },
    });
  });

  it("automations run forwards --lane as laneId", () => {
    const plan = buildCliPlan([
      "automations",
      "run",
      "rule-42",
      "--lane",
      "lane-7",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: { args: { id: "rule-42", laneId: "lane-7" } },
    });
  });

  it("automations trigger aliases run and forwards --lane as laneId", () => {
    const plan = buildCliPlan([
      "automations",
      "trigger",
      "rule-42",
      "--lane",
      "lane-7",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "automations",
        action: "triggerManually",
        args: { id: "rule-42", laneId: "lane-7" },
      },
    });
  });

  it("automations runs passes through --rule and --limit as filters", () => {
    const plan = buildCliPlan([
      "automations",
      "runs",
      "--rule",
      "rule-42",
      "--limit",
      "25",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "automations",
        action: "listRuns",
        args: { automationId: "rule-42", limit: 25 },
      },
    });
  });

  it("automations runs sends an empty filter when no flags are given", () => {
    const plan = buildCliPlan(["automations", "runs"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "automations", action: "listRuns", args: {} },
    });
  });

  it("automations run-show / run-detail both map to getRunDetail", () => {
    for (const verb of ["run-show", "run-detail"]) {
      const plan = buildCliPlan(["automations", verb, "run-7"]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") continue;
      expect(plan.steps[0]?.params).toEqual({
        name: "run_ade_action",
        arguments: {
          domain: "automations",
          action: "getRunDetail",
          args: { runId: "run-7" },
        },
      });
    }
  });

  it("automations rejects unknown subcommands with a usage error", () => {
    expect(() => buildCliPlan(["automations", "nope"])).toThrow(
      /list, show, create, update, delete, toggle, run, ingress, linear-ingress, cleanups, runs/,
    );
  });

  it("singular `automation` is accepted as an alias for `automations`", () => {
    const plan = buildCliPlan(["automation", "list"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: { domain: "automations", action: "list" },
    });
  });

  it("ios-sim status maps to ios_simulator/getStatus", () => {
    const plan = buildCliPlan(["ios-sim", "status"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]?.params).toMatchObject({
      name: "run_ade_action",
      arguments: { domain: "ios_simulator", action: "getStatus" },
    });
  });

  it("ios-sim devices / list / ls aliases all map to listDevices", () => {
    for (const sub of ["devices", "list", "ls"]) {
      const plan = buildCliPlan(["ios-sim", sub]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") continue;
      expect(plan.steps[0]?.params).toMatchObject({
        arguments: { domain: "ios_simulator", action: "listDevices" },
      });
    }
  });

  it("ios-sim launch passes mode + build flags through to the action", () => {
    const plan = buildCliPlan([
      "ios-sim",
      "launch",
      "--device",
      "AAA-BBB",
      "--mode",
      "snapshot",
      "--no-build",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "ios_simulator",
        action: "launch",
        args: { deviceUdid: "AAA-BBB", mode: "snapshot", build: false },
      },
    });
  });

  it("ios-sim launch accepts simulator visibility flags", () => {
    const background = buildCliPlan([
      "ios-sim",
      "launch",
      "--target",
      "app",
      "--background",
    ]);
    expect(background.kind).toBe("execute");
    if (background.kind !== "execute") return;
    expect(background.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "ios_simulator",
        action: "launch",
        args: { targetId: "app", keepSimulatorInBackground: true },
      },
    });

    const foreground = buildCliPlan([
      "ios-sim",
      "launch",
      "--target",
      "app",
      "--foreground",
    ]);
    expect(foreground.kind).toBe("execute");
    if (foreground.kind !== "execute") return;
    expect(foreground.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "ios_simulator",
        action: "launch",
        args: { targetId: "app", keepSimulatorInBackground: false },
      },
    });
  });

  // SKILL.md and the feature README both tell agents to recover from
  // IOS_SIMULATOR_OWNED_BY_OTHER_SESSION with `launch --force`. The flag was
  // documented but never parsed, so it was silently dropped and the retry
  // failed with the identical ownership error.
  it("ios-sim launch forwards --force and omits it otherwise", () => {
    for (const flag of ["--force", "-f"]) {
      const forced = buildCliPlan(["ios-sim", "launch", "--target", "app", flag]);
      expect(forced.kind).toBe("execute");
      if (forced.kind !== "execute") return;
      expect(forced.steps[0]?.params).toMatchObject({
        arguments: {
          domain: "ios_simulator",
          action: "launch",
          args: { targetId: "app", force: true },
        },
      });
    }

    const plain = buildCliPlan(["ios-sim", "launch", "--target", "app"]);
    expect(plain.kind).toBe("execute");
    if (plain.kind !== "execute") return;
    const params = plain.steps[0]?.params as
      | { arguments?: { args?: Record<string, unknown> } }
      | undefined;
    expect(params?.arguments?.args).not.toHaveProperty("force");
  });

  // `parseCliArgs` consumes the global `--project-root` prefix before the
  // subcommand sees it, so `ade --project-root /repo ios-sim apps` used to fall
  // back to the caller's cwd and scan the wrong checkout.
  it("ios-sim root defaults prefer the global --project-root over the caller cwd", () => {
    const previousLane = process.env.ADE_LANE_ID;
    try {
      delete process.env.ADE_LANE_ID;
      const parsed = parseCliArgs(["--project-root", "/tmp/global-repo", "ios-sim", "apps"]);
      const plan = buildCliPlan(parsed.command, parsed.options);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") return;
      expect(plan.steps[0]?.params).toMatchObject({
        arguments: {
          domain: "ios_simulator",
          action: "listLaunchTargets",
          args: { projectRoot: path.resolve("/tmp/global-repo") },
        },
      });

      // A subcommand-level --project-root still wins over the global prefix.
      const scoped = parseCliArgs([
        "--project-root",
        "/tmp/global-repo",
        "ios-sim",
        "apps",
        "--project-root",
        "/tmp/scoped-repo",
      ]);
      const scopedPlan = buildCliPlan(scoped.command, scoped.options);
      expect(scopedPlan.kind).toBe("execute");
      if (scopedPlan.kind !== "execute") return;
      expect(scopedPlan.steps[0]?.params).toMatchObject({
        arguments: { args: { projectRoot: path.resolve("/tmp/scoped-repo") } },
      });

      // A relative subcommand root must resolve against the caller cwd, not the
      // brain process cwd, so the daemon and the shell agree on the path.
      const relative = parseCliArgs(["ios-sim", "apps", "--project-root", "relative-repo"]);
      const relativePlan = buildCliPlan(relative.command, relative.options);
      expect(relativePlan.kind).toBe("execute");
      if (relativePlan.kind !== "execute") return;
      expect(relativePlan.steps[0]?.params).toMatchObject({
        arguments: { args: { projectRoot: path.resolve("relative-repo") } },
      });
    } finally {
      if (previousLane === undefined) delete process.env.ADE_LANE_ID;
      else process.env.ADE_LANE_ID = previousLane;
    }
  });

  it("ios-sim preview stream aliases map to live view actions", () => {
    const start = buildCliPlan(["ios-sim", "preview-start", "--fps", "30"]);
    expect(start.kind).toBe("execute");
    if (start.kind !== "execute") return;
    expect(start.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "ios_simulator",
        action: "startStream",
        args: { fps: 30 },
      },
    });
    expect(
      (start.steps[0]?.params as { arguments?: { args?: Record<string, unknown> } })
        ?.arguments?.args,
    ).not.toHaveProperty("backend");

    const stop = buildCliPlan(["ios-sim", "preview-stop"]);
    expect(stop.kind).toBe("execute");
    if (stop.kind !== "execute") return;
    expect(stop.steps[0]?.params).toMatchObject({
      arguments: { domain: "ios_simulator", action: "stopStream" },
    });
  });

  it("ios-sim launch and claim carry the agent lane claim", () => {
    const previousLane = process.env.ADE_LANE_ID;
    const previousChat = process.env.ADE_CHAT_SESSION_ID;
    try {
      process.env.ADE_LANE_ID = "lane-env-1";
      process.env.ADE_CHAT_SESSION_ID = "chat-env-1";
      const launch = buildCliPlan(["ios-sim", "launch", "--target", "app"]);
      expect(launch.kind).toBe("execute");
      if (launch.kind !== "execute") return;
      expect(launch.steps[0]?.params).toMatchObject({
        arguments: {
          domain: "ios_simulator",
          action: "launch",
          args: {
            targetId: "app",
            laneId: "lane-env-1",
            chatSessionId: "chat-env-1",
          },
        },
      });

      const claim = buildCliPlan(["ios-sim", "claim", "--lane", "lane-explicit"]);
      expect(claim.kind).toBe("execute");
      if (claim.kind !== "execute") return;
      expect(claim.steps[0]?.params).toMatchObject({
        arguments: {
          domain: "ios_simulator",
          action: "claim",
          args: {
            laneId: "lane-explicit",
            chatSessionId: "chat-env-1",
          },
        },
      });
    } finally {
      if (previousLane === undefined) delete process.env.ADE_LANE_ID;
      else process.env.ADE_LANE_ID = previousLane;
      if (previousChat === undefined) delete process.env.ADE_CHAT_SESSION_ID;
      else process.env.ADE_CHAT_SESSION_ID = previousChat;
    }
  });

  // `ios-sim claim` parsed no flags of its own, so the ownership bypass spelled
  // the way launch/shutdown spell it was dropped on the floor and the claim was
  // refused as if the caller had never asked — the silent flag-drop class this
  // lane already fixed twice.
  it("forwards the ios-sim claim ownership bypass flags to the service", () => {
    const previousLane = process.env.ADE_LANE_ID;
    const previousChat = process.env.ADE_CHAT_SESSION_ID;
    try {
      delete process.env.ADE_LANE_ID;
      delete process.env.ADE_CHAT_SESSION_ID;

      const forced = buildCliPlan(["ios-sim", "claim", "--lane", "lane-a", "--force"]);
      expect(forced.kind).toBe("execute");
      if (forced.kind !== "execute") return;
      expect(forced.steps[0]?.params).toMatchObject({
        arguments: {
          domain: "ios_simulator",
          action: "claim",
          args: { laneId: "lane-a", force: true },
        },
      });

      const ignored = buildCliPlan([
        "ios-sim",
        "claim",
        "--lane",
        "lane-a",
        "--ignore-ownership",
      ]);
      expect(ignored.kind).toBe("execute");
      if (ignored.kind !== "execute") return;
      expect(ignored.steps[0]?.params).toMatchObject({
        arguments: {
          domain: "ios_simulator",
          action: "claim",
          args: { laneId: "lane-a", ignoreOwnership: true },
        },
      });

      // Neither flag means neither key: a plain claim must not smuggle a
      // takeover through as `force: false`.
      const plain = buildCliPlan(["ios-sim", "claim", "--lane", "lane-a"]);
      expect(plain.kind).toBe("execute");
      if (plain.kind !== "execute") return;
      const plainArgs = (plain.steps[0]?.params as { arguments: { args: Record<string, unknown> } })
        .arguments.args;
      expect(plainArgs).not.toHaveProperty("force");
      expect(plainArgs).not.toHaveProperty("ignoreOwnership");
    } finally {
      if (previousLane === undefined) delete process.env.ADE_LANE_ID;
      else process.env.ADE_LANE_ID = previousLane;
      if (previousChat === undefined) delete process.env.ADE_CHAT_SESSION_ID;
      else process.env.ADE_CHAT_SESSION_ID = previousChat;
    }
  });

  it("tool claim commands require an explicit or ADE-provided lane", () => {
    const previousLane = process.env.ADE_LANE_ID;
    const previousChat = process.env.ADE_CHAT_SESSION_ID;
    const previousScope = process.env.ADE_CHAT_SCOPE;
    try {
      delete process.env.ADE_LANE_ID;
      delete process.env.ADE_CHAT_SESSION_ID;

      expect(() => buildCliPlan(["ios-sim", "claim"])).toThrow(/requires --lane/);
      expect(() => buildCliPlan(["app-control", "claim"])).toThrow(/requires --lane/);
      expect(() => buildCliPlan(["browser", "claim"])).toThrow(/requires --lane/);

      // A personal chat has no lane: its browser claim goes to the personal
      // tab collection. Only the browser is personal-capable.
      process.env.ADE_CHAT_SCOPE = "personal";
      const personalClaim = expectExecutePlan(buildCliPlan(["browser", "claim", "--tab", "tab-7"]));
      expect(JSON.stringify(personalClaim.steps)).toContain("\"tabId\":\"tab-7\"");
      expect(JSON.stringify(personalClaim.steps)).not.toContain("laneId");
      expect(() => buildCliPlan(["ios-sim", "claim"])).toThrow(/requires --lane/);
      delete process.env.ADE_CHAT_SCOPE;

      process.env.ADE_LANE_ID = "lane-env-1";
      expect(buildCliPlan(["ios-sim", "claim"]).kind).toBe("execute");
      expect(buildCliPlan(["app-control", "claim"]).kind).toBe("execute");
      expect(buildCliPlan(["browser", "claim"]).kind).toBe("execute");
    } finally {
      if (previousScope === undefined) delete process.env.ADE_CHAT_SCOPE;
      else process.env.ADE_CHAT_SCOPE = previousScope;
      if (previousLane === undefined) delete process.env.ADE_LANE_ID;
      else process.env.ADE_LANE_ID = previousLane;
      if (previousChat === undefined) delete process.env.ADE_CHAT_SESSION_ID;
      else process.env.ADE_CHAT_SESSION_ID = previousChat;
    }
  });

  // The device hub added 26 service methods. These cover the typed flags that
  // the generic `--arg` fallback cannot check: booleans that must invert, a
  // routing flag that picks a different action, parsed JSON, numbers that must
  // stay numbers, and the one element query six subcommands share.
  const iosSimActionArgs = (command: string[]): Record<string, unknown> => {
    const plan = buildCliPlan(command);
    if (plan.kind !== "execute") throw new Error("expected an execute plan");
    const params = plan.steps[0]?.params as
      | { arguments?: { domain?: string; action?: string; args?: Record<string, unknown> } }
      | undefined;
    return {
      domain: params?.arguments?.domain,
      action: params?.arguments?.action,
      args: params?.arguments?.args ?? {},
    };
  };

  it("ios-sim open-device is headless unless --window", () => {
    const plain = iosSimActionArgs(["ios-sim", "open-device"]);
    expect(plain.domain).toBe("ios_simulator");
    expect(plain.action).toBe("openDevice");
    // Sent as false, so an older brain that opened Simulator.app unless told
    // not to stays headless too.
    expect(plain.args).toMatchObject({ openWindow: false });
    expect(iosSimActionArgs(["ios-sim", "open-device", "--window"]).args).toMatchObject({ openWindow: true });

    const headless = iosSimActionArgs([
      "ios-sim",
      "open-device",
      "--device",
      "AAA-BBB",
      "--no-window",
    ]);
    expect(headless.args).toMatchObject({
      deviceUdid: "AAA-BBB",
      openWindow: false,
    });

    for (const alias of ["open-sim", "boot"]) {
      expect(iosSimActionArgs(["ios-sim", alias]).action).toBe("openDevice");
    }
  });

  it("ios-sim appearance reads a positional or a flag", () => {
    const positional = iosSimActionArgs(["ios-sim", "appearance", "dark"]);
    expect(positional.action).toBe("setAppearance");
    expect(positional.args).toMatchObject({ appearance: "dark" });

    const flagged = iosSimActionArgs([
      "ios-sim",
      "appearance",
      "--appearance",
      "light",
      "--device",
      "AAA",
    ]);
    expect(flagged.args).toMatchObject({ appearance: "light", deviceUdid: "AAA" });

    expect(() => buildCliPlan(["ios-sim", "appearance", "sepia"])).toThrow(
      /Valid values: light, dark/,
    );
  });

  it("ios-sim location routes --clear to clearLocation and keeps numbers numeric", () => {
    const cleared = iosSimActionArgs(["ios-sim", "location", "--clear"]);
    expect(cleared.action).toBe("clearLocation");
    expect(cleared.args).not.toHaveProperty("latitude");

    // A longitude is usually negative, which the shared numeric-positional
    // reader for --x/--y rejects. These positionals must still parse.
    const set = iosSimActionArgs(["ios-sim", "location", "37.77", "-122.41"]);
    expect(set.action).toBe("setLocation");
    expect(set.args).toEqual(
      expect.objectContaining({ latitude: 37.77, longitude: -122.41 }),
    );
    expect(typeof (set.args as Record<string, unknown>).latitude).toBe("number");
    expect(typeof (set.args as Record<string, unknown>).longitude).toBe("number");

    expect(() =>
      buildCliPlan(["ios-sim", "location", "--latitude", "north"]),
    ).toThrow(/--latitude must be a number/);
    expect(() => buildCliPlan(["ios-sim", "location", "37.77"])).toThrow(
      /--longitude is required and must be a number/,
    );
  });

  it("ios-sim permission reads the action and service positionally", () => {
    const granted = iosSimActionArgs([
      "ios-sim",
      "permission",
      "grant",
      "photos",
      "--bundle-id",
      "com.example.app",
    ]);
    expect(granted.action).toBe("setPermission");
    expect(granted.args).toMatchObject({
      action: "grant",
      service: "photos",
      bundleId: "com.example.app",
    });

    // `reset` takes a whole service back to its default and needs no app.
    const reset = iosSimActionArgs(["ios-sim", "privacy", "reset", "location"]);
    expect(reset.args).toMatchObject({ action: "reset", service: "location" });
    expect(reset.args).not.toHaveProperty("bundleId");

    expect(() =>
      buildCliPlan(["ios-sim", "permission", "allow", "photos"]),
    ).toThrow(/Valid values: grant, revoke, reset/);
    expect(() =>
      buildCliPlan(["ios-sim", "permission", "grant", "telepathy"]),
    ).toThrow(/unknown service 'telepathy'/);
  });

  it("ios-sim push parses --payload and reports a broken one as a usage error", () => {
    const parsed = iosSimActionArgs([
      "ios-sim",
      "push",
      "--bundle-id",
      "com.example.app",
      "--payload",
      '{"aps":{}}',
    ]);
    expect(parsed.action).toBe("sendPushNotification");
    expect(parsed.args).toMatchObject({
      bundleId: "com.example.app",
      payload: { aps: {} },
    });

    let thrown: unknown;
    try {
      buildCliPlan([
        "ios-sim",
        "push",
        "--bundle-id",
        "com.example.app",
        "--payload",
        "{not json",
      ]);
    } catch (error) {
      thrown = error;
    }
    expect((thrown as Error | undefined)?.constructor.name).toBe("CliUsageError");
    expect((thrown as Error).message).toContain("--payload");
  });

  it("ios-sim status-bar routes --clear to clearStatusBar", () => {
    const cleared = iosSimActionArgs(["ios-sim", "status-bar", "--clear"]);
    expect(cleared.action).toBe("clearStatusBar");
    expect(cleared.args).not.toHaveProperty("time");

    const overridden = iosSimActionArgs([
      "ios-sim",
      "status-bar",
      "--time",
      "9:41",
      "--wifi-bars",
      "3",
      "--battery-level",
      "100",
    ]);
    expect(overridden.action).toBe("setStatusBar");
    expect(overridden.args).toMatchObject({
      time: "9:41",
      wifiBars: 3,
      batteryLevel: 100,
    });

    expect(() =>
      buildCliPlan(["ios-sim", "status-bar", "--wifi-bars", "lots"]),
    ).toThrow(/--wifi-bars must be a number/);
  });

  it("ios-sim element subcommands build one identical query object", () => {
    // Six subcommands read the same flags through readIosSimulatorElementQuery.
    // A per-branch copy is how the spellings drift, so prove they agree.
    const query = ["--label", "Continue", "--role", "Button", "--index", "1"];
    const tap = iosSimActionArgs(["ios-sim", "tap-element", ...query]);
    const assertVisible = iosSimActionArgs(["ios-sim", "assert-visible", ...query]);
    expect(tap.action).toBe("tapElement");
    expect(assertVisible.action).toBe("assertVisible");
    expect((tap.args as Record<string, unknown>).query).toEqual({
      label: "Continue",
      role: "Button",
      index: 1,
    });
    expect((assertVisible.args as Record<string, unknown>).query).toEqual(
      (tap.args as Record<string, unknown>).query,
    );

    const found = iosSimActionArgs([
      "ios-sim",
      "find",
      "--identifier",
      "signup-submit",
    ]);
    expect(found.action).toBe("findElement");
    expect((found.args as Record<string, unknown>).query).toEqual({
      identifier: "signup-submit",
    });

    const filled = iosSimActionArgs([
      "ios-sim",
      "fill",
      "--label",
      "Email",
      "--value",
      "ada@example.com",
      "--no-focus",
    ]);
    expect(filled.action).toBe("fillElement");
    expect(filled.args).toMatchObject({
      text: "ada@example.com",
      focusFirst: false,
    });

    // A query with no selector names nothing, so it is a usage error.
    expect(() => buildCliPlan(["ios-sim", "tap-element"])).toThrow(
      /An element query is required/,
    );
  });

  it("ios-sim wait-for-element forwards --gone and a numeric --timeout-ms", () => {
    const waited = iosSimActionArgs([
      "ios-sim",
      "wait-for-element",
      "--label",
      "Spinner",
      "--gone",
      "--timeout-ms",
      "1000",
    ]);
    expect(waited.action).toBe("waitForElement");
    expect(waited.args).toMatchObject({ state: "gone", timeoutMs: 1000 });

    const visible = iosSimActionArgs([
      "ios-sim",
      "wait-for",
      "--label",
      "Welcome",
    ]);
    expect(visible.action).toBe("waitForElement");
    expect(visible.args).not.toHaveProperty("state");

    expect(() =>
      buildCliPlan([
        "ios-sim",
        "wait-for-element",
        "--label",
        "Welcome",
        "--timeout-ms",
        "soon",
      ]),
    ).toThrow(/--timeout-ms must be a number/);
  });

  it("ios-sim stream-start forwards encoder flags and rejects --backend", () => {
    const plan = iosSimActionArgs([
      "ios-sim",
      "stream-start",
      "--scale-factor",
      "0.5",
      "--bitrate-kbps",
      "2500",
    ]);
    expect(plan.action).toBe("startStream");
    expect(plan.args).toMatchObject({ scaleFactor: 0.5, bitrateKbps: 2500 });
    expect(plan.args).not.toHaveProperty("backend");

    const tuned = iosSimActionArgs([
      "ios-sim",
      "stream-start",
      "--compression-quality",
      "0.7",
    ]);
    expect(tuned.args).toMatchObject({ compressionQuality: 0.7 });

    const plain = iosSimActionArgs(["ios-sim", "stream-start"]);
    expect(plain.args).not.toHaveProperty("backend");
    expect(plain.args).not.toHaveProperty("scaleFactor");
  });

  it("ios-sim status --text shows the device session and the live view", () => {
    // The skill tells an agent to poll this exact command to learn "what is
    // going on". A formatter that printed only the app session made an agent
    // read a running stream as a stopped one.
    const plan = expectExecutePlan(buildCliPlan(["ios-sim", "status"]));
    const text = formatOutput({
      supported: true,
      platform: "darwin",
      activeDevice: { name: "iPhone 17 Pro", state: "Booted" },
      activeSession: { bundleId: "com.ade.ios", appName: "ADE", buildRoot: "/lane", laneId: "lane-1" },
      deviceSession: { deviceName: "iPhone 17 Pro", chatSessionId: "chat-7" },
      stream: { running: true, backend: "helper-h264", fps: 16, bitrateKbps: 661, lastError: null },
      tools: [],
    }, {
      ...baseResolveOpts(),
      projectRoot: null,
      workspaceRoot: null,
      text: true,
    }, inferFormatter(plan));

    expect(text).toContain("open device");
    expect(text).toContain("chat-7");
    expect(text).toContain("helper-h264");
    expect(text).toContain("16 fps");
    expect(text).toContain("661 kbit/s");
    expect(text).toContain("ADE");
    // The address and its token are never part of a status read.
    expect(text).not.toContain("token=");
    expect(text).not.toContain("127.0.0.1");
  });

  it("ios-sim uninstall names the calling chat exactly once", () => {
    // `readValue` splices the flag out of `args`, so reading it twice in one
    // expression shipped a null id and the service's own guard then refused the
    // chat that owns the session.
    const explicit = iosSimActionArgs([
      "ios-sim",
      "uninstall",
      "--bundle-id",
      "com.example.app",
      "--chat-session",
      "chat-7",
    ]);
    expect(explicit.action).toBe("uninstallApp");
    expect(explicit.args).toMatchObject({ bundleId: "com.example.app", chatSessionId: "chat-7" });
    expect(explicit.args).not.toHaveProperty("force");

    const forced = iosSimActionArgs([
      "ios-sim",
      "uninstall",
      "--bundle-id",
      "com.example.app",
      "--force",
    ]);
    expect(forced.args).toMatchObject({ force: true });

    const previous = process.env.ADE_CHAT_SESSION_ID;
    process.env.ADE_CHAT_SESSION_ID = "chat-env";
    try {
      const inherited = iosSimActionArgs(["ios-sim", "uninstall", "--bundle-id", "com.example.app"]);
      expect(inherited.args).toMatchObject({ chatSessionId: "chat-env" });
    } finally {
      if (previous === undefined) delete process.env.ADE_CHAT_SESSION_ID;
      else process.env.ADE_CHAT_SESSION_ID = previous;
    }
  });

  it("ios-sim relaunch restarts the installed app without building", () => {
    const plan = iosSimActionArgs(["ios-sim", "relaunch", "--bundle-id", "com.example.app"]);
    expect(plan.action).toBe("relaunchApp");
    expect(plan.args).toMatchObject({ bundleId: "com.example.app" });
  });

  it("ios-sim device tool subcommands map to their device hub actions", () => {
    const cases: Array<[string[], string]> = [
      [["close-device"], "closeDevice"],
      [["device-session"], "getDeviceSession"],
      [["session"], "getDeviceSession"],
      [["settings"], "getDeviceSettings"],
      [["content-size", "large"], "setContentSize"],
      [["accessibility", "reduce-motion", "on"], "setAccessibilityOption"],
      [["open-url", "myapp://settings"], "openUrl"],
      [["terminate", "--bundle-id", "com.example.app"], "terminateApp"],
      [["uninstall", "--bundle-id", "com.example.app"], "uninstallApp"],
      [["app-state", "--bundle-id", "com.example.app"], "getAppState"],
      [["log-start", "--bundle-id", "com.example.app"], "startEventLog"],
      [["log-stop"], "stopEventLog"],
      [["log"], "getEventLog"],
      [["proof-bundle"], "captureProofBundle"],
    ];
    for (const [command, action] of cases) {
      const plan = iosSimActionArgs(["ios-sim", ...command]);
      expect(plan.domain).toBe("ios_simulator");
      expect(plan.action).toBe(action);
    }

    const accessibility = iosSimActionArgs([
      "ios-sim",
      "a11y",
      "reduce-motion",
      "off",
    ]);
    expect(accessibility.args).toMatchObject({
      option: "reduce-motion",
      enabled: false,
    });

    const eventLog = iosSimActionArgs([
      "ios-sim",
      "logs",
      "--since",
      "412",
      "--limit",
      "50",
    ]);
    expect(eventLog.args).toMatchObject({ sinceId: 412, limit: 50 });
    expect(() =>
      buildCliPlan(["ios-sim", "log", "--limit", "many"]),
    ).toThrow(/--limit must be a number/);

    const bundle = iosSimActionArgs([
      "ios-sim",
      "proof-bundle",
      "--out",
      "proof-dir",
      "--caption",
      "Signup succeeds",
      "--no-elements",
      "--log-rows",
      "200",
    ]);
    expect(bundle.args).toMatchObject({
      outDir: "proof-dir",
      caption: "Signup succeeds",
      includeElements: false,
      logRowLimit: 200,
    });

    const closed = iosSimActionArgs([
      "ios-sim",
      "close-sim",
      "--shutdown",
      "--force",
    ]);
    expect(closed.args).toMatchObject({ shutdownDevice: true, force: true });

    // `getDeviceSession` reports the one tracked session and takes no
    // arguments, so a forwarded `--device` would invent a filter the service
    // does not honour.
    const deviceSession = iosSimActionArgs([
      "ios-sim",
      "device-session",
      "--device",
      "AAA-BBB",
    ]);
    expect(deviceSession.action).toBe("getDeviceSession");
    expect(deviceSession.args).not.toHaveProperty("deviceUdid");
  });

  it("ios-sim inspect requires both coordinates and forwards them", () => {
    expect(() => buildCliPlan(["ios-sim", "inspect"])).toThrow(/--x|--y/);
    const plan = buildCliPlan([
      "ios-sim",
      "inspect",
      "--x",
      "120",
      "--y",
      "420",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "ios_simulator",
        action: "inspectPoint",
        args: { x: 120, y: 420 },
      },
    });
  });

  it("ios-sim preview commands map to Xcode preview actions", () => {
    const status = buildCliPlan([
      "ios-sim",
      "preview-status",
      "--source",
      "Views/HomeView.swift",
      "--line",
      "42",
    ]);
    expect(status.kind).toBe("execute");
    if (status.kind !== "execute") return;
    expect(status.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "ios_simulator",
        action: "getPreviewCapability",
        args: { sourceFile: "Views/HomeView.swift", sourceLine: 42 },
      },
    });

    const list = buildCliPlan([
      "ios-sim",
      "previews",
      "--source",
      "Views/HomeView.swift",
    ]);
    expect(list.kind).toBe("execute");
    if (list.kind !== "execute") return;
    expect(list.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "ios_simulator",
        action: "listPreviewTargets",
        args: { sourceFile: "Views/HomeView.swift" },
      },
    });

    const open = buildCliPlan([
      "ios-sim",
      "preview-open",
      "--project-root",
      "/tmp/app",
    ]);
    expect(open.kind).toBe("execute");
    if (open.kind !== "execute") return;
    expect(open.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "ios_simulator",
        action: "openPreviewWorkspace",
        args: { projectRoot: path.resolve("/tmp/app") },
      },
    });
  });

  it("ios-sim preview-match resolves the best preview target from source and element context", () => {
    const plan = expectExecutePlan(buildCliPlan([
      "ios-sim",
      "preview-match",
      "--source",
      "Views/HomeView.swift",
      "--line",
      "44",
      "--label",
      "Settings",
      "--component-id",
      "settings-row",
      "--project-root",
      "/tmp/app",
    ]));
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "ios_simulator",
        action: "resolvePreviewMatch",
        args: {
          projectRoot: path.resolve("/tmp/app"),
          sourceFile: "Views/HomeView.swift",
          sourceLine: 44,
          elementLabel: "Settings",
          componentId: "settings-row",
        },
      },
    });
  });

  it("ios-sim preview-ensure opens or checks the Preview Lab workspace", () => {
    const plan = expectExecutePlan(buildCliPlan([
      "ios-sim",
      "preview-ensure",
      "--source",
      "Views/HomeView.swift",
      "--line",
      "12",
      "--no-open",
      "--timeout-ms",
      "5000",
    ]));
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "ios_simulator",
        action: "ensurePreviewWorkspace",
        args: {
          sourceFile: "Views/HomeView.swift",
          sourceLine: 12,
          openIfNeeded: false,
          timeoutMs: 5000,
        },
      },
    });
  });

  it("formats preview-match and preview-ensure text as Preview Lab output", () => {
    const matchPlan = expectExecutePlan(buildCliPlan(["ios-sim", "preview-match", "--source", "Views/HomeView.swift"]));
    const ensurePlan = expectExecutePlan(buildCliPlan(["ios-sim", "preview-ensure"]));
    const currentPlan = expectExecutePlan(buildCliPlan(["ios-sim", "preview-current"]));
    expect(inferFormatter(matchPlan)).toBe("ios-sim-preview");
    expect(inferFormatter(ensurePlan)).toBe("ios-sim-preview");
    expect(inferFormatter(currentPlan)).toBe("ios-sim-preview");

    const output = formatOutput({
      status: "missing-preview",
      confidence: "none",
      target: null,
      selectedSourceFile: "apps/ios/ADE/Views/HomeView.swift",
      selectedSourceLine: 42,
      suggestedSourceFile: "apps/ios/ADE/Views/HomePreviews.swift",
      suggestedSourceFilePath: "apps/ios/ADE/Views/HomePreviews.swift",
      suggestedTitle: "Home Preview",
      reason: "No #Preview was found near HomeView.swift.",
    }, {
      text: true,
      pretty: false,
    } as any, "ios-sim-preview");
    expect(output).toContain("DAEX iOS Preview match");
    expect(output).toMatch(/status\s+missing-preview/);
    expect(output).toMatch(/suggested file\s+apps\/ios\/ADE\/Views\/HomePreviews\.swift/);

    const currentOutput = formatOutput({
      ok: false,
      match: {
        status: "no-context",
        confidence: "none",
        target: null,
        selectedSourceFile: null,
        selectedSourceLine: null,
        reason: "Select a source-backed simulator element first.",
      },
      target: null,
      render: null,
      error: "Select a source-backed simulator element first.",
    }, {
      text: true,
      pretty: false,
    } as any, "ios-sim-preview");
    expect(currentOutput).toContain("DAEX iOS Preview current");
    expect(currentOutput).toMatch(/status\s+no-context/);
  });

  it("ios-sim preview-current renders the currently selected simulator preview", () => {
    const plan = expectExecutePlan(buildCliPlan([
      "ios-sim",
      "preview-current",
      "--source",
      "Views/HomeView.swift",
      "--line",
      "44",
      "--label",
      "Settings",
      "--component-id",
      "settings-row",
      "--tab",
      "tab-1",
      "--timeout",
      "30",
      "--project-root",
      "/tmp/app",
    ]));
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "ios_simulator",
        action: "renderCurrentPreview",
        args: {
          projectRoot: path.resolve("/tmp/app"),
          sourceFile: "Views/HomeView.swift",
          sourceLine: 44,
          elementLabel: "Settings",
          componentId: "settings-row",
          tabIdentifier: "tab-1",
          timeoutSec: 30,
        },
      },
    });
  });

  it("ios-sim preview-render requires a source file and forwards render options", () => {
    expect(() => buildCliPlan(["ios-sim", "preview-render"])).toThrow(
      /sourceFilePath/,
    );

    const plan = buildCliPlan([
      "ios-sim",
      "preview-render",
      "--source",
      "Views/HomeView.swift",
      "--index",
      "2",
      "--tab",
      "tab-1",
      "--timeout",
      "30",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "ios_simulator",
        action: "renderPreview",
        args: {
          sourceFilePath: "Views/HomeView.swift",
          previewDefinitionIndexInFile: 2,
          tabIdentifier: "tab-1",
          timeoutSec: 30,
        },
      },
    });
  });

  it("ios-sim shutdown forwards --force to the shutdown action", () => {
    const plain = buildCliPlan(["ios-sim", "shutdown"]);
    expect(plain.kind).toBe("execute");
    if (plain.kind !== "execute") return;
    expect(plain.steps[0]?.params).toMatchObject({
      arguments: { domain: "ios_simulator", action: "shutdown" },
    });
    expect((plain.steps[0]?.params as any).arguments.args.force ?? false).toBe(
      false,
    );

    const forced = buildCliPlan(["ios-sim", "shutdown", "--force"]);
    expect(forced.kind).toBe("execute");
    if (forced.kind !== "execute") return;
    expect(forced.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "ios_simulator",
        action: "shutdown",
        args: { force: true },
      },
    });
  });

  it("keeps shell --command when an argument terminator has no trailing tokens", () => {
    const plan = buildCliPlan([
      "shell",
      "start",
      "--lane",
      "lane-1",
      "--command",
      "npm test",
      "--",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "pty",
        action: "create",
        args: {
          startupCommand: "npm test",
        },
      },
    });
  });

  it("keeps start-cli --message when an argument terminator has no trailing tokens", () => {
    const plan = buildCliPlan([
      "shell",
      "start-cli",
      "codex",
      "--lane",
      "lane-1",
      "--model",
      "openai/gpt-5.6-sol",
      "--message",
      "hello",
      "--",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toMatchObject({
      name: "start_cli_session",
      arguments: {
        provider: "codex",
        initialInput: "hello",
      },
    });
  });

  it("ios-sim type accepts clear text payload aliases without shadowing output --text", () => {
    const withValue = buildCliPlan([
      "ios-sim",
      "type",
      "--value",
      "hello",
      "--text",
    ]);
    expect(withValue.kind).toBe("execute");
    if (withValue.kind !== "execute") return;
    expect(withValue.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "ios_simulator",
        action: "typeText",
        args: { text: "hello" },
      },
    });

    const withPositional = buildCliPlan([
      "ios-sim",
      "type",
      "hello world",
      "--text",
    ]);
    expect(withPositional.kind).toBe("execute");
    if (withPositional.kind !== "execute") return;
    expect(withPositional.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "ios_simulator",
        action: "typeText",
        args: { text: "hello world" },
      },
    });
  });

  it("apple type --submit presses Return after the text, and apple key presses one key", () => {
    // The owner's 2026-09-23 run: an agent typed a search and had no way to
    // press Return, so it tapped the screen and then used a search URL.
    const submit = buildCliPlan(["apple", "type", "google", "--submit", "--text"]);
    expect(submit.kind).toBe("execute");
    if (submit.kind !== "execute") return;
    expect(submit.steps[0]?.params).toMatchObject({
      arguments: { domain: "ios_simulator", action: "typeText", args: { text: "google\n" } },
    });

    const enter = buildCliPlan(["apple", "key", "Return", "--text"]);
    expect(enter.kind).toBe("execute");
    if (enter.kind !== "execute") return;
    // A real key press now, not a typed character: the helper sends key-down
    // and key-up, so arrows, escape and ⌘-shortcuts work.
    expect(enter.steps[0]?.params).toMatchObject({
      arguments: { domain: "ios_simulator", action: "pressKey", args: { key: "return" } },
    });

    const tab = buildCliPlan(["apple", "key", "tab"]);
    if (tab.kind !== "execute") throw new Error("expected an execute plan");
    expect(tab.steps[0]?.params).toMatchObject({ arguments: { args: { key: "tab" } } });

    const commandRight = buildCliPlan(["apple", "key", "right", "--cmd"]);
    if (commandRight.kind !== "execute") throw new Error("expected an execute plan");
    expect(commandRight.steps[0]?.params).toMatchObject({
      arguments: { action: "pressKey", args: { key: "right", modifiers: ["cmd"] } },
    });

    // Regression: `--device <udid>` before the key name was read as the key.
    const onDevice = buildCliPlan(["apple", "key", "--device", "ABC-123", "return"]);
    if (onDevice.kind !== "execute") throw new Error("expected an execute plan");
    expect(onDevice.steps[0]?.params).toMatchObject({
      arguments: { action: "pressKey", args: { deviceUdid: "ABC-123", key: "return" } },
    });

    expect(() => buildCliPlan(["apple", "key", "nonsense"])).toThrow(/Valid keys: return, enter/);
  });

  it("attaches shell starts to the active ADE chat session from the environment", () => {
    const previous = process.env.ADE_CHAT_SESSION_ID;
    try {
      process.env.ADE_CHAT_SESSION_ID = "chat-env-1";
      const plan = buildCliPlan([
        "shell",
        "start",
        "--lane",
        "lane-1",
        "--command",
        "npm test",
      ]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") return;
      expect(plan.steps[0]?.params).toMatchObject({
        arguments: {
          domain: "pty",
          action: "create",
          args: {
            laneId: "lane-1",
            chatSessionId: "chat-env-1",
            startupCommand: "npm test",
          },
        },
      });
    } finally {
      if (previous === undefined) delete process.env.ADE_CHAT_SESSION_ID;
      else process.env.ADE_CHAT_SESSION_ID = previous;
    }
  });

  it("lets an explicit shell chat session override the environment", () => {
    const previous = process.env.ADE_CHAT_SESSION_ID;
    try {
      process.env.ADE_CHAT_SESSION_ID = "chat-env-1";
      const plan = buildCliPlan([
        "shell",
        "start",
        "--lane",
        "lane-1",
        "--chat-session",
        "chat-explicit-1",
        "--command",
        "npm test",
      ]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") return;
      expect(plan.steps[0]?.params).toMatchObject({
        arguments: {
          domain: "pty",
          action: "create",
          args: {
            chatSessionId: "chat-explicit-1",
          },
        },
      });
    } finally {
      if (previous === undefined) delete process.env.ADE_CHAT_SESSION_ID;
      else process.env.ADE_CHAT_SESSION_ID = previous;
    }
  });

  it("ignores a blank ADE chat session environment value for shell starts", () => {
    const previous = process.env.ADE_CHAT_SESSION_ID;
    try {
      process.env.ADE_CHAT_SESSION_ID = "   ";
      const plan = buildCliPlan([
        "shell",
        "start",
        "--lane",
        "lane-1",
        "--command",
        "npm test",
      ]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") return;
      expect(plan.steps[0]?.params).toMatchObject({
        arguments: {
          domain: "pty",
          action: "create",
          args: expect.not.objectContaining({
            chatSessionId: expect.anything(),
          }),
        },
      });
    } finally {
      if (previous === undefined) delete process.env.ADE_CHAT_SESSION_ID;
      else process.env.ADE_CHAT_SESSION_ID = previous;
    }
  });

  it("`ios` and `simulator` are accepted as aliases for `ios-sim`", () => {
    for (const alias of ["ios", "simulator"]) {
      const plan = buildCliPlan([alias, "devices"]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") continue;
      expect(plan.steps[0]?.params).toMatchObject({
        arguments: { domain: "ios_simulator", action: "listDevices" },
      });
    }
  });

  it("`apple` is the canonical command group and maps the same RPC methods as ios-sim", () => {
    const status = buildCliPlan(["apple", "status"]);
    expect(status.kind).toBe("execute");
    if (status.kind !== "execute") return;
    expect(status.steps[0]?.params).toMatchObject({
      arguments: { domain: "ios_simulator", action: "getStatus" },
    });

    const launch = buildCliPlan(["apple", "launch", "--target", "app"]);
    expect(launch.kind).toBe("execute");
    if (launch.kind !== "execute") return;
    expect(launch.steps[0]?.params).toMatchObject({
      arguments: { domain: "ios_simulator", action: "launch" },
    });
  });

  it("apple device, record, and frame verbs call the new iosSimulator RPC methods", () => {
    const created = iosSimActionArgs([
      "apple",
      "device-create",
      "--from",
      "iPhone 17",
      "--name",
      "iPhone 17 — lane-a",
    ]);
    expect(created).toMatchObject({
      domain: "ios_simulator",
      action: "deviceCreate",
      args: { from: "iPhone 17", name: "iPhone 17 — lane-a" },
    });

    const attached = iosSimActionArgs([
      "apple",
      "device-attach",
      "--simulator",
      "AAA-BBB",
    ]);
    expect(attached).toMatchObject({
      domain: "ios_simulator",
      action: "deviceAttach",
      args: { simulator: "AAA-BBB" },
    });
    expect(() => iosSimActionArgs(["apple", "device-attach"])).toThrow(/requires --simulator/);

    const listed = iosSimActionArgs(["apple", "device-list", "--installed"]);
    expect(listed).toMatchObject({
      action: "deviceList",
      args: { installed: true },
    });

    // `start` is the boot contract: attach-or-create, boot, bootstatus, stream.
    const startedAttached = iosSimActionArgs(["apple", "start", "--udid", "AAA-BBB", "--lane", "lane-a"]);
    expect(startedAttached).toMatchObject({
      action: "deviceStart",
      args: { udid: "AAA-BBB", laneId: "lane-a" },
    });
    expect((startedAttached as { args: Record<string, unknown> }).args).not.toHaveProperty("create");
    const startedCloned = iosSimActionArgs(["apple", "start", "--create", "SRC-1"]);
    expect(startedCloned).toMatchObject({
      action: "deviceStart",
      args: { create: { sourceUdid: "SRC-1" } },
    });
    const startedOwned = iosSimActionArgs(["apple", "start"]);
    expect(startedOwned).toMatchObject({ action: "deviceStart" });
    expect((startedOwned as { args: Record<string, unknown> }).args).not.toHaveProperty("udid");
    expect(() => buildCliPlan(["apple", "start", "--udid", "A", "--create", "B"])).toThrow(/not both/);

    const cleanup = iosSimActionArgs(["apple", "device-cleanup", "--power-off-idle", "--lane", "lane-a"]);
    expect(cleanup).toMatchObject({
      action: "deviceCleanup",
      args: { laneId: "lane-a", powerOffIdle: true },
    });

    const tests = iosSimActionArgs([
      "apple", "test", "--scheme", "ADE", "--only", "ADETests/SyncTests", "--only", "ADETests/AuthTests",
    ]);
    expect(tests).toMatchObject({
      action: "runTests",
      args: { scheme: "ADE", onlyTesting: ["ADETests/SyncTests", "ADETests/AuthTests"] },
    });

    const deleted = iosSimActionArgs(["apple", "device-delete", "--force"]);
    expect(deleted).toMatchObject({
      action: "deviceDelete",
      args: { force: true },
    });
    expect(
      iosSimActionArgs(["apple", "device-delete", "--chat-session", "chat-a", "--ignore-ownership"]),
    ).toMatchObject({
      action: "deviceDelete",
      args: { chatSessionId: "chat-a", ignoreOwnership: true },
    });
    // `device-detach` is an agent verb: the lane gives up its device and the
    // simulator stays installed. It carries the caller's chat for the owner check.
    expect(
      iosSimActionArgs(["apple", "device-detach", "--lane", "lane-a", "--chat-session", "chat-a", "--force"]),
    ).toMatchObject({
      action: "deviceDetach",
      args: { laneId: "lane-a", chatSessionId: "chat-a", force: true },
    });
    const detached = iosSimActionArgs(["apple", "detach", "--ignore-ownership"]);
    expect(detached).toMatchObject({ action: "deviceDetach", args: { ignoreOwnership: true } });
    expect((detached as { args: Record<string, unknown> }).args).not.toHaveProperty("force");

    const recordStart = iosSimActionArgs([
      "apple",
      "record-start",
      "--overlays",
      "off",
      "--label",
      "signup",
    ]);
    expect(recordStart).toMatchObject({
      action: "recordStart",
      args: { overlays: false, label: "signup" },
    });
    expect((recordStart as { args: Record<string, unknown> }).args).not.toHaveProperty("keepIdle");
    expect((recordStart as { args: Record<string, unknown> }).args).not.toHaveProperty("maxSeconds");

    const recordStartKeepIdle = iosSimActionArgs([
      "apple",
      "record-start",
      "--keep-idle",
      "--max-seconds",
      "1200",
    ]);
    expect(recordStartKeepIdle).toMatchObject({
      action: "recordStart",
      args: { plain: true, maxSeconds: 1200 },
    });
    expect(() => buildCliPlan(["apple", "record-start", "--max-seconds", "0"])).toThrow(/greater than 0/);
    expect(() => buildCliPlan(["apple", "record-start", "--max-seconds", "soon"])).toThrow(/must be a number/);

    const recordStop = iosSimActionArgs(["apple", "record-stop", "--discard"]);
    expect(recordStop).toMatchObject({
      action: "recordStop",
      args: { discard: true },
    });

    /*
     * regression: every record verb must give the runtime SOMETHING to place
     * the caller by — a lane id, or the caller's root when there is no lane id.
     *
     * Recordings were the one capture path that sent neither, so a caller with
     * no `ADE_LANE_ID` (every OpenCode agent, whose shared `opencode serve`
     * cannot carry a per-chat environment) left `resolveRuntime` with nothing
     * but its last-resort guess. Reproduced live before the fix: `record-start`
     * run from lane 67f0a55d's worktree filed its recording under lane
     * ab829725, the lane that owned the DEVICE.
     *
     * Asserted as "one or the other" rather than "always projectRoot", because
     * a caller that named its lane does not need a path and
     * `iosSimulatorRootArgs` deliberately omits it.
     */
    const placeable = (argv: string[]) => {
      const keys = Object.keys(iosSimActionArgs(argv).args as Record<string, unknown>);
      return keys.includes("laneId") || keys.includes("projectRoot");
    };
    for (const verb of ["record-start", "record-stop", "record-list"]) {
      expect(placeable(["apple", verb]), verb).toBe(true);
    }
    expect(placeable(["apple", "record-delete", "--id", "r1"])).toBe(true);

    const recordList = iosSimActionArgs(["apple", "record-list"]);
    expect(recordList.action).toBe("recordList");

    const recordDelete = iosSimActionArgs([
      "apple",
      "record-delete",
      "--id",
      "rec-1",
    ]);
    expect(recordDelete).toMatchObject({
      action: "recordDelete",
      args: { id: "rec-1" },
    });

    const frame = iosSimActionArgs(["apple", "frame", "--out", "shot.png"]);
    expect(frame).toMatchObject({
      action: "frame",
      args: { outPath: "shot.png" },
    });

    const button = iosSimActionArgs(["apple", "button", "home"]);
    expect(button).toMatchObject({
      action: "pressButton",
      args: { name: "home" },
    });
    const flaggedButton = iosSimActionArgs([
      "apple",
      "button",
      "--name",
      "volume-up",
    ]);
    expect(flaggedButton.args).toMatchObject({ name: "volume-up" });

    const rotated = iosSimActionArgs(["apple", "rotate", "landscape-left"]);
    expect(rotated).toMatchObject({
      action: "rotate",
      args: { orientation: "landscape-left" },
    });

    const aliasButton = iosSimActionArgs(["ios-sim", "button", "lock"]);
    expect(aliasButton).toMatchObject({
      action: "pressButton",
      args: { name: "lock" },
    });

    expect(() => buildCliPlan(["apple", "button", "power"])).toThrow(
      /Valid values: home, lock, volume-up, volume-down, siri, shake/,
    );
    expect(() => buildCliPlan(["apple", "rotate", "upside-down"])).toThrow(
      /Valid values: portrait, portrait-upside-down, landscape-left, landscape-right/,
    );

    const aliasCreate = iosSimActionArgs([
      "ios-sim",
      "device-create",
      "--from",
      "iPhone 17",
    ]);
    expect(aliasCreate).toMatchObject({
      action: "deviceCreate",
      args: { from: "iPhone 17" },
    });
  });

  it("prints one ios-sim deprecation line to stderr per process", async () => {
    resetIosSimAliasDeprecationForTests();
    const stderrWrite = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await runCli(["ios-sim", "--help"]);
      await runCli(["ios-sim", "status", "--help"]);
      await runCli(["apple", "status", "--help"]);
      const lines = stderrWrite.mock.calls
        .map((call) => String(call[0]))
        .filter((text) => text.includes(IOS_SIM_ALIAS_DEPRECATION));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(IOS_SIM_ALIAS_DEPRECATION);
    } finally {
      stderrWrite.mockRestore();
      resetIosSimAliasDeprecationForTests();
    }
  });

  it("app-control status maps to app_control actions", () => {
    const status = buildCliPlan(["app-control", "status"]);
    expect(status.kind).toBe("execute");
    if (status.kind !== "execute") return;
    expect(status.steps[0]?.params).toMatchObject({
      name: "run_ade_action",
      arguments: { domain: "app_control", action: "getStatus" },
    });
  });

  it("app-control launch requires a command and supports aliases", () => {
    const launch = buildCliPlan([
      "app-control",
      "launch",
      "--command",
      "npm run dev",
      "--debug-port",
      "9333",
      "--force",
    ]);
    expect(launch.kind).toBe("execute");
    if (launch.kind !== "execute") return;
    expect(launch.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "launch",
        args: {
          command: "npm run dev",
          debugPort: 9333,
          force: true,
        },
      },
    });

    const command = buildCliPlan(["electron", "launch", "pnpm", "dev"]);
    expect(command.kind).toBe("execute");
    if (command.kind !== "execute") return;
    expect(command.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "launch",
        args: { command: "pnpm dev" },
      },
    });
  });

  it("app-control launch resolves a relative --cwd from the shell's own directory", () => {
    const shellDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-app-control-cwd-"));
    fs.mkdirSync(path.join(shellDir, "counter-app"));
    const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(shellDir);
    try {
      const argsOf = (argv: string[]) => {
        const plan = buildCliPlan(argv);
        if (plan.kind !== "execute") throw new Error("expected an execute plan");
        return (plan.steps[0]?.params as { arguments: { args: Record<string, unknown> } }).arguments.args;
      };
      expect(argsOf(["app-control", "launch", "--command", "npm start", "--cwd", "counter-app"]).cwd)
        .toBe(path.join(shellDir, "counter-app"));
      // A folder that is not here is left for the runtime to resolve.
      expect(argsOf(["app-control", "launch", "--command", "npm start", "--cwd", "apps/web"]).cwd).toBe("apps/web");
    } finally {
      cwdSpy.mockRestore();
      fs.rmSync(shellDir, { recursive: true, force: true });
    }
  });

  it("app-control launch, connect, and claim carry the agent lane claim", () => {
    const previousLane = process.env.ADE_LANE_ID;
    const previousChat = process.env.ADE_CHAT_SESSION_ID;
    try {
      process.env.ADE_LANE_ID = "lane-env-1";
      process.env.ADE_CHAT_SESSION_ID = "chat-env-1";
      const launch = buildCliPlan(["app-control", "launch", "--command", "npm run dev"]);
      expect(launch.kind).toBe("execute");
      if (launch.kind !== "execute") return;
      expect(launch.steps[0]?.params).toMatchObject({
        arguments: {
          domain: "app_control",
          action: "launch",
          args: {
            command: "npm run dev",
            laneId: "lane-env-1",
            chatSessionId: "chat-env-1",
          },
        },
      });

      const connect = buildCliPlan(["app-control", "connect", "--cdp-port", "9222"]);
      expect(connect.kind).toBe("execute");
      if (connect.kind !== "execute") return;
      expect(connect.steps[0]?.params).toMatchObject({
        arguments: {
          domain: "app_control",
          action: "connect",
          args: {
            cdpPort: 9222,
            laneId: "lane-env-1",
            chatSessionId: "chat-env-1",
          },
        },
      });

      const claim = buildCliPlan(["app-control", "claim", "--lane", "lane-explicit"]);
      expect(claim.kind).toBe("execute");
      if (claim.kind !== "execute") return;
      expect(claim.steps[0]?.params).toMatchObject({
        arguments: {
          domain: "app_control",
          action: "claim",
          args: {
            laneId: "lane-explicit",
            chatSessionId: "chat-env-1",
          },
        },
      });
    } finally {
      if (previousLane === undefined) delete process.env.ADE_LANE_ID;
      else process.env.ADE_LANE_ID = previousLane;
      if (previousChat === undefined) delete process.env.ADE_CHAT_SESSION_ID;
      else process.env.ADE_CHAT_SESSION_ID = previousChat;
    }
  });

  it("terminal read and write map to terminal actions", () => {
    const read = buildCliPlan([
      "terminal",
      "read",
      "--chat-session",
      "chat-1",
      "--max-bytes",
      "500",
    ]);
    expect(read.kind).toBe("execute");
    if (read.kind !== "execute") return;
    expect(read.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "terminal",
        action: "read",
        args: { chatSessionId: "chat-1", maxBytes: 500 },
      },
    });

    const readByPty = buildCliPlan([
      "terminal",
      "read",
      "--pty",
      "pty-1",
      "--since",
      "12",
    ]);
    expect(readByPty.kind).toBe("execute");
    if (readByPty.kind !== "execute") return;
    expect(readByPty.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "terminal",
        action: "read",
        args: { ptyId: "pty-1", since: 12 },
      },
    });

    const write = buildCliPlan([
      "terminal",
      "write",
      "--terminal",
      "term-1",
      "--data",
      "y\n",
    ]);
    expect(write.kind).toBe("execute");
    if (write.kind !== "execute") return;
    expect(write.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "terminal",
        action: "write",
        args: { terminalId: "term-1", data: "y\n" },
      },
    });
  });

  it("formats shell start text with the terminal read command", () => {
    const text = formatOutput(
      { sessionId: "session-1", ptyId: "pty-1", pid: 1234 },
      { ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true },
      "pty-create",
    );

    expect(text).toContain("DAEX shell session");
    expect(text).toContain("session-1");
    expect(text).toContain("pty-1");
    expect(text).toContain("daex terminal read --terminal session-1 --text");
  });

  it("app-control logs and terminal write use the active App Control terminal", () => {
    const logs = buildCliPlan(["app-control", "logs", "--max-bytes", "1024"]);
    expect(logs.kind).toBe("execute");
    if (logs.kind !== "execute") return;
    expect(logs.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "readTerminal",
        args: { maxBytes: 1024 },
      },
    });

    const write = buildCliPlan([
      "app-control",
      "terminal",
      "write",
      "--data",
      "y\n",
    ]);
    expect(write.kind).toBe("execute");
    if (write.kind !== "execute") return;
    expect(write.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "writeTerminal",
        args: { data: "y\n" },
      },
    });
  });

  it("app-control connect, select, click, and type map to App Control actions", () => {
    const connect = buildCliPlan([
      "app-control",
      "connect",
      "--cdp-port",
      "9222",
      "--force",
    ]);
    expect(connect.kind).toBe("execute");
    if (connect.kind !== "execute") return;
    expect(connect.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "connect",
        args: { cdpPort: 9222, force: true },
      },
    });

    const positionalConnect = buildCliPlan(["app-control", "connect", "9333"]);
    expect(positionalConnect.kind).toBe("execute");
    if (positionalConnect.kind !== "execute") return;
    expect(positionalConnect.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "connect",
        args: { cdpPort: 9333 },
      },
    });

    const select = buildCliPlan([
      "app-control",
      "select",
      "--x",
      "120",
      "--y",
      "420",
    ]);
    expect(select.kind).toBe("execute");
    if (select.kind !== "execute") return;
    expect(select.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "selectPoint",
        args: { x: 120, y: 420 },
      },
    });

    const click = buildCliPlan(["app", "click", "120", "420"]);
    expect(click.kind).toBe("execute");
    if (click.kind !== "execute") return;
    expect(click.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "agentClick",
        args: { x: 120, y: 420 },
      },
    });

    const type = buildCliPlan([
      "app-control",
      "type",
      "--value",
      "hello",
      "--text",
    ]);
    expect(type.kind).toBe("execute");
    if (type.kind !== "execute") return;
    expect(type.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "agentType",
        args: { text: "hello" },
      },
    });

    const scroll = buildCliPlan([
      "app-control",
      "scroll",
      "--x",
      "120",
      "--y",
      "420",
      "--delta-y",
      "600",
    ]);
    expect(scroll.kind).toBe("execute");
    if (scroll.kind !== "execute") return;
    expect(scroll.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "agentScroll",
        args: { x: 120, y: 420, deltaY: 600 },
      },
    });

    const attachTarget = buildCliPlan([
      "app-control",
      "attach-target",
      "--target",
      "target-1",
    ]);
    expect(attachTarget.kind).toBe("execute");
    if (attachTarget.kind !== "execute") return;
    expect(attachTarget.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "attachToTarget",
        argsList: ["target-1"],
      },
    });
  });

  it("app-control agent actions mirror the browser observe/act contract", () => {
    const observe = buildCliPlan([
      "app-control",
      "observe",
      "--map",
      "--session",
      "session-9",
    ]);
    expect(observe.kind).toBe("execute");
    if (observe.kind !== "execute") return;
    expect(observe.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "observe",
        args: { includeElementMap: true, sessionId: "session-9" },
      },
    });

    const clickByHandle = buildCliPlan([
      "app-control",
      "click",
      "--handle",
      "obs-1:e:4",
      "--fast",
    ]);
    expect(clickByHandle.kind).toBe("execute");
    if (clickByHandle.kind !== "execute") return;
    expect(clickByHandle.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "agentClick",
        args: { handle: "obs-1:e:4", waitAfterMs: 0 },
      },
    });

    const rightClick = buildCliPlan(["app-control", "right-click", "--text-match", "Row"]);
    expect(rightClick.kind).toBe("execute");
    if (rightClick.kind !== "execute") return;
    expect(rightClick.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "agentClick",
        args: { text: "Row", button: "right" },
      },
    });

    const hover = buildCliPlan(["app-control", "hover", "--test-id", "row-3"]);
    expect(hover.kind).toBe("execute");
    if (hover.kind !== "execute") return;
    expect(hover.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "agentHover",
        args: { testId: "row-3" },
      },
    });

    const fill = buildCliPlan([
      "app-control",
      "fill",
      "--selector",
      "#name",
      "--value",
      "Ada",
    ]);
    expect(fill.kind).toBe("execute");
    if (fill.kind !== "execute") return;
    expect(fill.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "agentFill",
        args: { selector: "#name", value: "Ada" },
      },
    });

    const clear = buildCliPlan(["app-control", "clear", "--selector", "#name"]);
    expect(clear.kind).toBe("execute");
    if (clear.kind !== "execute") return;
    expect(clear.steps[0]?.params).toMatchObject({
      arguments: { domain: "app_control", action: "agentClear", args: { selector: "#name" } },
    });

    const press = buildCliPlan(["app-control", "press", "--key", "Enter"]);
    expect(press.kind).toBe("execute");
    if (press.kind !== "execute") return;
    expect(press.steps[0]?.params).toMatchObject({
      arguments: { domain: "app_control", action: "agentPress", args: { key: "Enter" } },
    });

    const wait = buildCliPlan([
      "app-control",
      "wait",
      "--text-match",
      "Saved",
      "--timeout-ms",
      "8000",
    ]);
    expect(wait.kind).toBe("execute");
    if (wait.kind !== "execute") return;
    expect(wait.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "agentWait",
        args: { text: "Saved", timeoutMs: 8000 },
      },
    });

    const trace = buildCliPlan(["app-control", "trace", "--limit", "5"]);
    expect(trace.kind).toBe("execute");
    if (trace.kind !== "execute") return;
    expect(trace.steps[0]?.params).toMatchObject({
      arguments: { domain: "app_control", action: "getTrace", args: { limit: 5 } },
    });

    const windows = buildCliPlan(["app-control", "windows"]);
    expect(windows.kind).toBe("execute");
    if (windows.kind !== "execute") return;
    expect(windows.steps[0]?.params).toMatchObject({
      arguments: { domain: "app_control", action: "windows" },
    });

    const switchWindow = buildCliPlan([
      "app-control",
      "switch-window",
      "--target",
      "target-2",
    ]);
    expect(switchWindow.kind).toBe("execute");
    if (switchWindow.kind !== "execute") return;
    expect(switchWindow.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "switchWindow",
        args: { targetId: "target-2" },
      },
    });

    const drivers = buildCliPlan(["app-control", "drivers"]);
    expect(drivers.kind).toBe("execute");
    if (drivers.kind !== "execute") return;
    expect(drivers.steps[0]?.params).toMatchObject({
      arguments: { domain: "app_control", action: "listDrivers" },
    });

    expect(() => buildCliPlan(["app-control", "fill", "--value", "Ada"])).toThrow(
      /requires --selector/,
    );
    expect(() => buildCliPlan(["app-control", "wait"])).toThrow(/requires --selector/);
  });

  it("app-control proof files the still through app_control.captureProof", () => {
    const plan = buildCliPlan([
      "app-control",
      "proof",
      "--caption",
      "Settings saved",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.proofFiling).toEqual({ command: "app-control proof", verify: true });
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "app_control",
        action: "captureProof",
        args: { caption: "Settings saved" },
      },
    });
  });

  it("browser handoff raises the same hand `chat ask` does, then blocks on hand back", () => withEnv({
    ADE_LANE_ID: undefined,
    ADE_CHAT_SESSION_ID: undefined,
  }, () => {
    const stepArgs = (
      plan: ReturnType<typeof buildCliPlan>,
      index: number,
    ): { domain?: string; action?: string; args?: Record<string, unknown> } => {
      if (plan.kind !== "execute") throw new Error("expected execute plan");
      const params = plan.steps[index]?.params as
        | { arguments?: { domain?: string; action?: string; args?: Record<string, unknown> } }
        | undefined;
      return params?.arguments ?? {};
    };

    const plan = buildCliPlan([
      "browser", "handoff", "--tab", "tab-1", "--reason", "sign in to staging",
    ]);
    if (plan.kind !== "execute") throw new Error("expected execute plan");
    expect(plan.steps).toHaveLength(3);
    expect(stepArgs(plan, 0)).toMatchObject({
      domain: "built_in_browser",
      action: "startHandoff",
      args: { tabId: "tab-1", reason: "sign in to staging", timeoutMs: 900_000 },
    });
    // The hand-raise is the SAME action `ade chat ask` issues, so the Work row
    // and the phone push come from one path, not two.
    expect(stepArgs(plan, 1)).toMatchObject({
      domain: "session",
      action: "requestSessionAttention",
      args: {
        message: "Sign in for me: sign in to staging",
        alertTitle: "Sign in for me",
        alertBody: "sign in to staging",
      },
    });
    expect(stepArgs(plan, 2)).toMatchObject({
      domain: "built_in_browser",
      action: "waitForHandoff",
      args: { tabId: "tab-1" },
    });
    // The transport must outlive the wait it is there to perform.
    expect(plan.minTimeoutMs).toBeGreaterThan(900_000);

    const bounded = buildCliPlan([
      "browser", "handoff", "--browser-session", "bs-1", "--timeout", "5m", "--reason", "solve the CAPTCHA",
    ]);
    expect(stepArgs(bounded, 0).args).toMatchObject({ sessionId: "bs-1", timeoutMs: 300_000 });

    const noWait = buildCliPlan(["browser", "handoff", "--tab", "tab-1", "--no-wait", "--reason", "corp SSO"]);
    if (noWait.kind !== "execute") throw new Error("expected execute plan");
    expect(noWait.steps).toHaveLength(2);
    expect(noWait.minTimeoutMs).toBeUndefined();

    // Free text works without quoting, and a reasonless handoff is refused.
    expect(stepArgs(buildCliPlan(["browser", "handoff", "--tab", "tab-1", "sign", "in"]), 0).args)
      .toMatchObject({ reason: "sign in" });
    expect(() => buildCliPlan(["browser", "handoff", "--tab", "tab-1"])).toThrow(/reason/);
  }));

  it("browser capability commands map to the new built-in browser actions", () => withEnv({
    ADE_LANE_ID: undefined,
    ADE_CHAT_SESSION_ID: undefined,
  }, () => {
    const firstStepArgs = (argv: string[], domain = "built_in_browser"): Record<string, unknown> => {
      const plan = buildCliPlan(argv);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") throw new Error("expected execute plan");
      const params = plan.steps[0]?.params as
        | { arguments?: { domain?: string; action?: string; args?: Record<string, unknown> } }
        | undefined;
      expect(params?.arguments?.domain).toBe(domain);
      return {
        action: params?.arguments?.action,
        ...(params?.arguments?.args ?? {}),
      };
    };

    expect(firstStepArgs(["browser", "emulate", "--tab", "tab-1", "--device", "iphone-17-pro"]))
      .toMatchObject({ action: "setEmulation", tabId: "tab-1", preset: "iphone-17-pro" });
    expect(firstStepArgs(["browser", "emulate", "--tab", "tab-1", "--width", "1024", "--height", "768", "--scale", "2", "--mobile"]))
      .toMatchObject({ action: "setEmulation", width: 1024, height: 768, deviceScaleFactor: 2, mobile: true });
    expect(firstStepArgs(["browser", "emulate", "--tab", "tab-1", "--off"]))
      .toMatchObject({ action: "setEmulation", preset: null });
    expect(() => buildCliPlan(["browser", "emulate", "--tab", "tab-1"]))
      .toThrow(/--device <preset>, --width\/--height, or --off/);

    expect(firstStepArgs(["browser", "zoom", "--tab", "tab-1", "--factor", "1.25"]))
      .toMatchObject({ action: "setZoom", tabId: "tab-1", factor: 1.25 });
    expect(firstStepArgs(["browser", "zoom", "--tab", "tab-1", "--reset"]))
      .toMatchObject({ action: "setZoom", reset: true });
    expect(() => buildCliPlan(["browser", "zoom", "--tab", "tab-1"]))
      .toThrow(/--factor <n> or --reset/);

    expect(firstStepArgs(["browser", "find", "--tab", "tab-1", "checkout flow"]))
      .toMatchObject({ action: "findInPage", tabId: "tab-1", text: "checkout flow" });
    expect(firstStepArgs(["browser", "find", "--tab", "tab-1", "--match-case", "--backward", "x"]))
      .toMatchObject({ action: "findInPage", matchCase: true, forward: false });
    expect(firstStepArgs(["browser", "find-stop", "--tab", "tab-1"]))
      .toMatchObject({ action: "stopFindInPage", tabId: "tab-1" });

    expect(firstStepArgs(["browser", "devtools", "--tab", "tab-1", "--mode", "bottom"]))
      .toMatchObject({ action: "setDevTools", tabId: "tab-1", open: true, mode: "bottom" });
    expect(firstStepArgs(["browser", "devtools", "--tab", "tab-1", "--close"]))
      .toMatchObject({ action: "setDevTools", open: false });

    expect(firstStepArgs(["browser", "network", "on", "--tab", "tab-1"]))
      .toMatchObject({ action: "setNetworkLogging", tabId: "tab-1", enabled: true });
    expect(firstStepArgs(["browser", "network", "off", "--tab", "tab-1"]))
      .toMatchObject({ action: "setNetworkLogging", enabled: false });
    expect(firstStepArgs(["browser", "network", "--tab", "tab-1", "--failed", "--limit", "20"]))
      .toMatchObject({ action: "getNetworkLog", failedOnly: true, limit: 20 });
    expect(firstStepArgs(["browser", "network", "--tab", "tab-1", "--all"]))
      .toMatchObject({ action: "getNetworkLog" });
    expect(firstStepArgs(["browser", "har", "--tab", "tab-1"]))
      .toMatchObject({ action: "exportHar", tabId: "tab-1" });

    expect(firstStepArgs(["browser", "hover", "--tab", "tab-1", "--selector", ".menu"]))
      .toMatchObject({ action: "hover", tabId: "tab-1", selector: ".menu" });
    expect(() => buildCliPlan(["browser", "hover", "--tab", "tab-1"]))
      .toThrow(/--x\/--y, --selector/);

    expect(firstStepArgs([
      "browser", "drag", "--tab", "tab-1",
      "--handle", "obs-1:e:2", "--to-selector", ".dropzone", "--steps", "12", "--fast",
    ])).toMatchObject({
      action: "drag",
      handle: "obs-1:e:2",
      toSelector: ".dropzone",
      steps: 12,
      waitAfterMs: 0,
    });
    expect(() => buildCliPlan(["browser", "drag", "--tab", "tab-1", "--selector", ".a"]))
      .toThrow(/requires a destination/);

    expect(firstStepArgs([
      "browser", "select-option", "--tab", "tab-1", "--selector", "select#plan", "--value", "pro",
    ])).toMatchObject({ action: "selectOption", selector: "select#plan", value: "pro" });
    expect(() => buildCliPlan(["browser", "select-option", "--tab", "tab-1", "--selector", "select#plan"]))
      .toThrow(/--value, --label, or --index/);

    expect(firstStepArgs([
      "browser", "upload", "--tab", "tab-1", "--selector", "input[type=file]", "--file", "/tmp/a.png",
    ])).toMatchObject({ action: "uploadFile", paths: ["/tmp/a.png"] });
    expect(() => buildCliPlan(["browser", "upload", "--tab", "tab-1", "--selector", "input"]))
      .toThrow(/at least one file path/);

    // Every acting subcommand carries the tab target through, and the key is
    // read as a standalone positional so a session id can never be sent as one.
    expect(firstStepArgs(["browser", "key", "--browser-session", "sess-1", "Enter"]))
      .toMatchObject({ action: "dispatchKey", sessionId: "sess-1", key: "Enter" });
    expect(firstStepArgs(["browser", "key", "--tab", "tab-1", "Enter"]))
      .toMatchObject({ action: "dispatchKey", tabId: "tab-1", key: "Enter" });
    expect(firstStepArgs([
      "browser", "drag", "--browser-session", "sess-1", "--selector", ".a", "--to-selector", ".b",
    ])).toMatchObject({ action: "drag", sessionId: "sess-1", selector: ".a", toSelector: ".b" });
    expect(firstStepArgs([
      "browser", "upload", "--browser-session", "sess-1", "--selector", "input", "--file", "/tmp/a.png",
    ])).toMatchObject({ action: "uploadFile", sessionId: "sess-1", paths: ["/tmp/a.png"] });
    expect(firstStepArgs([
      "browser", "select-option", "--browser-session", "sess-1", "--selector", "s", "--value", "pro",
    ])).toMatchObject({ action: "selectOption", sessionId: "sess-1", value: "pro" });
    expect(firstStepArgs([
      "browser", "select-option", "--tab", "tab-1", "--selector", "s", "pro",
    ])).toMatchObject({ action: "selectOption", tabId: "tab-1", value: "pro" });
    // A flag this branch does not read must not be joined INTO the URL.
    expect(firstStepArgs(["browser", "open", "--browser-session", "sess-1", "https://x.test"]))
      .toMatchObject({ action: "navigate", url: "https://x.test" });

    expect(firstStepArgs([
      "browser", "record", "start", "--tab", "tab-1", "--fps", "60", "--caption", "Checkout",
    ])).toMatchObject({ action: "startRecording", tabId: "tab-1", fps: 60, caption: "Checkout" });
    const recordStop = buildCliPlan(["browser", "record", "stop", "--tab", "tab-1"]);
    expect(recordStop.kind).toBe("execute");
    if (recordStop.kind !== "execute") return;
    expect(recordStop.steps[0]?.params).toMatchObject({
      arguments: { domain: "built_in_browser", action: "stopRecording", args: { tabId: "tab-1" } },
    });
    // The proof step only ingests when `record start` was given a caption.
    const proofStep = recordStop.steps[1];
    expect(typeof proofStep?.params).toBe("function");
    const withoutCaption = (proofStep!.params as (values: Record<string, unknown>) => {
      arguments: { inputs: unknown[] };
    })({ result: { domain: "built_in_browser", action: "stopRecording", result: { caption: null, path: "/tmp/a.webm" } } });
    expect(withoutCaption.arguments.inputs).toEqual([]);
    const withCaption = (proofStep!.params as (values: Record<string, unknown>) => {
      arguments: { inputs: Array<Record<string, unknown>> };
    })({ result: { domain: "built_in_browser", action: "stopRecording", result: { caption: "Checkout", path: "/tmp/a.webm" } } });
    expect(withCaption.arguments.inputs).toEqual([
      expect.objectContaining({ kind: "video_recording", path: "/tmp/a.webm", description: "Checkout" }),
    ]);

    expect(() => buildCliPlan(["browser", "record", "pause", "--tab", "tab-1"]))
      .toThrow(/Unknown browser record command/);

    // No chat runs its own page JavaScript: every spelling an agent reaches
    // for is a usage error that points at snapshot + actions, not an unknown
    // runtime action.
    for (const sub of ["eval", "evaluate", "exec", "js"]) {
      expect(() => buildCliPlan(["browser", sub, "--tab", "tab-1", "document.title"]))
        .toThrow(/does not run page JavaScript[\s\S]*browser snapshot/);
    }

    // Dev servers are the runtime's list, answered with no desktop attached.
    // Scope is never an argument: the daemon pins an agent to its own lane,
    // so the command deliberately sends no target of its own.
    expect(firstStepArgs(["browser", "dev-servers"], "work_tools")).toEqual({ action: "listDevServers" });
    for (const alias of ["dev-server", "devservers", "servers", "localhost"]) {
      expect(firstStepArgs(["browser", alias], "work_tools")).toMatchObject({ action: "listDevServers" });
    }
  }));

  it("work-tools exposes the read side of the Work tools pane and refuses the write", () => withEnv({
    ADE_LANE_ID: undefined,
    ADE_CHAT_SESSION_ID: undefined,
  }, () => {
    const firstStepArgs = (argv: string[]): Record<string, unknown> => {
      const plan = buildCliPlan(argv);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") throw new Error("expected execute plan");
      const params = plan.steps[0]?.params as
        | { arguments?: { domain?: string; action?: string; args?: Record<string, unknown> } }
        | undefined;
      expect(params?.arguments?.domain).toBe("work_tools");
      return {
        action: params?.arguments?.action,
        ...(params?.arguments?.args ?? {}),
      };
    };

    // Bare `work-tools` reads state; a chat-bound agent supplies no lane and the
    // daemon forces its own, so an argument-free call must still be valid.
    expect(firstStepArgs(["work-tools"])).toEqual({ action: "getLaneState" });
    expect(firstStepArgs(["work-tools", "state", "--lane", "lane-1"]))
      .toMatchObject({ action: "getLaneState", laneId: "lane-1" });
    expect(firstStepArgs(["worktools", "status", "--lane", "lane-1"]))
      .toMatchObject({ action: "getLaneState", laneId: "lane-1" });

    const actions = buildCliPlan(["work-tools", "actions"]);
    expect(actions.kind).toBe("execute");
    if (actions.kind !== "execute") return;
    expect(actions.steps[0]?.params).toMatchObject({ arguments: { domain: "work_tools" } });

    // `setActiveTool` is the desktop publishing its own pane state and is denied
    // to agents by adeRpcServer; the CLI says so instead of minting a call that
    // can only fail.
    expect(() => buildCliPlan(["work-tools", "browser"])).toThrow(/read-only/i);
    expect(() => buildCliPlan(["work-tools", "set-active", "--lane", "lane-1"])).toThrow(/read-only/i);
    expect(() => buildCliPlan(["work-tools", "wat"])).toThrow(/Unknown work-tools command/);
  }));

  it("parses ade ui show and ade apple show into one work_tools.show call", () => withEnv({
    ADE_LANE_ID: undefined,
    ADE_CHAT_SESSION_ID: "chat-env",
  }, () => {
    const showArgs = (argv: string[]) => {
      const plan = expectExecutePlan(buildCliPlan(argv));
      expect(plan.label).toBe("ui show");
      expect(plan.formatter).toBe("work-tool-show");
      const params = plan.steps[0]?.params as
        | { arguments?: { domain?: string; action?: string; args?: Record<string, unknown> } }
        | undefined;
      expect(params?.arguments).toMatchObject({ domain: "work_tools", action: "show" });
      return { plan, args: params?.arguments?.args ?? {} };
    };

    // The chat defaults to the agent's own; --session is for a human.
    expect(showArgs(["ui", "show", "apple"]).args).toEqual({ surface: "apple", chatSessionId: "chat-env" });
    expect(showArgs(["ui", "show", "proof", "--session", "chat-2"]).args)
      .toEqual({ surface: "proof", chatSessionId: "chat-2" });
    // Flags before the surface are not read as it.
    expect(showArgs(["ui", "show", "--session", "chat-3", "floating-apple"]).args)
      .toEqual({ surface: "floating-apple", chatSessionId: "chat-3" });
    expect(showArgs(["ui", "show", "--surface", "browser", "--lane", "lane-1"]).args)
      .toEqual({ surface: "browser", chatSessionId: "chat-env", laneId: "lane-1" });
    expect(showArgs(["ui", "show", "floating"]).args.surface).toBe("floating-apple");

    // `apple show` is the same call.
    expect(showArgs(["apple", "show"]).args).toEqual({ surface: "apple", chatSessionId: "chat-env" });
    expect(showArgs(["apple", "show", "--floating"]).args)
      .toEqual({ surface: "floating-apple", chatSessionId: "chat-env" });

    // The Mac Desktop surfaces, and `mac-desktop show` as the same call.
    expect(showArgs(["ui", "show", "mac-desktop"]).args).toEqual({ surface: "mac-desktop", chatSessionId: "chat-env" });
    expect(showArgs(["ui", "show", "floating-mac-desktop"]).args.surface).toBe("floating-mac-desktop");
    expect(showArgs(["ui", "show", "desk"]).args.surface).toBe("mac-desktop");
    expect(showArgs(["mac-desktop", "show", "--lane", "lane-2"]).args)
      .toEqual({ surface: "mac-desktop", chatSessionId: "chat-env", laneId: "lane-2" });
    expect(showArgs(["mac-desktop", "show", "--floating"]).args)
      .toEqual({ surface: "floating-mac-desktop", chatSessionId: "chat-env" });

    // Exit 1 when nothing was shown, so a script cannot read it as success.
    const { plan } = showArgs(["ui", "show", "apple"]);
    expect(plan.exitCodeFromResult?.({ status: "shown" })).toBe(0);
    expect(plan.exitCodeFromResult?.({ result: { status: "held" } })).toBe(0);
    expect(plan.exitCodeFromResult?.({ status: "no_desktop" })).toBe(1);

    expect(() => buildCliPlan(["ui", "show", "terminal"])).toThrow(/needs a surface: apple, floating-apple, browser, proof/);
    expect(() => buildCliPlan(["ui", "show", "constructor"])).toThrow(/needs a surface/);
    expect(() => buildCliPlan(["ui", "wat"])).toThrow(/Unknown ui command/);
    expect(buildCliPlan(["ui"])).toMatchObject({ kind: "help" });
    const help = buildCliPlan(["ui", "--help"]);
    expect(help.kind).toBe("help");
    if (help.kind === "help") {
      expect(help.text).toContain("daex ui show floating-apple");
      expect(help.text).toContain("no_desktop");
    }
    const appleHelp = buildCliPlan(["apple", "show", "--help"]);
    expect(appleHelp.kind).toBe("help");
    if (appleHelp.kind === "help") expect(appleHelp.text).toContain("Apple device: show");

    withEnv({ ADE_CHAT_SESSION_ID: undefined }, () => {
      expect(() => buildCliPlan(["ui", "show", "apple"])).toThrow(/pass --session/);
      // An OpenCode shell has no chat identity: say so and send it to the user.
      expect(() => buildCliPlan(["apple", "show"])).toThrow(/no DAEX chat identity.*Ask the user to open the tool/);
    });
  }));

  it("presses the app switcher as one helper button", () => withEnv({
    ADE_LANE_ID: undefined,
    ADE_CHAT_SESSION_ID: undefined,
  }, () => {
    const plan = expectExecutePlan(buildCliPlan(["apple", "button", "app-switcher"]));
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: { domain: "ios_simulator", action: "pressButton", args: { name: "app-switcher" } },
    });
    const help = buildCliPlan(["apple", "button", "--help"]);
    expect(help.kind).toBe("help");
    if (help.kind === "help") expect(help.text).toContain("app-switcher");
  }));

  it("keeps a flag-shaped value behind `--` literal on every browser branch", () => withEnv({
    ADE_LANE_ID: undefined,
    ADE_CHAT_SESSION_ID: undefined,
  }, () => {
    // The readers run before the positional fallbacks and none of them stops at
    // `--`, so a fenced value that happens to spell a flag used to be eaten as
    // one ("browser open -- --new-tab" threw "requires a URL"). The tail is
    // split once at the top of the browser parser instead.
    const argsOf = (plan: ReturnType<typeof buildCliPlan>): Record<string, unknown> => {
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") throw new Error("expected an execute plan");
      const params = plan.steps[0]?.params as {
        arguments: { args: Record<string, unknown> };
      };
      return params.arguments.args;
    };

    expect(argsOf(buildCliPlan(["browser", "open", "--", "--new-tab"]))).toMatchObject({
      url: "--new-tab",
    });
    expect(argsOf(buildCliPlan(["browser", "open", "--", "--new-tab"])).newTab).toBeUndefined();
    expect(argsOf(buildCliPlan(["browser", "key", "--", "--key"]))).toMatchObject({
      key: "--key",
    });
    expect(
      argsOf(buildCliPlan(["browser", "select-option", "--selector", "x", "--", "--value"])),
    ).toMatchObject({ selector: "x", value: "--value" });
    expect(argsOf(buildCliPlan(["browser", "open", "--", "--url", "https://z.test"]))).toMatchObject({
      url: "--url https://z.test",
    });
    // `fill` reads the same grammar as the rest of the family.
    expect(
      argsOf(buildCliPlan(["browser", "fill", "--selector", "x", "--", "--literal"])),
    ).toMatchObject({ selector: "x", text: "--literal" });
  }));

  it("routes every browser positional through the shared grammar, fenced or not", () => withEnv({
    ADE_LANE_ID: undefined,
    ADE_CHAT_SESSION_ID: undefined,
  }, () => {
    // The `--` tail is spliced out of `args` once, at the top of the parser, so
    // any branch still reading `args.join(" ")` / `args.filter(...)` / a raw
    // `firstPositional` silently lost it (`browser new-tab -- https://x.test`
    // opened a blank tab). Every branch below reads the one collector.
    const planOf = (argv: string[]): { label: string; args: Record<string, unknown>; action: string } => {
      const plan = buildCliPlan(argv);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") throw new Error("expected an execute plan");
      const params = plan.steps[0]?.params as {
        arguments: { action: string; args: Record<string, unknown> };
      };
      return { label: plan.label, action: params.arguments.action, args: params.arguments.args };
    };
    const bothWays = (
      bare: string[],
      fenced: string[],
      action: string,
      expected: Record<string, unknown>,
    ): void => {
      for (const argv of [bare, fenced]) {
        const plan = planOf(argv);
        expect(plan.action, argv.join(" ")).toBe(action);
        expect(plan.args, argv.join(" ")).toMatchObject(expected);
      }
    };

    bothWays(
      ["browser", "new-tab", "https://x.example.test"],
      ["browser", "new-tab", "--", "https://x.example.test"],
      "createTab",
      { url: "https://x.example.test" },
    );
    bothWays(
      ["browser", "find", "hello"],
      ["browser", "find", "--", "hello"],
      "findInPage",
      { text: "hello" },
    );
    bothWays(
      ["browser", "upload", "--selector", "x", "foo.txt"],
      ["browser", "upload", "--selector", "x", "--", "foo.txt"],
      "uploadFile",
      { selector: "x", paths: ["foo.txt"] },
    );
    bothWays(
      ["browser", "session", "end", "s1"],
      ["browser", "session", "end", "--", "s1"],
      "endSession",
      { sessionId: "s1" },
    );
    bothWays(
      ["browser", "switch", "t1"],
      ["browser", "switch", "--", "t1"],
      "switchTab",
      { tabId: "t1" },
    );
    bothWays(
      ["browser", "close", "t1"],
      ["browser", "close", "--", "t1"],
      "closeTab",
      { tabId: "t1" },
    );
    bothWays(
      ["browser", "zoom", "1.5"],
      ["browser", "zoom", "--", "1.5"],
      "setZoom",
      { factor: 1.5 },
    );
    bothWays(
      ["browser", "devtools", "close"],
      ["browser", "devtools", "--", "close"],
      "setDevTools",
      { open: false },
    );
    bothWays(
      ["browser", "network", "on"],
      ["browser", "network", "--", "on"],
      "setNetworkLogging",
      { enabled: true },
    );
    bothWays(
      ["browser", "record", "start"],
      ["browser", "record", "--", "start"],
      "startRecording",
      {},
    );

    // The same grammar means a flag's own value is never mistaken for the mode
    // word or the subcommand: these all used to read the value instead.
    expect(planOf(["browser", "record", "--fps", "30", "start"]).args).toMatchObject({ fps: 30 });
    expect(planOf(["browser", "record", "--frame-rate", "30", "start"]).args).toMatchObject({
      fps: 30,
    });
    expect(planOf(["browser", "devtools", "--mode", "bottom", "close"]).args).toMatchObject({
      open: false,
      mode: "bottom",
    });
    expect(planOf(["browser", "--tab", "t1", "close"]).action).toBe("closeTab");
  }));

  it("lets a value flag carry a literal `--`", () => withEnv({
    ADE_LANE_ID: undefined,
    ADE_CHAT_SESSION_ID: undefined,
  }, () => {
    // A `--` directly after a value-carrying flag is that flag's value, not the
    // terminator; splitting the tail on it made `--value --` throw
    // "--value requires a value."
    const argsOf = (argv: string[]): Record<string, unknown> => {
      const plan = buildCliPlan(argv);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") throw new Error("expected an execute plan");
      const params = plan.steps[0]?.params as {
        arguments: { args: Record<string, unknown> };
      };
      return params.arguments.args;
    };

    expect(argsOf(["browser", "select-option", "--selector", "x", "--value", "--"]))
      .toMatchObject({ selector: "x", value: "--" });
    expect(argsOf(["browser", "fill", "--selector", "x", "--value", "--"]))
      .toMatchObject({ selector: "x", text: "--" });
    expect(argsOf(["browser", "open", "--url", "--"])).toMatchObject({ url: "--" });
    // `find` carries it on `--query`; `--text` stays out of the value-carrier
    // set because it is also the global `ade --text` output switch.
    expect(argsOf(["browser", "find", "--query", "--"])).toMatchObject({ text: "--" });
    expect(argsOf(["browser", "handoff", "--reason", "--"])).toMatchObject({ reason: "--" });
    // A `--` no flag is waiting on still fences the tail off.
    expect(argsOf(["browser", "open", "--new-tab", "--", "--url"])).toMatchObject({
      url: "--url",
      newTab: true,
    });
  }));

  it("browser open --device applies emulation after navigating", () => withEnv({
    ADE_LANE_ID: undefined,
    ADE_CHAT_SESSION_ID: undefined,
  }, () => {
    const plan = buildCliPlan(["browser", "open", "localhost:5173", "--device", "ipad", "--tab", "tab-9"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps).toHaveLength(2);
    expect(plan.steps[0]?.params).toMatchObject({
      arguments: { domain: "built_in_browser", action: "navigate", args: { url: "localhost:5173", tabId: "tab-9" } },
    });
    const emulationParams = plan.steps[1]?.params as (values: Record<string, unknown>) => {
      arguments: { domain: string; action: string; args: Record<string, unknown> };
    };
    expect(typeof emulationParams).toBe("function");
    expect(emulationParams({})).toMatchObject({
      arguments: {
        domain: "built_in_browser",
        action: "setEmulation",
        args: { tabId: "tab-9", preset: "ipad" },
      },
    });

    // Without --tab, emulate the tab the open drove. An agent's open stays in
    // the background, so the active tab is somebody else's.
    const untargeted = buildCliPlan(["browser", "open", "localhost:5173", "--device", "ipad"]);
    if (untargeted.kind !== "execute") throw new Error("expected an execute plan");
    const untargetedParams = untargeted.steps[1]?.params as (values: Record<string, unknown>) => {
      arguments: { args: Record<string, unknown> };
    };
    expect(untargetedParams({ result: { targetTabId: "tab-new", activeTabId: "tab-human" } }).arguments.args)
      .toMatchObject({ tabId: "tab-new", preset: "ipad" });
    expect(untargetedParams({ result: { activeTabId: "tab-human" } }).arguments.args)
      .toMatchObject({ tabId: "tab-human" });
  }));

  // One row per flag-to-arg mapping the browser subcommands own. The subcommand
  // word itself is proven by cliBrowserDispatch.test.ts; these rows pin which
  // flag lands in which daemon arg, and the defaults a bare flag implies.
  it.each<[string[], string, Record<string, unknown>]>([
    [["open", "localhost:5173", "--new-tab"], "navigate", { url: "localhost:5173", newTab: true, openPanel: true }],
    [["open", "localhost:3000/login", "--isolated"], "navigate", { url: "localhost:3000/login", isolated: true }],
    [["open", "localhost:3000/login", "--profile", "viewer"], "navigate", { url: "localhost:3000/login", profile: "viewer" }],
    // A value flag ahead of the subcommand: `viewer` must not be read as one.
    [["--profile", "viewer", "open", "localhost:3000/login"], "navigate", { url: "localhost:3000/login", profile: "viewer" }],
    [["new-tab", "localhost:3000/login", "--profile", "owner"], "createTab", { url: "localhost:3000/login", profile: "owner" }],
    [["panel", "--url", "localhost:5173"], "showPanel", { url: "localhost:5173" }],
    [["authorize", "--tab", "tab-1", "--lease-ttl-ms", "4500"], "requestOriginAccess", { tabId: "tab-1", leaseTtlMs: 4500 }],
    [["open", "https://example.com", "--tab", "tab-1"], "navigate", { url: "https://example.com", tabId: "tab-1", openPanel: true }],
    [["open", "https://example.com", "--no-panel"], "navigate", { url: "https://example.com", openPanel: false }],
    [["open", "https://example.com", "--arg", "openPanel=false"], "navigate", { url: "https://example.com", openPanel: false }],
    [["open", "--arg", "url=https://example.com"], "navigate", { url: "https://example.com", openPanel: true }],
    [["new-tab", "https://example.com", "--background"], "createTab", { url: "https://example.com", activate: false, openPanel: true }],
    [["screenshot", "--tab", "tab-1"], "captureScreenshot", { tabId: "tab-1" }],
    [["reload", "--tab", "tab-1"], "reload", { tabId: "tab-1" }],
    [["click", "--browser-session", "bs-1", "--x", "12", "--y", "24"], "click", { sessionId: "bs-1", x: 12, y: 24 }],
    [["observe", "--tab", "tab-1", "--keep", "3", "--max-elements", "12", "--map", "--no-diagnostics"], "observe", { tabId: "tab-1", keepCount: 3, maxElements: 12, includeElementMap: true, includeDiagnostics: false }],
    [["trace", "--tab", "tab-1", "--limit", "7"], "getTrace", { tabId: "tab-1", limit: 7 }],
    [["session", "start", "--tab", "tab-1", "--lane", "lane-1", "--lease-ttl-ms", "6000"], "startSession", { tabId: "tab-1", laneId: "lane-1", leaseTtlMs: 6000 }],
    [["sessions", "--include-ended"], "listSessions", { includeEnded: true }],
    [["observe", "--browser-session", "bs-1", "--map"], "observe", { sessionId: "bs-1", includeElementMap: true }],
    [["click", "--tab", "tab-1", "--x", "12", "--y", "24", "--no-observe"], "click", { tabId: "tab-1", x: 12, y: 24, observe: false }],
    [["click", "--tab", "tab-1", "--selector", "button[type=submit]", "--no-dom"], "click", { tabId: "tab-1", selector: "button[type=submit]", includeDom: false }],
    [["click", "--tab", "tab-1", "--text-match", "Sign in"], "click", { tabId: "tab-1", text: "Sign in" }],
    [["click", "--tab", "tab-1", "--handle", "obs-1:e:2", "--fast"], "click", { tabId: "tab-1", handle: "obs-1:e:2", waitAfterMs: 0 }],
    [["wait", "--tab", "tab-1", "--selector", ".ready", "--timeout-ms", "2500"], "wait", { tabId: "tab-1", selector: ".ready", timeoutMs: 2500 }],
    [["wait", "--tab", "tab-1", "--network-idle", "--network-idle-ms", "250"], "wait", { tabId: "tab-1", loadState: "network-idle", networkIdleMs: 250 }],
    [["session", "click", "bs-1", "--x", "12", "--y", "24"], "click", { sessionId: "bs-1", x: 12, y: 24 }],
    [["session", "wait", "bs-1", "--network-idle", "--network-idle-ms", "250"], "wait", { sessionId: "bs-1", loadState: "network-idle", networkIdleMs: 250 }],
    [["fill", "--tab", "tab-1", "--selector", "input[name=email]", "--value", "me@example.com", "--lane", "lane-1", "--lease-ttl-ms", "5000"], "fill", { tabId: "tab-1", selector: "input[name=email]", text: "me@example.com", laneId: "lane-1", leaseTtlMs: 5000 }],
    [["fill", "--tab", "tab-1", "--text-match", "Email", "--value", "me@example.com"], "fill", { tabId: "tab-1", text: "Email", value: "me@example.com" }],
    [["clear-field", "--tab", "tab-1", "--test-id", "search"], "clear", { tabId: "tab-1", testId: "search" }],
    [["type", "--tab", "tab-1", "hello"], "typeText", { tabId: "tab-1", text: "hello" }],
    [["press", "--tab", "tab-1", "--selector", "input[name=q]", "Enter"], "dispatchKey", { tabId: "tab-1", selector: "input[name=q]", key: "Enter" }],
    [["scroll", "--tab", "tab-1", "--dy", "480"], "scroll", { tabId: "tab-1", deltaX: 0, deltaY: 480 }],
    [["scroll", "--tab", "tab-1", "--down", "800"], "scroll", { tabId: "tab-1", deltaX: 0, deltaY: 800 }],
    [["scroll", "--tab", "tab-1", "--up", "300"], "scroll", { tabId: "tab-1", deltaX: 0, deltaY: -300 }],
    [["text", "--tab", "tab-1", "--selector", "#content", "--offset", "20", "--max-chars", "500"], "readText", { tabId: "tab-1", selector: "#content", offset: 20, maxChars: 500 }],
    [["read", "--tab", "tab-1", "--selector", "article", "--offset", "100", "--max-chars", "2000"], "readText", { tabId: "tab-1", selector: "article", offset: 100, maxChars: 2000 }],
    [["select", "--x", "120", "--y", "420", "--tab", "tab-1", "--no-screenshot"], "selectPoint", { tabId: "tab-1", x: 120, y: 420, includeScreenshot: false }],
  ])("browser %j maps its flags onto the %s action", (argv, action, args) => withEnv({
    ADE_LANE_ID: undefined,
    ADE_CHAT_SESSION_ID: undefined,
  }, () => {
    expect(expectExecutePlan(buildCliPlan(["browser", ...argv])).steps[0]?.params).toMatchObject({
      arguments: { domain: "built_in_browser", action, args },
    });
  }));

  it("browser proof files the observed screenshot, plus the HAR as a browser_trace with --har", () => withEnv({
    ADE_LANE_ID: undefined,
    ADE_CHAT_SESSION_ID: undefined,
  }, () => {
    const plain = expectExecutePlan(buildCliPlan(["browser", "proof", "--tab", "tab-1", "--caption", "Verified"]));
    // observe → ingest → re-read through ade proof list.
    expect(plain.steps).toHaveLength(3);
    expect(plain.steps[0]?.params).toMatchObject({
      arguments: { domain: "built_in_browser", action: "observe", args: { tabId: "tab-1", includeDom: false } },
    });
    const plainIngest = plain.steps[1]?.params;
    if (typeof plainIngest !== "function") throw new Error("Expected an ingest params builder");
    expect(plainIngest({ observation: { filePath: "/tmp/browser-proof.png" } })).toMatchObject({
      name: "ingest_computer_use_artifacts",
      arguments: {
        backendName: "ade-browser",
        toolName: "browser proof",
        callerRoot: process.cwd(),
        inputs: [
          { kind: "screenshot", title: "Verified", description: "Verified", path: "/tmp/browser-proof.png" },
        ],
      },
    });
    expect(plain.steps[2]).toMatchObject({
      key: "verify",
      params: { name: "list_computer_use_artifacts" },
    });

    const proof = expectExecutePlan(buildCliPlan(["browser", "proof", "--tab", "tab-1", "--har", "--caption", "Checkout 500s"]));
    // observe → exportHar → ingest → re-read, so both artifacts come from the
    // same tab state and land under the same owners, then confirm they did.
    expect(proof.steps).toHaveLength(4);
    expect(proof.steps[1]?.params).toMatchObject({
      name: "run_ade_action",
      arguments: { domain: "built_in_browser", action: "exportHar", args: { tabId: "tab-1" } },
    });
    expect(proof.steps[3]).toMatchObject({
      key: "verify",
      params: { name: "list_computer_use_artifacts" },
    });
    const ingest = proof.steps[2]?.params;
    if (typeof ingest !== "function") throw new Error("Expected an ingest params builder");
    expect(ingest({
      observation: { filePath: "/tmp/browser-proof.png" },
      har: { filePath: "/tmp/network-1.har" },
    })).toMatchObject({
      name: "ingest_computer_use_artifacts",
      arguments: {
        backendName: "ade-browser",
        toolName: "browser proof",
        inputs: [
          { kind: "screenshot", title: "Checkout 500s", path: "/tmp/browser-proof.png" },
          { kind: "browser_trace", title: "Checkout 500s (network)", path: "/tmp/network-1.har" },
        ],
      },
    });
    // Network logging off means exportHar answered without a file: say so
    // instead of quietly filing half the proof that was asked for.
    expect(() => ingest({ observation: { filePath: "/tmp/browser-proof.png" }, har: {} }))
      .toThrow(/network logging/i);
  }));

  // An agent shell (ADE_LANE_ID + ADE_CHAT_SESSION_ID) claims what it opens:
  // the env lane/chat ride along, and `open` reuses the agent's own background
  // tab unless a flag asks otherwise.
  it.each<[string, string[], string, Record<string, unknown>, string[]]>([
    ["bare open", ["open", "localhost:5173"], "navigate",
      { url: "localhost:5173", activate: false, reuseOwnedTab: true, openPanel: false, laneId: "lane-env-1", chatSessionId: "chat-env-1" }, []],
    ["open --new-tab", ["open", "localhost:5173", "--new-tab"], "navigate",
      { url: "localhost:5173", activate: false, newTab: true, openPanel: false, laneId: "lane-env-1", chatSessionId: "chat-env-1" }, ["reuseOwnedTab"]],
    ["open --panel", ["open", "localhost:5173", "--panel"], "navigate",
      { url: "localhost:5173", reuseOwnedTab: true, openPanel: true, laneId: "lane-env-1", chatSessionId: "chat-env-1" }, ["activate"]],
    ["open --active-tab", ["open", "localhost:5173", "--active-tab"], "navigate",
      { url: "localhost:5173", openPanel: false, laneId: "lane-env-1", chatSessionId: "chat-env-1" }, ["newTab", "activate"]],
    ["screenshot", ["screenshot"], "captureScreenshot", { laneId: "lane-env-1", chatSessionId: "chat-env-1" }, []],
    ["switch with an explicit claim", ["switch", "--tab", "tab-1", "--lane", "lane-explicit", "--chat-session", "chat-explicit"], "switchTab",
      { tabId: "tab-1", openPanel: true, laneId: "lane-explicit", chatSessionId: "chat-explicit" }, []],
    ["claim", ["claim", "--lane", "lane-explicit", "--chat-session", "chat-explicit", "--tab", "tab-1", "--force", "--lease-ttl-ms", "7000"], "claim",
      { laneId: "lane-explicit", chatSessionId: "chat-explicit", tabId: "tab-1", force: true, leaseTtlMs: 7000 }, []],
  ])("browser %s carries the agent lane claim", (_name, argv, action, args, absent) => withEnv({
    ADE_LANE_ID: "lane-env-1",
    ADE_CHAT_SESSION_ID: "chat-env-1",
  }, () => {
    const params = expectExecutePlan(buildCliPlan(["browser", ...argv])).steps[0]?.params as {
      arguments: { domain: string; action: string; args: Record<string, unknown> };
    };
    expect(params).toMatchObject({ arguments: { domain: "built_in_browser", action, args } });
    for (const key of absent) expect(params.arguments.args[key]).toBeUndefined();
  }));

  it("browser panel and switch send no claim of their own, even from an agent shell", () => withEnv({
    ADE_LANE_ID: "lane-env-1",
    ADE_CHAT_SESSION_ID: "chat-env-1",
  }, () => {
    const argsOf = (argv: string[]) =>
      (expectExecutePlan(buildCliPlan(argv)).steps[0]?.params as { arguments: { args: unknown } }).arguments.args;
    expect(argsOf(["browser", "panel"])).toEqual({});
    expect(argsOf(["browser", "switch", "--tab", "tab-1"])).toEqual({ tabId: "tab-1", openPanel: true });
  }));

  describe("ios-sim build root and capture flags", () => {
    const previousLane = process.env.ADE_LANE_ID;
    const previousWorkspace = process.env.ADE_WORKSPACE_ROOT;
    const previousChat = process.env.ADE_CHAT_SESSION_ID;

    const launchArgsFor = (argv: string[]): Record<string, unknown> => {
      const plan = buildCliPlan(argv);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") throw new Error("expected an execute plan");
      const params = plan.steps[0]?.params as
        | { arguments?: { args?: Record<string, unknown> } }
        | undefined;
      return params?.arguments?.args ?? {};
    };

    beforeEach(() => {
      delete process.env.ADE_LANE_ID;
      delete process.env.ADE_CHAT_SESSION_ID;
      process.env.ADE_WORKSPACE_ROOT = "/tmp/ade-project/.ade/worktrees/lane-a";
    });

    afterEach(() => {
      if (previousLane === undefined) delete process.env.ADE_LANE_ID;
      else process.env.ADE_LANE_ID = previousLane;
      if (previousWorkspace === undefined) delete process.env.ADE_WORKSPACE_ROOT;
      else process.env.ADE_WORKSPACE_ROOT = previousWorkspace;
      if (previousChat === undefined) delete process.env.ADE_CHAT_SESSION_ID;
      else process.env.ADE_CHAT_SESSION_ID = previousChat;
    });

    it("routes rooted subcommands at the lane, then the caller's worktree", () => {
      // An agent in a lane: the lane resolves the build root service-side, so
      // the CLI must not pin a projectRoot that would override it.
      process.env.ADE_LANE_ID = "lane-ios-1";
      expect(launchArgsFor(["ios-sim", "launch"])).toMatchObject({
        laneId: "lane-ios-1",
      });
      expect(launchArgsFor(["ios-sim", "launch"]).projectRoot).toBeUndefined();
      expect(launchArgsFor(["ios-sim", "apps"])).toMatchObject({
        laneId: "lane-ios-1",
      });
      expect(launchArgsFor(["ios-sim", "apps"]).projectRoot).toBeUndefined();
      expect(launchArgsFor(["ios-sim", "snapshot"])).toMatchObject({
        laneId: "lane-ios-1",
      });
      expect(launchArgsFor(["ios-sim", "snapshot"]).projectRoot).toBeUndefined();
      expect(launchArgsFor(["ios-sim", "previews", "--source", "A.swift"]))
        .toMatchObject({ laneId: "lane-ios-1" });

      // A plain shell inside the worktree with no ADE_LANE_ID still builds the
      // worktree it is standing in, not the primary checkout.
      delete process.env.ADE_LANE_ID;
      expect(launchArgsFor(["ios-sim", "launch"])).toMatchObject({
        projectRoot: path.resolve("/tmp/ade-project/.ade/worktrees/lane-a"),
      });
      expect(launchArgsFor(["ios-sim", "launch"]).laneId).toBeUndefined();
      expect(launchArgsFor(["ios-sim", "select", "120", "420"])).toMatchObject({
        projectRoot: path.resolve("/tmp/ade-project/.ade/worktrees/lane-a"),
      });
    });

    it("lets an explicit --project-root beat the lane default", () => {
      process.env.ADE_LANE_ID = "lane-ios-1";
      expect(
        launchArgsFor(["ios-sim", "launch", "--project-root", "/tmp/primary"]),
      ).toMatchObject({ projectRoot: path.resolve("/tmp/primary") });
      expect(
        launchArgsFor(["ios-sim", "apps", "--root", "/tmp/primary"]),
      ).toMatchObject({
        projectRoot: path.resolve("/tmp/primary"),
        laneId: "lane-ios-1",
      });
    });

    it("keeps the simulator in the background unless asked otherwise", () => {
      expect(launchArgsFor(["ios-sim", "launch"])).toMatchObject({
        keepSimulatorInBackground: true,
      });
      expect(launchArgsFor(["ios-sim", "launch"]).openDrawer).toBeUndefined();
      expect(launchArgsFor(["ios-sim", "launch", "--foreground"])).toMatchObject({
        keepSimulatorInBackground: false,
      });
      expect(launchArgsFor(["ios-sim", "launch", "--open-drawer"])).toMatchObject({
        openDrawer: true,
        keepSimulatorInBackground: true,
      });
    });

    it("gives launch the daemon's own budget and a follow notice", () => {
      const plan = buildCliPlan(["ios-sim", "launch", "--follow"]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") return;
      expect(plan.formatter).toBe("ios-sim-launch");
      expect(plan.minTimeoutMs).toBe(17 * 60_000);
      expect(plan.progressNotice).toContain("not streamed");

      const quiet = buildCliPlan(["ios-sim", "launch"]);
      expect(quiet.kind).toBe("execute");
      if (quiet.kind !== "execute") return;
      expect(quiet.progressNotice).toBeUndefined();
    });

    it("sends the caller's chat session on shutdown so the owner guard can bite", () => {
      // Without a caller identity the service can only evict unconditionally,
      // which is exactly the "you cannot take another chat's session" promise
      // the docs make.
      process.env.ADE_CHAT_SESSION_ID = "chat-owner-1";
      expect(launchArgsFor(["ios-sim", "shutdown"])).toMatchObject({
        chatSessionId: "chat-owner-1",
      });
      expect(launchArgsFor(["ios-sim", "shutdown"]).force).toBeUndefined();
      // An explicit flag still wins over the environment.
      expect(
        launchArgsFor(["ios-sim", "stop", "--chat-session", "chat-other"]),
      ).toMatchObject({ chatSessionId: "chat-other" });
      // --force is the documented override and must still reach the service.
      expect(launchArgsFor(["ios-sim", "shutdown", "--force"])).toMatchObject({
        chatSessionId: "chat-owner-1",
        force: true,
      });
      expect(launchArgsFor(["ios-sim", "shutdown", "-f"])).toMatchObject({
        force: true,
      });
    });

    // Same silent flag-drop as claim: help and docs name `--ignore-ownership`,
    // and until it was parsed the documented bypass was a no-op that pushed
    // callers onto `--force` (the hard reset).
    it("forwards shutdown --ignore-ownership instead of silently dropping it", () => {
      expect(launchArgsFor(["ios-sim", "shutdown", "--ignore-ownership"])).toMatchObject({
        ignoreOwnership: true,
      });
      expect(launchArgsFor(["ios-sim", "shutdown", "--ignore-owner"])).toMatchObject({
        ignoreOwnership: true,
      });
      expect(launchArgsFor(["ios-sim", "shutdown"])).not.toHaveProperty("ignoreOwnership");
      expect(launchArgsFor(["ios-sim", "shutdown", "--force"])).not.toHaveProperty(
        "ignoreOwnership",
      );
    });

    it("does not invent a build root for tap, drag, or type", () => {
      // These act on whatever is already on the device; the service takes no
      // root, so sending one advertised a flag that silently did nothing.
      expect(launchArgsFor(["ios-sim", "tap", "120", "420"]).projectRoot)
        .toBeUndefined();
      expect(launchArgsFor(["ios-sim", "tap", "120", "420"]).laneId)
        .toBeUndefined();
      expect(
        launchArgsFor(["ios-sim", "drag", "120", "700", "120", "250"])
          .projectRoot,
      ).toBeUndefined();
      expect(launchArgsFor(["ios-sim", "type", "--value", "hi"]).projectRoot)
        .toBeUndefined();
      // `select` does match Swift sources, so it keeps its root.
      expect(
        launchArgsFor(["ios-sim", "select", "120", "420"]).projectRoot,
      ).toBe(path.resolve("/tmp/ade-project/.ade/worktrees/lane-a"));
    });

    it("copies a screenshot to the caller's --out path", () => {
      // The brain writes the shot where it keeps them (it refuses paths
      // outside the build root); the CLI copies it to --out, resolved against
      // the caller's own directory.
      expect(launchArgsFor(["ios-sim", "screenshot", "--out", "shot.png"]).outPath).toBeUndefined();
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-shot-"));
      try {
        const source = path.join(dir, "brain-shot.png");
        fs.writeFileSync(source, "png-bytes");
        const out = path.join(dir, "nested", "mine.png");
        const plan = buildCliPlan(["ios-sim", "screenshot", "--out", out]);
        expect(plan.kind).toBe("execute");
        if (plan.kind !== "execute") throw new Error("expected an execute plan");
        const shaped = plan.shapeResult?.({ result: { deviceUdid: "UDID-1", filePath: source, width: 393, height: 852 } });
        expect(shaped).toMatchObject({ filePath: out, savedFrom: source, width: 393 });
        expect(fs.readFileSync(out, "utf8")).toBe("png-bytes");
        // A shot saved on another machine is named, not silently dropped.
        expect(() => plan.shapeResult?.({ result: { filePath: path.join(dir, "missing.png") } })).toThrow(/cannot read/);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }

      // The written path is what an agent reads next, so it prints raw and
      // untruncated rather than as a table cell.
      const longPath = `/Users/someone/Projects/ADE/.ade/worktrees/${"a".repeat(80)}/shot.png`;
      const output = formatOutput(
        { deviceUdid: "UDID-1", filePath: longPath, width: 393, height: 852 },
        { text: true } as any,
        inferFormatter({
          kind: "execute",
          label: "iOS simulator screenshot",
          steps: [],
        }),
      );
      expect(output).toContain(`file: ${longPath}`);
    });

    it("files an ios-sim proof as screenshot-then-ingest", () => {
      const plan = buildCliPlan([
        "ios-sim",
        "proof",
        "--caption",
        "Settings after the fix",
      ]);
      expect(plan.kind).toBe("execute");
      if (plan.kind !== "execute") return;
      // screenshot → ingest → re-read through ade proof list.
      expect(plan.steps).toHaveLength(3);
      expect(plan.steps[0]).toMatchObject({
        key: "screenshot",
        params: {
          arguments: { domain: "ios_simulator", action: "screenshot" },
        },
      });
      expect(plan.steps[2]).toMatchObject({
        key: "verify",
        params: { name: "list_computer_use_artifacts" },
      });
      const ingest = plan.steps[1]?.params;
      expect(typeof ingest).toBe("function");
      if (typeof ingest !== "function") return;
      // The action envelope, not the bare record: that is what the runtime
      // actually answers with.
      expect(
        ingest({
          screenshot: {
            domain: "ios_simulator",
            action: "screenshot",
            result: { filePath: "/tmp/lane-a/.ade/ios/shot.png" },
          },
        }),
      ).toMatchObject({
        name: "ingest_computer_use_artifacts",
        arguments: {
          backendName: "ade-ios-simulator",
          toolName: "ios-sim proof",
          inputs: [
            {
              kind: "screenshot",
              title: "Settings after the fix",
              description: "Settings after the fix",
              path: "/tmp/lane-a/.ade/ios/shot.png",
            },
          ],
        },
      });
      expect(() => ingest({ screenshot: { result: {} } })).toThrow(
        /could not find the captured screenshot path/,
      );
    });

    it("points each device-session command at its own force flag", () => {
      // `shutdown --force` tears down an APP session. Telling a caller who
      // asked to open or close a DEVICE to run it sends them at the wrong
      // session entirely.
      const owned = "IOS_SIMULATOR_OWNED_BY_OTHER_SESSION: simulator is owned by chat session chat-A.";
      expect(iosSimulatorErrorHint(owned, "open-device")).toContain("daex apple open-device --force");
      expect(iosSimulatorErrorHint(owned, "close-device")).toContain("daex apple close-device --force");
      expect(iosSimulatorErrorHint(owned, "uninstall")).toContain("--chat-session");
      for (const sub of ["open-device", "close-device", "uninstall"]) {
        expect(iosSimulatorErrorHint(owned, sub)).not.toContain("shutdown --force");
      }
      // Everything else keeps the app-session advice.
      expect(iosSimulatorErrorHint(owned, "screenshot")).toContain("daex apple shutdown --force");
    });

    it("turns the new simulator error codes into one actionable line", () => {
      expect(
        iosSimulatorErrorHint(
          "IOS_SIMULATOR_TARGET_ROOT_MISMATCH: launch target x is outside the build root /tmp/a.",
        ),
      ).toContain("daex apple apps");
      // The service message already carries the launch id; the hint adds only
      // the command, so it no longer re-extracts the id with a regex over
      // someone else's prose.
      expect(
        iosSimulatorErrorHint(
          "IOS_SIMULATOR_LAUNCH_IN_PROGRESS: an iOS simulator launch (launch-7) is already running.",
        ),
      ).toContain("daex apple shutdown --force");
      expect(
        iosSimulatorErrorHint("IOS_SIMULATOR_NO_BUILDABLE_TARGET: none under /tmp/a."),
      ).toContain("--target-id");
      // These two moved here from the service, which now states only the fact
      // and the code — this layer is the one home for command advice.
      expect(
        iosSimulatorErrorHint(
          "IOS_SIMULATOR_OWNED_BY_OTHER_SESSION: simulator is owned by chat session chat-A on lane lane-A.",
        ),
      ).toContain("daex apple shutdown --force");
      expect(
        iosSimulatorErrorHint("IOS_SIMULATOR_LANE_NOT_RESOLVED: no worktree resolved for lane lane-x."),
      ).toContain("--project-root");
      expect(iosSimulatorErrorHint("something else went wrong")).toBeNull();
    });

    // A refused `claim` wanted to re-attribute a session, not tear one down, so
    // it must not be pointed at the hard reset: `shutdown --force` stops the
    // owner's helper capture and clears the launch lock to do a job the
    // non-destructive bypass does without any of it.
    it("points a refused claim at the non-destructive bypass, not shutdown --force", () => {
      const owned =
        "IOS_SIMULATOR_OWNED_BY_OTHER_SESSION: simulator is owned by chat session chat-A on lane lane-A.";

      const claimHint = iosSimulatorErrorHint(owned, "claim");
      expect(claimHint).toContain("--ignore-ownership");
      expect(claimHint).not.toContain("shutdown --force");

      // Every other subcommand keeps the takeover advice it already had.
      expect(iosSimulatorErrorHint(owned, "launch")).toContain("shutdown --force");
      expect(iosSimulatorErrorHint(owned, "shutdown")).toContain("shutdown --force");
      expect(iosSimulatorErrorHint(owned, null)).toContain("shutdown --force");
    });

    // The hint is emitted from `main`, which only has raw argv, so the wiring
    // that recovers the subcommand is what actually decides which line prints.
    it("recovers the ios-sim subcommand from raw argv, aliases and global flags included", () => {
      expect(iosSimulatorSubcommandFromArgv(["ios-sim", "claim", "--lane", "lane-a"])).toBe("claim");
      expect(iosSimulatorSubcommandFromArgv(["--socket", "ios-sim", "claim"])).toBe("claim");
      // A global flag that carries a value must not be mistaken for the command.
      expect(
        iosSimulatorSubcommandFromArgv(["--project-root", "/tmp/root", "ios", "claim"]),
      ).toBe("claim");
      // Aliases resolve to the canonical name the hint keys on. `stop` is NOT
      // one: it powers the device off (`deviceStop`), while `shutdown` and its
      // aliases end the chat session alone.
      expect(iosSimulatorSubcommandFromArgv(["ios-sim", "stop"])).toBe("stop");
      expect(iosSimulatorSubcommandFromArgv(["ios-sim", "teardown"])).toBe("shutdown");
      expect(iosSimulatorSubcommandFromArgv(["ios-sim", "open"])).toBe("launch");
      expect(iosSimulatorSubcommandFromArgv(["ios-sim"])).toBe("status");
      expect(iosSimulatorSubcommandFromArgv(["apple", "device-create"])).toBe("device-create");
      expect(iosSimulatorSubcommandFromArgv(["apple", "record-start"])).toBe("record-start");
      expect(iosSimulatorSubcommandFromArgv(["apple", "press"])).toBe("button");
      expect(iosSimulatorSubcommandFromArgv(["ios-sim", "orientation"])).toBe("rotate");
      expect(iosSimulatorSubcommandFromArgv(["lanes", "list"])).toBeNull();
    });

    it("summarises a launch with its build root, warning, and capabilities", () => {
      const output = formatOutput(
        {
          id: "sess-1",
          deviceUdid: "UDID-1",
          deviceName: "iPhone 16",
          bundleId: "com.example.app",
          appName: "Example",
          laneId: "lane-ios-1",
          mode: "live",
          keepSimulatorInBackground: true,
          buildRoot: "/Users/x/Projects/ADE/.ade/worktrees/lane-a",
          usedInstalledBinary: true,
          capabilities: {
            canTap: true,
            canType: true,
            canDrag: false,
            canInspect: false,
          },
        },
        { text: true } as any,
        "ios-sim-launch",
      );
      expect(output).toContain("iPhone 16 (UDID-1)");
      expect(output).toContain("build root: …/ADE/.ade/worktrees/lane-a");
      expect(output).toContain("tap/type/drag/inspect  yes/yes/no/no");
      expect(output).toContain("prebuilt binary");
    });
  });

  it("update commands map to auto-update actions", () => {
    const status = buildCliPlan(["update", "status"]);
    expect(status.kind).toBe("execute");
    if (status.kind !== "execute") return;
    expect(status.steps[0]?.params).toMatchObject({
      arguments: { domain: "update", action: "getSnapshot", args: {} },
    });

    const check = buildCliPlan(["auto-update", "check"]);
    expect(check.kind).toBe("execute");
    if (check.kind !== "execute") return;
    expect(check.steps[0]?.params).toMatchObject({
      arguments: { domain: "update", action: "checkForUpdates", args: {} },
    });

    const install = buildCliPlan(["updates", "install"]);
    expect(install.kind).toBe("execute");
    if (install.kind !== "execute") return;
    expect(install.steps[0]?.params).toMatchObject({
      arguments: { domain: "update", action: "quitAndInstall", args: {} },
    });

    const dismiss = buildCliPlan(["update", "dismiss"]);
    expect(dismiss.kind).toBe("execute");
    if (dismiss.kind !== "execute") return;
    expect(dismiss.steps[0]?.params).toMatchObject({
      arguments: {
        domain: "update",
        action: "dismissInstalledNotice",
        args: {},
      },
    });

    const actions = buildCliPlan(["update", "actions"]);
    expect(actions.kind).toBe("execute");
    if (actions.kind !== "execute") return;
    expect(actions.steps[0]?.params).toMatchObject({
      name: "list_ade_actions",
      arguments: { domain: "update" },
    });
  });

  it("usage snapshot routes to the usage.getUsageSnapshot action with no args", () => {
    const plan = buildCliPlan(["usage", "snapshot"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.label).toBe("usage snapshot");
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "usage", action: "getUsageSnapshot", args: {} },
    });

    const aliased = buildCliPlan(["quota", "snapshot"]);
    expect(aliased.kind).toBe("execute");
    if (aliased.kind !== "execute") return;
    expect(aliased.steps[0]?.params).toEqual(plan.steps[0]?.params);
  });

  it("usage refresh routes to the usage.forceRefresh action", () => {
    const plan = buildCliPlan(["usage", "refresh"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.label).toBe("usage refresh");
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "usage", action: "forceRefresh", args: {} },
    });

    const polled = buildCliPlan(["usage", "poll"]);
    expect(polled.kind).toBe("execute");
    if (polled.kind !== "execute") return;
    expect(polled.steps[0]?.params).toEqual(plan.steps[0]?.params);

    const history = buildCliPlan(["usage", "refresh", "--history"]);
    expect(history.kind).toBe("execute");
    if (history.kind !== "execute") return;
    expect(history.label).toBe("usage history refresh");
    expect(history.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "usage", action: "refreshHistory", args: {} },
    });
  });

  it("usage stats forwards range, scope, since/until, and force to usage.getAdeUsageStats", () => {
    const plan = buildCliPlan(["usage", "stats", "--range", "7d", "--scope", "account", "--force"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.label).toBe("usage stats");
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "usage",
        action: "getAdeUsageStats",
        args: { preset: "7d", scope: "account", force: true },
      },
    });

    const ranged = buildCliPlan([
      "usage",
      "stats",
      "--since",
      "2026-08-01T00:00:00.000Z",
      "--until",
      "2026-08-08T00:00:00.000Z",
    ]);
    expect(ranged.kind).toBe("execute");
    if (ranged.kind !== "execute") return;
    expect(ranged.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "usage",
        action: "getAdeUsageStats",
        args: { since: "2026-08-01T00:00:00.000Z", until: "2026-08-08T00:00:00.000Z" },
      },
    });

    // A bare `usage stats` must not invent a preset or scope; the service owns
    // both defaults.
    const bare = buildCliPlan(["usage", "stats"]);
    expect(bare.kind).toBe("execute");
    if (bare.kind !== "execute") return;
    expect(bare.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "usage", action: "getAdeUsageStats", args: {} },
    });

    expect(() => buildCliPlan(["usage", "stats", "--scope", "galaxy"])).toThrow(
      /--scope must be one of account, machine, project/i,
    );
    expect(() => buildCliPlan(["usage", "stats", "--range", "decade"])).toThrow(
      /--range must be one of today, 7d, 30d, year, all/i,
    );
    expect(() => buildCliPlan(["usage", "stats", "--by", "lane", "--limit", "abc"])).toThrow(/--limit must be a positive whole number/);
    expect(() => buildCliPlan(["usage", "stats", "--by", "lane", "--limit", "0"])).toThrow(/--limit must be a positive whole number/);
    expect(() => buildCliPlan(["usage", "stats", "--since", "yesterday"])).toThrow(
      /--since must be an ISO timestamp/i,
    );
  });

  it("usage turns forwards days, grouping, and recent rows to usage.getTurnUsageSummary", () => {
    const plan = buildCliPlan(["usage", "turns", "--days", "14", "--group-by", "provider", "--recent", "20"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.label).toBe("usage turns");
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "usage",
        action: "getTurnUsageSummary",
        args: { days: 14, groupBy: "provider", recent: 20 },
      },
    });

    // The service owns the defaults, so a bare call sends none.
    const bare = buildCliPlan(["usage", "turns"]);
    expect(bare.kind).toBe("execute");
    if (bare.kind !== "execute") return;
    expect(bare.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "usage", action: "getTurnUsageSummary", args: {} },
    });

    // Only `--group-by` names the grouping; `--by` is not an alias for it.
    const byAlias = buildCliPlan(["usage", "turns", "--by", "provider"]);
    expect(byAlias.kind).toBe("execute");
    if (byAlias.kind !== "execute") return;
    expect(byAlias.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "usage", action: "getTurnUsageSummary", args: {} },
    });

    expect(() => buildCliPlan(["usage", "turns", "--days", "0"])).toThrow(/--days must be a number from 1 to 90/i);
    expect(() => buildCliPlan(["usage", "turns", "--group-by", "lane"]))
      .toThrow("usage turns --group-by must be one of provider, provider_model, provider_account_model.");
    expect(() => buildCliPlan(["usage", "turns", "--recent", "500"])).toThrow(/--recent must be a number from 0 to 200/i);
  });

  it.each([
    {
      argv: ["usage", "prices", "set", "local-x", "--input", "1", "--output", "4"],
      change: { model: "local-x", price: { input: 1, output: 4 } },
    },
    {
      argv: ["usage", "prices", "set", "--input=1", "--output", "4", "--cache-read", "0.1", "local-x"],
      change: { model: "local-x", price: { input: 1, output: 4, cacheRead: 0.1 } },
    },
    {
      argv: ["usage", "prices", "set", "my-preview", "--map-to", "claude-opus-5-5"],
      change: { model: "my-preview", mapTo: "claude-opus-5-5" },
    },
    { argv: ["usage", "prices", "set", "--unmap", "my-preview"], change: { model: "my-preview", mapTo: null } },
    { argv: ["usage", "prices", "set", "local-x", "--automatic"], change: { model: "local-x", price: null } },
  ])("usage prices set takes the model id wherever it sits among the flags: $argv", ({ argv, change }) => {
    const plan = buildCliPlan(argv);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "usage", action: "setModelPriceOverride", args: change },
    });
  });

  it("usage prices set refuses a change with no model or no rate", () => {
    expect(() => buildCliPlan(["usage", "prices", "set", "--input", "1", "--output", "4"])).toThrow(/needs a model id/);
    expect(() => buildCliPlan(["usage", "prices", "set", "local-x", "--input", "1"])).toThrow(/both --input and --output/);
    expect(() => buildCliPlan(["usage", "prices", "set", "local-x"])).toThrow(/needs --input\/--output/);
  });

  it("usage budget get routes to the budget.getConfig action", () => {
    const plan = buildCliPlan(["usage", "budget", "get"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.label).toBe("usage budget get");
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "budget", action: "getConfig", args: {} },
    });
  });

  it("usage budget set --from-file parses the JSON body and forwards it as args", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-usage-budget-"));
    const budgetPath = path.join(root, "budget.json");
    const config = { caps: [{ provider: "claude", scope: "global", limitUsd: 25 }] };
    fs.writeFileSync(budgetPath, JSON.stringify(config));

    const plan = buildCliPlan(["usage", "budget", "set", "--from-file", budgetPath]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.label).toBe("usage budget update");
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "budget", action: "updateConfig", args: config },
    });

    expect(() =>
      buildCliPlan(["usage", "budget", "set", "--text", "[1,2,3]"]),
    ).toThrow(/must be a JSON object/i);
    expect(() =>
      buildCliPlan(["usage", "budget", "set", "--text", "   \n  "]),
    ).toThrow(/non-empty JSON object/i);
    expect(() => buildCliPlan(["usage", "budget", "set"])).toThrow(
      /at least one field/i,
    );
    expect(() =>
      buildCliPlan(["usage", "budget", "set", "--text", "{}"]),
    ).toThrow(/at least one field/i);
  });

  it("usage budget check defaults scope to global and forwards --provider", () => {
    const plan = buildCliPlan(["usage", "budget", "check", "--provider", "claude"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.label).toBe("usage budget check");
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "budget",
        action: "checkBudget",
        args: { scope: "global", scopeId: null, provider: "claude" },
      },
    });

    expect(() => buildCliPlan(["usage", "budget", "bogus"])).toThrow(
      /usage budget supports get, set, check, or cumulative/,
    );
  });

  it("usage budget cumulative routes with scope parameters", () => {
    const plan = buildCliPlan(["usage", "budget", "cumulative", "--scope", "global"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.label).toBe("usage budget cumulative");
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "budget",
        action: "getCumulativeUsage",
        args: { scope: "global", scopeId: null, provider: null },
      },
    });

    const aliased = buildCliPlan([
      "quota",
      "budget",
      "totals",
      "--provider",
      "cursor",
    ]);
    expect(aliased.kind).toBe("execute");
    if (aliased.kind !== "execute") return;
    expect(aliased.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "budget",
        action: "getCumulativeUsage",
        args: { scope: "global", scopeId: null, provider: "cursor" },
      },
    });
  });

  it("usage command aliases resolve to usage help", () => {
    const direct = buildCliPlan(["usage", "--help"]);
    const quota = buildCliPlan(["quota", "--help"]);
    const helpQuota = buildCliPlan(["help", "quota"]);
    expect(direct.kind).toBe("help");
    expect(quota.kind).toBe("help");
    expect(helpQuota.kind).toBe("help");
    if (direct.kind !== "help" || quota.kind !== "help" || helpQuota.kind !== "help") return;
    expect(quota.text).toBe(direct.text);
    expect(helpQuota.text).toBe(direct.text);
  });

  it("parses ade history list with operation filters", () => {
    const plan = buildCliPlan([
      "history",
      "list",
      "--lane",
      "lane-1",
      "--kind",
      "push",
      "--status",
      "succeeded",
      "--limit",
      "25",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.label).toBe("history list");
    expect(plan.formatter).toBe("history-list");
    expect(plan.historyStatusFilter).toBe("succeeded");
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "operation",
        action: "list",
        args: { laneId: "lane-1", kind: "push", status: "succeeded", limit: 25 },
      },
    });
  });

  it("parses ade history show by operation id", () => {
    const plan = buildCliPlan(["history", "show", "--id", "op-1"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.label).toBe("history show");
    expect(plan.historyOperationId).toBe("op-1");
    expect(plan.formatter).toBe("history-show");
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "operation", action: "get", args: { operationId: "op-1" } },
    });
  });

  it("parses ade history commits for a lane", () => {
    const plan = buildCliPlan([
      "history",
      "commits",
      "--lane",
      "lane-1",
      "--limit",
      "12",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.label).toBe("history commits");
    expect(plan.formatter).toBe("history-commits");
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "git",
        action: "listRecentCommits",
        args: { laneId: "lane-1", limit: 12 },
      },
    });
  });

  it("parses ade history export to a file", () => {
    const plan = buildCliPlan([
      "history",
      "export",
      "--lane",
      "lane-1",
      "--status",
      "failed",
      "--out",
      "/tmp/history.json",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.label).toBe("history export");
    expect(plan.writeResultPath).toBe("/tmp/history.json");
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "operation",
        action: "list",
        args: { laneId: "lane-1", status: "failed", limit: 1000 },
      },
    });
  });

  it("honors ade history export --limit", () => {
    const plan = buildCliPlan([
      "history",
      "export",
      "--lane",
      "lane-1",
      "--limit",
      "100",
    ]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "operation",
        action: "list",
        args: { laneId: "lane-1", limit: 100 },
      },
    });
  });

  it("attaches a rendered lane graph when the plan has the lanes visualizer", () => {
    const connection = {
      mode: "headless" as const,
      projectRoot: "/tmp/project",
      workspaceRoot: "/tmp/project",
      socketPath: "/tmp/project/.ade/ade.sock",
      request: async () => null,
      close: () => {},
    };
    const summarized = summarizeExecution({
      plan: {
        kind: "execute",
        label: "lanes list",
        steps: [],
        visualizer: "lanes",
      },
      connection,
      values: {
        result: {
          lanes: [
            { id: "main", name: "main", branchRef: "main" },
            { id: "feature", name: "feature", branchRef: "feature-1" },
          ],
        },
      },
    } as any);
    expect(summarized).toMatchObject({
      lanes: expect.any(Array),
    });
    expect((summarized as any).visual).toContain("main (id: main) [main]");
    expect((summarized as any).visual).toContain("feature (id: feature) [feature-1]");
  });
});

describe("ade scene preview plan", () => {
  it("rejects an unknown scene command", () => {
    expect(() => buildCliPlan(["scene", "frobnicate"])).toThrow(/Unknown scene command/);
  });

  it("needs a file, or - for stdin", () => {
    expect(() => buildCliPlan(["scene", "preview"])).toThrow(/needs a file/);
  });

  it("validates --theme and --width before it reads anything", () => {
    expect(() => buildCliPlan(["scene", "preview", "/tmp/x.html", "--theme", "purple"]))
      .toThrow(/--theme is dark or light/);
    expect(() => buildCliPlan(["scene", "preview", "/tmp/x.html", "--width", "10"]))
      .toThrow(/--width is a number/);
    expect(() => buildCliPlan(["scene", "preview", "/tmp/x.html", "--width", "nope"]))
      .toThrow(/--width is a number/);
  });

  /**
   * `ade scene --theme light preview f` is a natural way to type the flags, so
   * the value flags are consumed before the verb is read.
   */
  it("reads flags that come before the verb", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ade-scene-")), "scene.html");
    fs.writeFileSync(file, "<div>3</div>");
    const plan = expectExecutePlan(
      buildCliPlan(["scene", "--theme", "light", "--width", "980", "preview", file]),
    );

    expect(plan.label).toBe("scene preview");
    expect(plan.formatter).toBe("scene-preview");
    expect(plan.minTimeoutMs).toBe(60_000);
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]).toMatchObject({
      method: "ade/actions/call",
      params: {
        name: "preview_scene",
        arguments: { source: "<div>3</div>", theme: "light", width: 980 },
      },
    });
  });
});

describe("describeLastFailureForStartupLog", () => {
  it("names the real cause instead of the 'unknown' bucket", () => {
    // The credential-store decrypt failure that took a user's machine down for
    // an evening classified as `unknown`, so the only line launchd printed was
    // "after repeated failures: unknown".
    expect(describeLastFailureForStartupLog({
      code: "unknown",
      detail: "Error: Unsupported state or unable to authenticate data\n    at Decipheriv.final",
    })).toBe("unknown · Error: Unsupported state or unable to authenticate data");
  });

  it("falls back to the code alone when nothing was recorded", () => {
    expect(describeLastFailureForStartupLog({ code: "disk_full" })).toBe("disk_full");
  });

  it("bounds a long detail so one startup line cannot flood the log", () => {
    const described = describeLastFailureForStartupLog(
      { code: "db_integrity", detail: "x".repeat(500) },
      40,
    );
    expect(described.length).toBeLessThanOrEqual("db_integrity · ".length + 40);
    expect(described.endsWith("…")).toBe(true);
  });
});

describe("monitorBrainSocketOwnership", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const flush = async (): Promise<void> => {
    // The monitor floors its poll interval at 250ms; outlast one tick.
    await vi.advanceTimersByTimeAsync(400);
  };
  const socketPath = "/tmp/ade-ownership/ade.sock";

  it("ends the brain when another brain replaces the socket it bound", async () => {
    let inode: bigint | null = 100n;
    const lost: string[] = [];
    const stop = monitorBrainSocketOwnership(socketPath, (reason) => lost.push(reason), {
      intervalMs: 250,
      readInode: () => inode,
    });
    await flush();
    expect(lost).toEqual([]);
    // A rival that had already probed this path as stale unlinked our inode
    // and bound its own. No EADDRINUSE ever happened; only the inode changed.
    inode = 200n;
    await flush();
    expect(lost).toEqual(["replaced"]);
    stop();
  });

  it("ends the brain when the socket path is removed underneath it", async () => {
    let inode: bigint | null = 100n;
    const lost: string[] = [];
    const stop = monitorBrainSocketOwnership(socketPath, (reason) => lost.push(reason), {
      intervalMs: 250,
      readInode: () => inode,
    });
    inode = null;
    await flush();
    expect(lost).toEqual(["removed"]);
    stop();
  });

  it("stays quiet while the inode is unchanged, and reports nothing after stop", async () => {
    const lost: string[] = [];
    const stop = monitorBrainSocketOwnership(socketPath, (reason) => lost.push(reason), {
      intervalMs: 250,
      readInode: () => 100n,
    });
    await flush();
    stop();
    await flush();
    expect(lost).toEqual([]);
  });

  it("is a no-op for a Windows named pipe, which has no directory entry to steal", () => {
    const lost: string[] = [];
    const stop = monitorBrainSocketOwnership(
      String.raw`\\.\pipe\ade-runtime-abc`,
      (reason) => lost.push(reason),
      { intervalMs: 250, readInode: () => { throw new Error("must not stat a named pipe"); } },
    );
    stop();
    expect(lost).toEqual([]);
  });

  it("fails open when the socket reports no inode", () => {
    const lost: string[] = [];
    const stop = monitorBrainSocketOwnership(socketPath, (reason) => lost.push(reason), {
      intervalMs: 250,
      readInode: () => null,
    });
    stop();
    expect(lost).toEqual([]);
  });
});

describe("unlinkOwnedRuntimeSocket", () => {
  const socketPath = "/tmp/ade-ownership/ade.sock";

  // Regression: the shutdown that follows a "replaced" ownership loss used to
  // unlink unconditionally, deleting the rival brain's socket — the winner
  // then listened on an inode nothing could reach.
  it("refuses to remove a socket another process rebound", () => {
    const unlinked: string[] = [];
    const outcome = unlinkOwnedRuntimeSocket(socketPath, 100n, {
      readInode: () => 200n,
      unlink: (target) => unlinked.push(target),
    });

    expect(outcome).toBe("not_owned");
    expect(unlinked).toEqual([]);
  });

  it("removes the socket while we still own the inode we bound", () => {
    const unlinked: string[] = [];
    const outcome = unlinkOwnedRuntimeSocket(socketPath, 100n, {
      readInode: () => 100n,
      unlink: (target) => unlinked.push(target),
    });

    expect(outcome).toBe("unlinked");
    expect(unlinked).toEqual([socketPath]);
  });

  it("reports an already-gone socket without touching the filesystem", () => {
    const unlinked: string[] = [];
    const outcome = unlinkOwnedRuntimeSocket(socketPath, 100n, {
      readInode: () => null,
      unlink: (target) => unlinked.push(target),
    });

    expect(outcome).toBe("absent");
    expect(unlinked).toEqual([]);
  });

  // A failed unlink used to be reported as "absent", which is the opposite of
  // what happened: the socket file is still there, still ours, and the next
  // brain will probe it as stale. The caller logs the difference.
  it("reports a failed unlink as failed, not absent", () => {
    const outcome = unlinkOwnedRuntimeSocket(socketPath, 100n, {
      readInode: () => 100n,
      unlink: () => { throw new Error("EPERM"); },
    });

    expect(outcome).toBe("failed");
  });

  // ENOENT between the stat and the unlink is the one failure that is not a
  // failure: the path is gone, which is exactly what we were trying to do.
  it("reports an unlink that lost the race to ENOENT as absent", () => {
    const outcome = unlinkOwnedRuntimeSocket(socketPath, 100n, {
      readInode: () => 100n,
      unlink: () => {
        throw Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" });
      },
    });

    expect(outcome).toBe("absent");
  });

  it("falls back to the unconditional unlink when no inode was recorded at bind time", () => {
    const unlinked: string[] = [];
    const outcome = unlinkOwnedRuntimeSocket(socketPath, null, {
      readInode: () => 200n,
      unlink: (target) => unlinked.push(target),
    });

    expect(outcome).toBe("unlinked");
    expect(unlinked).toEqual([socketPath]);
  });

  it("never unlinks a Windows named pipe, which has no directory entry", () => {
    const unlinked: string[] = [];
    const outcome = unlinkOwnedRuntimeSocket(String.raw`\\.\pipe\ade-runtime-abc`, 100n, {
      readInode: () => { throw new Error("must not stat a named pipe"); },
      unlink: (target) => unlinked.push(target),
    });

    expect(outcome).toBe("not_owned");
    expect(unlinked).toEqual([]);
  });
});

describe("formatDiagnosticError", () => {
  it("never prints the fields of a thrown non-Error, which can carry a token", () => {
    // sync.connectToBrain hands the draft's token to the request it builds; a
    // rejection that carried that request used to be JSON.stringify'd whole
    // into launchd.err.log, which `ade report-issue` tails into a report the
    // user is told to paste into a public GitHub issue.
    // Assembled from segments so the working tree never carries a
    // secret-shaped literal the secret scanner would flag (same convention as
    // diagnosticReport.test.ts).
    const fakeAdeToken = ["ade", "live", "9f3c1b7d24a54e6f8c0b1d2e3f4a5b6c"].join("_");
    const fakeSkToken = ["sk", "live", "abcdefghijklmnopqrstuvwxyz"].join("-");
    const thrown = {
      code: "ECONNREFUSED",
      token: fakeAdeToken,
      body: { authorization: `Bearer ${fakeSkToken}` },
    };

    const formatted = formatDiagnosticError(thrown);

    expect(formatted).not.toContain(fakeAdeToken);
    expect(formatted).not.toContain(fakeSkToken);
    // The shape still has to be diagnosable: the errno and the key names that
    // locate the throw site survive.
    expect(formatted).toContain("code=ECONNREFUSED");
    expect(formatted).toContain("token");
  });

  it("redacts a credential that an Error carried in its own message", () => {
    const fakeUrlToken = ["6f1c", "8a2b", "4d9e", "7f30"].join("");
    const formatted = formatDiagnosticError(
      new Error(`connect failed: tcp://127.0.0.1:5051?token=${fakeUrlToken}`),
    );

    expect(formatted).not.toContain(fakeUrlToken);
    expect(formatted).toContain("token=<redacted>");
    // Loopback is the fact a maintainer needs and identifies nobody.
    expect(formatted).toContain("127.0.0.1");
  });

  it("caps a runaway error so one throw cannot bury the log it is written to", () => {
    const formatted = formatDiagnosticError("x".repeat(20_000));

    expect(formatted.length).toBeLessThan(4_200);
    expect(formatted).toMatch(/characters truncated/);
  });

  it("keeps a plain string error and survives a value that throws while described", () => {
    expect(formatDiagnosticError("brain socket vanished")).toBe("brain socket vanished");

    const hostile = new Proxy(
      {},
      {
        ownKeys: () => {
          throw new Error("no keys for you");
        },
        get: () => {
          throw new Error("no fields for you");
        },
      },
    );
    expect(() => formatDiagnosticError(hostile)).not.toThrow();
  });
});

describe("ade proxy", () => {
  it("maps lifecycle and sign-in commands onto the proxy action domain", () => {
    const status = expectExecutePlan(buildCliPlan(["proxy", "status"]));
    expect(status).toMatchObject({
      label: "proxy status",
      machineOnly: true,
      machineAutoStart: true,
      formatter: "proxy-status",
    });
    expect(status.steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "proxy", action: "status", args: {} },
    });

    expect(expectExecutePlan(buildCliPlan(["proxy", "start"])).steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "proxy", action: "ensureRunning", args: {} },
    });
    expect(expectExecutePlan(buildCliPlan(["proxy", "stop"])).steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "proxy", action: "stop", args: {} },
    });
    expect(expectExecutePlan(buildCliPlan([
      "proxy", "login", "--provider", "claude",
    ])).steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "proxy", action: "signIn", args: { provider: "claude" } },
    });
    expect(expectExecutePlan(buildCliPlan(["proxy", "logout", "login-1"])).steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "proxy", action: "signOut", args: { loginId: "login-1" } },
    });
  });

  it("keeps --login-id's value from becoming the proxy subcommand", () => {
    expect(expectExecutePlan(buildCliPlan(["proxy", "--login-id", "abc", "logout"])).steps[0]?.params).toEqual({
      name: "run_ade_action",
      arguments: { domain: "proxy", action: "signOut", args: { loginId: "abc" } },
    });
  });

  it("validates sign-in provider and logout id", () => {
    expect(() => buildCliPlan(["proxy", "login"])).toThrow(/Pass --provider claude or --provider codex/);
    expect(() => buildCliPlan(["proxy", "login", "--provider", "openai"])).toThrow(/claude or codex/);
    expect(() => buildCliPlan(["proxy", "logout"])).toThrow(/login id is required/i);
  });

  it("renders status without exposing credential fields", () => {
    const output = formatOutput({
      installed: true,
      running: true,
      port: 43123,
      version: "7.3.7",
      logins: [{
        loginId: "login-1",
        provider: "codex",
        email: "user@example.test",
        plan: "plus",
        prefix: "sub-0123abcd",
        disabled: true,
      }],
    }, {
      ...baseResolveOpts(),
      projectRoot: null,
      workspaceRoot: null,
      text: true,
    }, "proxy-status");
    expect(output).toContain("DAEX subscription proxy");
    expect(output).toContain("codex · user@example.test · plus · sub-0123abcd · disabled · login-1");
    expect(output).not.toContain("apiKey");
    expect(output).not.toContain("managementKey");
  });
});

describe("ade providers accounts", () => {
  const textOpts = {
    ...baseResolveOpts(),
    projectRoot: null,
    workspaceRoot: null,
    text: true,
  };

  it("maps every subcommand onto the provider_instances action domain", () => {
    expect(
      expectExecutePlan(buildCliPlan(["providers", "accounts", "list"])).steps[0]?.params,
    ).toEqual({
      name: "run_ade_action",
      arguments: { domain: "provider_instances", action: "list", args: {} },
    });

    expect(
      expectExecutePlan(buildCliPlan([
        "providers", "accounts", "list", "--provider", "claude",
      ])).steps[0]?.params,
    ).toEqual({
      name: "run_ade_action",
      arguments: { domain: "provider_instances", action: "list", args: { provider: "claude" } },
    });

    expect(
      expectExecutePlan(buildCliPlan([
        "providers", "accounts", "add", "--provider", "codex", "--accent", "#3b82f6",
      ])).steps[0]?.params,
    ).toEqual({
      name: "run_ade_action",
      arguments: {
        domain: "provider_instances",
        action: "create",
        args: { provider: "codex", accentColor: "#3b82f6" },
      },
    });

    expect(
      expectExecutePlan(buildCliPlan([
        "providers", "accounts", "default", "--instance", "work",
      ])).steps[0]?.params,
    ).toEqual({
      name: "run_ade_action",
      arguments: { domain: "provider_instances", action: "setDefault", args: { id: "work" } },
    });

    expect(
      expectExecutePlan(buildCliPlan([
        "providers", "accounts", "remove", "--instance", "work",
      ])).steps[0]?.params,
    ).toEqual({
      name: "run_ade_action",
      arguments: { domain: "provider_instances", action: "remove", args: { id: "work" } },
    });

    expect(
      expectExecutePlan(buildCliPlan(["providers", "actions"])).steps[0]?.params,
    ).toEqual({ name: "list_ade_actions", arguments: { domain: "provider_instances" } });

    // Adding, removing and re-pointing sign-ins are the user's: their terminal
    // asserts the operator role; reading the list does not need it.
    for (const args of [
      ["providers", "accounts", "add", "--provider", "codex"],
      ["providers", "accounts", "default", "--instance", "work"],
      ["providers", "accounts", "remove", "--instance", "work"],
    ]) expect(expectExecutePlan(buildCliPlan(args)).connectRole, args.join(" ")).toBe("cto");
    expect(expectExecutePlan(buildCliPlan(["providers", "accounts", "list"])).connectRole).toBeUndefined();
  });

  it("requires the inputs each mutation cannot invent, and refuses names", () => {
    expect(() => buildCliPlan(["providers", "accounts", "add", "--label", "Work"]))
      .toThrow(/--provider claude\|codex/);
    // Accounts have no names any more: adding one with a label is refused.
    expect(() => buildCliPlan(["providers", "accounts", "add", "--provider", "claude", "--label", "Work"]))
      .toThrow(/drop --label/i);
    expect(() => buildCliPlan(["providers", "accounts", "rename", "--instance", "work", "--label", "Work (EU)"]))
      .toThrow(/no names to change/i);
    expect(() => buildCliPlan(["providers", "accounts", "remove"]))
      .toThrow(/account id is required/i);
    expect(() => buildCliPlan(["providers", "accounts", "sync"]))
      .toThrow(/list, add, remove, default, login, or refresh/);
  });

  it("--json is the default and --text renders the account table and the login command", () => {
    const instances = [
      {
        id: "claude",
        provider: "claude",
        label: "Default",
        configHome: "/home/me/.claude",
        isDefault: true,
        createdAt: new Date(0).toISOString(),
        signedIn: true,
        account: { email: "me@example.com" },
      },
      {
        id: "work",
        provider: "claude",
        label: "Work",
        configHome: "/home/me/.ade/provider-homes/claude/work",
        isDefault: false,
        createdAt: new Date(1).toISOString(),
        signedIn: false,
      },
    ];

    const json = formatOutput(instances, { ...textOpts, text: false }, "provider-accounts");
    expect(JSON.parse(json)).toEqual(instances);

    const table = formatOutput(instances, textOpts, "provider-accounts");
    expect(table).toContain("work");
    expect(table).toContain("me@example.com");
    expect(table).toContain("/home/me/.ade/provider-homes/claude/work");

    const created = formatOutput(
      {
        instance: instances[1],
        loginCommand: {
          command: "/usr/local/bin/claude",
          args: ["auth", "login"],
          env: { CLAUDE_CONFIG_DIR: "/home/me/.ade/provider-homes/claude/work" },
        },
      },
      textOpts,
      "provider-accounts",
    );
    expect(created).toContain("Sign in by running:");
    expect(created).toContain(
      "CLAUDE_CONFIG_DIR=/home/me/.ade/provider-homes/claude/work /usr/local/bin/claude auth login",
    );

    const removed = formatOutput(
      { removed: true, configHome: "/home/me/.ade/provider-homes/claude/work" },
      textOpts,
      "provider-accounts",
    );
    expect(removed).toContain("still on disk at /home/me/.ade/provider-homes/claude/work");

    const empty = formatOutput([], textOpts, "provider-accounts");
    expect(empty).toContain("no provider accounts found");
  });

  it("lines the account table up when a label holds wide characters", () => {
    // A CJK label renders two terminal columns per glyph while `.length`
    // counts one, so a code-unit-measured table shifted every column after it.
    const table = formatOutput(
      [
        {
          id: "claude",
          provider: "claude",
          label: "Default",
          configHome: "/home/me/.claude",
          isDefault: true,
          signedIn: false,
        },
        {
          id: "wide",
          provider: "claude",
          label: "LV Ünïcode Ω 空 space",
          configHome: "/home/me/.ade/provider-homes/claude/wide",
          isDefault: false,
          signedIn: false,
        },
      ],
      textOpts,
      "provider-accounts",
    );
    const lines = table.split("\n");
    const widthOf = (line: string): number => stringWidth(line.replace(/\s+$/, ""));
    const ruleWidth = widthOf(lines[1] ?? "");
    for (const line of lines) {
      // Every row's "config home" column starts at the same terminal cell.
      const home = line.indexOf("/home/me");
      if (home < 0) continue;
      expect(stringWidth(line.slice(0, home))).toBe(
        stringWidth((lines[2] ?? "").slice(0, (lines[2] ?? "").indexOf("/home/me"))),
      );
    }
    expect(ruleWidth).toBeGreaterThan(0);
  });

  it("renders the wrapped payloads default and login actually return", () => {
    const instance = {
      id: "work",
      provider: "claude",
      label: "work@example.com",
      configHome: "/home/me/.ade/provider-homes/claude/work",
      isDefault: true,
      createdAt: new Date(1).toISOString(),
      signedIn: true,
      account: { email: "work@example.com" },
    };

    // setDefault / setAccent answer { instance } — never a bare instance and
    // never a list. Falling through to the table branch printed
    // "(no provider accounts found)" after a change that had succeeded.
    const renamed = formatOutput({ instance }, textOpts, "provider-accounts");
    expect(renamed).toContain("DAEX provider account");
    expect(renamed).toContain("work@example.com");
    expect(renamed).not.toContain("no provider accounts found");

    // loginCommand answers { loginCommand }.
    const login = formatOutput(
      {
        loginCommand: {
          command: "/usr/local/bin/claude",
          args: ["auth", "login"],
          env: { CLAUDE_CONFIG_DIR: "/home/me/.ade/provider-homes/claude/work" },
        },
      },
      textOpts,
      "provider-accounts",
    );
    expect(login).toContain("Sign in by running:");
    expect(login).toContain(
      "CLAUDE_CONFIG_DIR=/home/me/.ade/provider-homes/claude/work /usr/local/bin/claude auth login",
    );
    expect(login).not.toContain("no provider accounts found");

    // getSettings / setSettings answer { settings }.
    const settings = formatOutput(
      { settings: { smartBalance: true, autoStartWindows: false } },
      textOpts,
      "provider-accounts",
    );
    expect(settings).toContain("smart balance");
    expect(settings).toContain("on");
    expect(settings).not.toContain("no provider accounts found");
  });
});

describe("ade usage limits", () => {
  it("falls back to the full snapshot when an older host has no getUsageLimits action", () => {
    const previousChat = process.env.ADE_CHAT_SESSION_ID;
    process.env.ADE_CHAT_SESSION_ID = "chat-1";
    try {
      const plan = expectExecutePlan(buildCliPlan(["usage", "limits"]));
      expect(plan.steps[0]).toMatchObject({
        key: "limits",
        params: {
          name: "run_ade_action",
          arguments: { domain: "usage", action: "getUsageLimits", args: { chatSessionId: "chat-1" } },
        },
        optional: true,
      });
      const snapshotStep = plan.steps[1]!;
      expect(snapshotStep.params).toMatchObject({
        name: "run_ade_action",
        arguments: { domain: "usage", action: "getUsageSnapshot", args: {} },
      });
      // A host that answered the new action skips the snapshot step.
      const limitsReport = { domain: "usage", action: "getUsageLimits", result: { accounts: [] } };
      expect(snapshotStep.skipWhen?.({ limits: limitsReport })).toBe(true);
      // The fallback keeps the asking chat's account, as the host's own
      // report would have.
      const chatStep = plan.steps[2]!;
      expect(chatStep).toMatchObject({
        key: "chat",
        params: {
          name: "run_ade_action",
          arguments: { domain: "chat", action: "getSessionSummary", argsList: ["chat-1"] },
        },
        optional: true,
      });
      expect(chatStep.skipWhen?.({ limits: limitsReport })).toBe(true);
      // One that did not gets the same report built locally from the snapshot.
      const report = plan.shapeResult?.({
        limits: undefined,
        snapshot: {
          domain: "usage",
          action: "getUsageSnapshot",
          result: {
            accounts: [{
              id: "claude:claude-2",
              provider: "claude",
              instanceId: "claude-2",
              email: "work@example.com",
              machines: [],
            }],
            windows: [{
              provider: "claude",
              windowType: "weekly",
              accountId: "claude:claude-2",
              percentUsed: 40,
              resetsAt: "2030-01-01T00:00:00.000Z",
              resetsInMs: 1,
            }],
            lastPolledAt: "2026-10-23T11:55:00.000Z",
          },
        },
        chat: { provider: "claude", instanceId: "claude-2" },
      }) as {
        chat: { provider: string; instanceId: string } | null;
        accounts: Array<{ instanceId: string | null; thisChat: boolean; windows: Array<{ percentLeft: number }> }>;
      };
      expect(report.accounts).toHaveLength(1);
      expect(report.accounts[0]?.instanceId).toBe("claude-2");
      expect(report.accounts[0]?.windows[0]?.percentLeft).toBe(60);
      expect(report.chat).toEqual({ provider: "claude", instanceId: "claude-2" });
      expect(report.accounts[0]?.thisChat).toBe(true);
    } finally {
      if (previousChat === undefined) delete process.env.ADE_CHAT_SESSION_ID;
      else process.env.ADE_CHAT_SESSION_ID = previousChat;
    }
  });
});

describe("--machine targeting", () => {
  it("refuses --machine on a command that can only run here, and keeps it on a targetable one", () => {
    // Left in place, the flag used to be ignored and the answer read as the
    // other machine's.
    // The refusal names what does run there.
    expect(() => extractMachineTargeting(parseCliArgs(["providers", "accounts", "list", "--machine", "Studio"])))
      .toThrow(/providers status --machine/);
    const targeted = extractMachineTargeting(parseCliArgs(["lanes", "list", "--machine", "Studio"]));
    expect(targeted.command).toEqual(["lanes", "list"]);
    expect(targeted.options.machine).toBe("Studio");
    // Every spelling of the lane screen targets a machine, not only the Mac one.
    for (const screen of ["screen", "mac-desktop", "windows-desktop"]) {
      expect(extractMachineTargeting(parseCliArgs([screen, "status", "--machine", "Studio"])).options.machine).toBe("Studio");
    }
    // A send for a chat on another machine is made on that machine, which fires it.
    const draft = extractMachineTargeting(parseCliArgs(["drafts", "schedule", "d1", "--in", "1h", "--target", "c1", "--machine", "Studio"]));
    expect(draft.options.machine).toBe("Studio");
    expect(draft.command).not.toContain("--machine");
    // A command whose own --machine means something else keeps its flag.
    expect(extractMachineTargeting(parseCliArgs(["machines", "rename", "--machine", "Studio", "New"])).options.machine)
      .toBeUndefined();
    // A move's --machine names its destination: the move runs here and its
    // plan carries the machine, instead of being sent to that machine bare.
    for (const sub of ["move", "handoff"]) {
      const move = extractMachineTargeting(parseCliArgs(["chat", sub, "chat-1", "--machine", "Studio"]));
      expect(move.options.machine).toBeUndefined();
      expect(move.command).toEqual(["chat", sub, "chat-1", "--machine", "Studio"]);
    }
    const movePlan = expectExecutePlan(buildCliPlan(
      extractMachineTargeting(parseCliArgs(["chat", "move", "chat-1", "--machine", "Studio"])).command,
    ));
    expect(JSON.stringify(movePlan.steps)).toContain("\"Studio\"");
    expect(() => extractMachineTargeting(parseCliArgs(["chat", "move", "--status", "b-1", "--machine", "Studio"])))
      .toThrow(/names the destination of a move/);
    // A --machine before the verb targets the command: it is sent to Studio,
    // which hands chat-1 off on that machine.
    const sent = extractMachineTargeting(parseCliArgs(["chat", "--machine", "Studio", "handoff", "chat-1"]));
    expect(sent.options.machine).toBe("Studio");
    expect(sent.command).toEqual(["chat", "handoff", "chat-1"]);
    // A value that happens to read `--machine` is a value, not targeting.
    const secret = extractMachineTargeting(parseCliArgs(["secrets", "set", "TOKEN", "--value", "--machine"]));
    expect(secret.command).toEqual(["secrets", "set", "TOKEN", "--value", "--machine"]);
    // `secrets list|copy` read or copy that machine's copy of the project; the rest stay here.
    expect(extractMachineTargeting(parseCliArgs(["secrets", "list", "--machine", "Studio"])).options.machine).toBe("Studio");
    expect(() => extractMachineTargeting(parseCliArgs(["secrets", "set", "TOKEN", "--value", "x", "--machine", "Studio"])))
      .toThrow(/secrets list --machine/);
  });

  // A read whose verb a value flag hid is targeted and handed on as its
  // verb-first twin: the same machine, the same argv for the run there.
  it.each([
    [["chat", "--session", "chat-1", "read", "--machine", "Studio"], ["chat", "read", "--session", "chat-1", "--machine", "Studio"]],
    [["providers", "--provider", "claude", "status", "--machine", "Studio"], ["providers", "status", "--provider", "claude", "--machine", "Studio"]],
  ])("targets %j as %j", (typed, twin) => {
    const targeted = extractMachineTargeting(parseCliArgs(typed));
    expect(targeted).toEqual(extractMachineTargeting(parseCliArgs(twin)));
    expect(targeted.command).toEqual(twin.slice(0, -2));
    expect(targeted.options.machine).toBe("Studio");
    expect(() => buildCliPlan(targeted.command)).not.toThrow();
  });

  // The allow-list checks the verb that is planned: the word the builder
  // reads as the verb, even when another reader takes it as a flag's value.
  it.each([
    [["secrets", "--reason", "rm", "list", "--name", "K", "--machine", "Studio"], /secrets list --machine/],
    [["providers", "--provider", "accounts", "status", "--machine", "Studio"], /providers status --machine/],
    [["providers", "--zz", "STATUS", "actions", "--machine", "Studio"], /providers status --machine/],
    [["files", "--path", "write", "push", "--machine", "Studio"], /files push --machine/],
  ])("refuses %j for another machine", (typed, refusal) => {
    expect(() => extractMachineTargeting(parseCliArgs(typed))).toThrow(refusal);
  });
});

describe("--instance threads a provider account into chat launches", () => {
  // The spawn-lineage flags are read before the --instance rule, so an ambient
  // parent session id would answer these commands with the lineage usage error
  // instead of the one under test.
  useNoAmbientChatSession();

  it("carries instanceId into chat create and both ade new chat modes", () => {
    const create = expectStaticPlan(buildCliPlan([
      "chat", "create",
      "--lane", "lane-1",
      "--provider", "claude",
      "--model", "claude-opus-5-5",
      "--instance", "work",
      "--print-config",
    ]));
    expect((create.value as { input: Record<string, unknown> }).input.instanceId).toBe("work");

    const chatMode = expectStaticPlan(buildCliPlan([
      "new", "chat",
      "--mode", "chat",
      "--lane", "lane-1",
      "--provider", "claude",
      "--model", "claude-opus-5-5",
      "--instance", "work",
      "--print-config",
    ]));
    expect((chatMode.value as { launch: Record<string, unknown> }).launch.instanceId).toBe("work");

    const cliMode = expectStaticPlan(buildCliPlan([
      "new", "chat",
      "--mode", "cli",
      "--lane", "lane-1",
      "--provider", "codex",
      "--model", "openai/gpt-5.6-sol",
      "--instance", "work",
      "--print-config",
    ]));
    expect((cliMode.value as { launch: Record<string, unknown> }).launch.instanceId).toBe("work");
  });

  it("rejects --instance for providers that have one identity per machine", () => {
    expect(() => buildCliPlan([
      "new", "chat", "--mode", "cli", "--lane", "lane-1", "--provider", "cursor", "--instance", "work",
    ])).toThrow(/single identity per machine/);
    expect(() => buildCliPlan([
      "chat", "create", "--lane", "lane-1", "--provider", "droid", "--instance", "work",
    ])).toThrow(/single identity per machine/);
  });

  it("applies one provider check to every launch command", () => {
    // `ade new`, `ade shell start-cli`, and `ade chat create` all
    // read the selectors through the same helper, so the provider they
    // validate against cannot drift apart between them.
    const launches = [
      ["new", "chat", "--mode", "chat", "--lane", "lane-1", "--provider", "opencode", "--instance", "work"],
      ["shell", "start-cli", "opencode", "--lane", "lane-1", "--instance", "work"],
      ["chat", "create", "--lane", "lane-1", "--provider", "opencode", "--instance", "work"],
    ];
    for (const args of launches) {
      expect(() => buildCliPlan([...args])).toThrow(/single identity per machine/);
    }
  });

  it("checks the provider chat create was actually given, whatever its casing", () => {
    expect(() => buildCliPlan([
      "chat", "create", "--lane", "lane-1", "--provider", "Cursor", "--instance", "work",
    ])).toThrow(/single identity per machine/);
  });

  it("omits instanceId entirely when no account is named", () => {
    const create = expectStaticPlan(buildCliPlan([
      "chat", "create",
      "--lane", "lane-1",
      "--provider", "claude",
      "--model", "claude-opus-5-5",
      "--print-config",
    ]));
    expect((create.value as { input: Record<string, unknown> }).input)
      .not.toHaveProperty("instanceId");
  });
});

/** A saved Custom provider, as Settings › Providers › Custom providers stores it. */
const OPUS_WORK_PROVIDER = {
  id: "hp_opus_work",
  name: "Opus work",
  harness: "claude",
  source: { kind: "account", provider: "claude", instanceId: "work" },
  model: "claude-opus-5-5",
};

/** Runs `fn` with this machine's account settings cache holding `presets`. */
function withSavedCustomProviders(presets: Record<string, unknown>[], fn: (adeHome: string) => void): void {
  const adeHome = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-custom-providers-"));
  try {
    fs.writeFileSync(path.join(adeHome, "account-settings.json"), JSON.stringify({
      settings: { "all\u0000harnessPresets": { value: presets } },
    }));
    withEnv({ ADE_HOME: adeHome, ADE_CHAT_SESSION_ID: undefined }, () => fn(adeHome));
  } finally {
    fs.rmSync(adeHome, { recursive: true, force: true });
  }
}

describe("--custom-provider and --credential thread a harness brain into chat launches", () => {
  it("carries a Custom provider's id into chat create and both ade new chat modes", () => {
    withSavedCustomProviders([OPUS_WORK_PROVIDER], () => {
      const pick = ["--custom-provider", "Opus work", "--model", "claude-opus-5-5", "--no-parent", "--print-config"];
      const create = expectStaticPlan(buildCliPlan(["chat", "create", "--lane", "lane-1", "--provider", "claude", ...pick]));
      expect((create.value as { input: Record<string, unknown> }).input.presetId).toBe("hp_opus_work");

      const chatMode = expectStaticPlan(buildCliPlan(["new", "chat", "--mode", "chat", "--lane", "lane-1", ...pick]));
      expect((chatMode.value as { launch: Record<string, unknown> }).launch).toMatchObject({
        presetId: "hp_opus_work",
        provider: "claude",
      });

      // CLI mode sends the same id; the locked gate for grok/cursor/copilot/kimi
      // is applied by the runtime that owns the lane, not by argument parsing.
      const cliMode = expectStaticPlan(buildCliPlan(["new", "chat", "--mode", "cli", "--lane", "lane-1", ...pick]));
      expect((cliMode.value as { launch: Record<string, unknown> }).launch.presetId).toBe("hp_opus_work");

      // A Custom provider runs one model and one harness; the old flag is gone.
      expect(() => buildCliPlan([
        "chat", "create", "--lane", "lane-1", "--custom-provider", "Opus work",
        "--model", "openai/gpt-5.6-sol", "--no-parent",
      ])).toThrow(/runs claude-opus-5-5, not openai\/gpt-5\.6-sol/);
      expect(() => buildCliPlan([
        "chat", "create", "--lane", "lane-1", "--provider", "codex", "--custom-provider", "Opus work",
        "--model", "claude-opus-5-5", "--no-parent",
      ])).toThrow(/--provider claude/);
      expect(() => buildCliPlan([
        "chat", "create", "--lane", "lane-1", "--provider", "claude", "--preset", "hp_opus_work",
        "--model", "claude-opus-5-5", "--no-parent",
      ])).toThrow(/--preset is gone/);
    });
  });

  it("carries credentialId for a key with no preset around it", () => {
    const create = expectStaticPlan(buildCliPlan([
      "chat", "create",
      "--lane", "lane-1",
      "--provider", "claude",
      "--model", "claude-opus-5-5",
      "--credential", "openrouter",
      "--no-parent",
      "--print-config",
    ]));
    const input = (create.value as { input: Record<string, unknown> }).input;
    expect(input.credentialId).toBe("openrouter");
    expect(input).not.toHaveProperty("presetId");
  });

  it("previews a credential launch through the shared resolver without exposing its key", () => {
    const adeHome = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-credential-preview-"));
    try {
      const secretsDir = path.join(adeHome, "secrets");
      fs.mkdirSync(secretsDir, { recursive: true });
      const store = new EncryptedFileCredentialStore({ secretsDir });
      store.setSync("ai.api_key.anthropic#work.v1", "sk-preview-secret");
      store.setSync("ai.api_credentials.index.v1", JSON.stringify([{
        provider: "anthropic",
        credentialId: "work",
        label: "Work",
        baseUrl: "https://openrouter.ai/api/v1",
        source: "store",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }]));

      withEnv({ ADE_HOME: adeHome }, () => {
        const value = expectStaticPlan(buildCliPlan([
          "chat", "create", "--lane", "lane-1", "--provider", "claude",
          "--credential", "work", "--model", "user/model", "--no-parent", "--print-config",
        ])).value as { resolved: Record<string, unknown> };
        expect(value.resolved.model).toBe("user/model");
        expect(value.resolved.env).toMatchObject({
          ANTHROPIC_AUTH_TOKEN: "<redacted>",
          ANTHROPIC_BASE_URL: "https://openrouter.ai/api",
          ANTHROPIC_API_KEY: "",
        });
        expect(JSON.stringify(value)).not.toContain("sk-preview-secret");
      });
    } finally {
      fs.rmSync(adeHome, { recursive: true, force: true });
    }
  });

  it("omits a gated CLI Custom provider's env from print-config", () => {
    withSavedCustomProviders([{
      id: "hp_grok",
      name: "Grok",
      harness: "grok",
      source: { kind: "subscription", provider: "grok" },
      model: "user/model",
    }], () => {
      const value = expectStaticPlan(buildCliPlan([
        "new", "chat", "--mode", "cli", "--lane", "lane-1", "--provider", "grok",
        "--custom-provider", "hp_grok", "--model", "user/model", "--no-parent", "--print-config",
      ])).value as { launch: Record<string, unknown> };
      expect(value.launch.presetId).toBe("hp_grok");
      expect(value.launch.model).toBe("user/model");
      expect(value.launch.modelId).toBe("user/model");
      expect(value.launch).not.toHaveProperty("env");
    });
  });

  it("refuses a Custom provider and a key at once rather than guessing which brain was meant", () => {
    expect(() => buildCliPlan([
      "chat", "create", "--lane", "lane-1", "--provider", "claude", "--model", "claude-opus-5-5",
      "--custom-provider", "Opus work", "--credential", "openrouter", "--no-parent",
    ])).toThrow(/Pass at most one/);
    expect(() => buildCliPlan([
      "new", "chat", "--mode", "cli", "--lane", "lane-1", "--provider", "claude", "--model", "claude-opus-5-5",
      "--custom-provider", "Opus work", "--credential", "openrouter",
    ])).toThrow(/Pass at most one/);
  });

  it("omits both entirely when no brain is named", () => {
    const create = expectStaticPlan(buildCliPlan([
      "chat", "create",
      "--lane", "lane-1",
      "--provider", "claude",
      "--model", "claude-opus-5-5",
      "--no-parent",
      "--print-config",
    ]));
    const input = (create.value as { input: Record<string, unknown> }).input;
    expect(input).not.toHaveProperty("presetId");
    expect(input).not.toHaveProperty("credentialId");
  });

  it("shows the same resolved Custom provider env and model in chat and CLI dry-runs", () => {
    const adeHome = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-preview-home-"));
    const providerHome = path.join(adeHome, "provider-homes", "claude", "work");
    const preset = {
      id: "hp_preview",
      name: "Preview",
      harness: "claude",
      source: { kind: "account", provider: "claude", instanceId: "work" },
      model: "gateway/claude-fable",
      subagentModel: "inherit",
      agentOverrides: {},
      permissionMode: "plan",
      accentColor: "#7c5ce0",
      logo: { kind: "ade" },
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
    };
    try {
      fs.mkdirSync(path.dirname(providerHome), { recursive: true });
      fs.writeFileSync(path.join(adeHome, "account-settings.json"), JSON.stringify({
        settings: {
          "all\u0000harnessPresets": { value: [preset] },
        },
      }));
      fs.writeFileSync(path.join(adeHome, "provider-instances.json"), JSON.stringify({
        version: 1,
        instances: [{
          id: "work",
          provider: "claude",
          label: "Work",
          configHome: providerHome,
          createdAt: new Date(1).toISOString(),
        }],
        defaults: { claude: "work" },
        settings: {},
        presetBindings: [],
      }));

      withEnv({ ADE_HOME: adeHome, ADE_CHAT_SESSION_ID: undefined }, () => {
        const chat = expectStaticPlan(buildCliPlan([
          "chat", "create", "--lane", "lane-1", "--provider", "claude",
          "--custom-provider", "Preview", "--model", "gateway/claude-fable", "--no-parent", "--print-config",
        ])).value as { resolved: Record<string, unknown> };
        const cli = expectStaticPlan(buildCliPlan([
          "new", "chat", "--mode", "cli", "--lane", "lane-1", "--provider", "claude",
          "--custom-provider", "Preview", "--model", "gateway/claude-fable", "--no-parent", "--print-config",
        ])).value as { launch: Record<string, unknown> };

        expect(chat.resolved.model).toBe("gateway/claude-fable");
        expect(cli.launch.model).toBe("gateway/claude-fable");
        expect(cli.launch.modelId).toBe("gateway/claude-fable");
        expect(chat.resolved.env).toEqual({ CLAUDE_CONFIG_DIR: providerHome });
        expect(cli.launch.env).toEqual({ CLAUDE_CONFIG_DIR: providerHome });

        const instanceChat = expectStaticPlan(buildCliPlan([
          "chat", "create", "--lane", "lane-1", "--provider", "claude",
          "--instance", "work", "--model", "user/model", "--no-parent", "--print-config",
        ])).value as { resolved: Record<string, unknown> };
        const instanceCli = expectStaticPlan(buildCliPlan([
          "new", "chat", "--mode", "cli", "--lane", "lane-1", "--provider", "claude",
          "--instance", "work", "--model", "user/model", "--no-parent", "--print-config",
        ])).value as { launch: Record<string, unknown> };
        expect(instanceChat.resolved.model).toBe("user/model");
        expect(instanceCli.launch.model).toBe("user/model");
        expect(instanceChat.resolved.env).toEqual({ CLAUDE_CONFIG_DIR: providerHome });
        expect(instanceCli.launch.env).toEqual({ CLAUDE_CONFIG_DIR: providerHome });
      });
    } finally {
      fs.rmSync(adeHome, { recursive: true, force: true });
    }
  });
});

describe("tracked CLI session titles follow the merged provider", () => {
  const argumentsOf = (argv: string[]): Record<string, unknown> => {
    // These cases cover title precedence. Pin a supported mode so the `shell`
    // pseudo-provider does not make the changed agent-provider default part of
    // this unrelated contract.
    const plan = buildCliPlan([...argv, "--permissions", "default"]);
    if (plan.kind !== "execute") throw new Error(`expected an execute plan, got ${plan.kind}`);
    for (const step of plan.steps) {
      const raw = step.params;
      const params = (typeof raw === "function" ? raw({}) : raw) as
        | { name?: unknown; arguments?: Record<string, unknown> }
        | undefined;
      if (params?.name === "start_cli_session") return params.arguments ?? {};
    }
    throw new Error("plan has no start_cli_session step");
  };

  it("titles `shell start-cli` from the provider --arg won the merge with", () => {
    expect(argumentsOf(["shell", "start-cli", "shell", "--lane", "lane-1"]).title).toBe("Shell");
    expect(
      argumentsOf([
        "shell", "start-cli", "shell", "--lane", "lane-1", "--no-parent",
        "--arg", "provider=codex", "--model", "openai/gpt-5.6-sol",
      ]).title,
    ).toBe("Codex");
  });

  it("titles `new chat --mode cli` from the merged provider too", () => {
    expect(
      argumentsOf([
        "new", "chat", "--mode", "cli", "--lane", "lane-1", "--provider", "shell",
      ]).title,
    ).toBe("Shell");
    expect(
      argumentsOf([
        "new", "chat", "--mode", "cli", "--lane", "lane-1", "--provider", "shell",
        "--no-parent", "--arg", "provider=codex", "--model", "openai/gpt-5.6-sol",
      ]).title,
    ).toBe("Codex");
  });

  it("keeps an explicit title from either channel", () => {
    expect(
      argumentsOf([
        "shell", "start-cli", "shell", "--lane", "lane-1", "--title", "Deploy box",
        "--no-parent", "--arg", "provider=codex", "--model", "openai/gpt-5.6-sol",
      ]).title,
    ).toBe("Deploy box");
    expect(
      argumentsOf([
        "shell", "start-cli", "shell", "--lane", "lane-1", "--arg", "title=Deploy box",
      ]).title,
    ).toBe("Deploy box");
  });
});

describe("findFlagName", () => {
  it("returns the matched flag NAME for a bare and a joined spelling", () => {
    expect(findFlagName(["--type", "subagent"], ["--type", "--spawn-type"])).toBe("--type");
    expect(findFlagName(["--type=subagent"], ["--type", "--spawn-type"])).toBe("--type");
    expect(findFlagName(["--spawn-type=peer"], ["--type", "--spawn-type"])).toBe("--spawn-type");
  });

  it("does not match a longer flag that merely starts with the name", () => {
    expect(findFlagName(["--typeface", "serif"], ["--type"])).toBeNull();
  });

  it("returns null when no spelling is written", () => {
    expect(findFlagName(["--provider", "codex"], ["--type", "--chat-parent"])).toBeNull();
  });
});

describe("ade github issue writes", () => {
  // GitHub numbers issues and pull requests from one sequence and `/issues`
  // accepts both, so every issue write reads the number first and refuses a
  // pull request before anything is sent.
  const writeStep = (argv: string[]) => {
    const plan = buildCliPlan(["github", "issue", ...argv, "--repo", "arul28/ADE"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") throw new Error("expected an execute plan");
    const read = plan.steps.find((step) => step.key === "current");
    const write = plan.steps.find((step) => step.key === "result");
    expect(read, "the issue is read before the write").toBeTruthy();
    expect(write).toBeTruthy();
    return (current: Record<string, unknown>) => (typeof write!.params === "function"
      ? write!.params({ current })
      : write!.params) as { arguments: { action: string; args: Record<string, unknown> } };
  };

  it.each([
    ["close", ["close", "12"], "updateIssue"],
    ["edit", ["edit", "12", "--title", "New title"], "updateIssue"],
    ["label", ["label", "12", "--add", "bug"], "updateIssue"],
    ["comment", ["comment", "12", "Fixed in main"], "commentOnIssue"],
  ])("%s refuses a pull request and writes to an issue", (_name, argv, action) => {
    const send = writeStep(argv);
    expect(() => send({ number: 12, pull_request: { url: "https://api.github.com/repos/arul28/ADE/pulls/12" } }))
      .toThrow(/#12 is a pull request, not an issue/);
    const params = send({ number: 12, labels: [], assignees: [] });
    expect(params.arguments.action).toBe(action);
    expect(params.arguments.args).toMatchObject({ owner: "arul28", name: "ADE", number: 12 });
  });

  it.each([
    ["sub-issue", ["sub-issue", "12", "acme/app#10"]],
    ["create --parent", ["create", "--title", "Child", "--parent", "acme/app#10"]],
  ])("%s refuses an issue from another repository", (_name, argv) => {
    const plan = buildCliPlan(["github", "issue", ...argv, "--repo", "arul28/ADE"]);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    const write = plan.steps.find((step) => step.key === "result");
    expect(typeof write?.params).toBe("function");
    expect(() => (write!.params as (values: Record<string, unknown>) => unknown)({}))
      .toThrow(/is in acme\/app, but the issue is in arul28\/ADE/);
  });

  it("refuses a write when the issue cannot be read", () => {
    const send = writeStep(["close", "12"]);
    expect(() => send(null as unknown as Record<string, unknown>)).toThrow(/was not found, or DAEX could not read it/);
  });
});

describe("daex cloud list and cloud status output", () => {
  const textOpts = () => ({ ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: true });
  const jsonOpts = () => ({ ...baseResolveOpts(), projectRoot: null, workspaceRoot: null, text: false, json: true });
  const box = (overrides: Record<string, unknown>) => ({
    instanceId: "m2fsc6ip2a",
    name: "Box",
    state: "running",
    type: "box",
    size: "Medium",
    hoursRate: 1,
    sleep: { state: "pending" },
    ...overrides,
  });

  it.each([
    ["an awake Linux computer whose idle sleep is not on yet", box({}), true],
    ["a sleeping Linux computer", box({ state: "asleep" }), false],
    ["a Linux computer with idle sleep on", box({ sleep: { state: "auto" } }), false],
    ["a running Cloud Mac", box({ instanceId: "mac10367a7bd437416ab35d5c6c92468e75", hoursRate: null }), false],
    ["a stopped Cloud Mac", box({ instanceId: "mac10367a7bd437416ab35d5c6c92468e75", state: "stopped", hoursRate: null }), false],
  ])("cloud list says sleep pending only for %s when it applies", (_label, machine, pending) => {
    const text = formatOutput({ machines: [machine], runningCount: 1 }, textOpts(), "cloud-list");
    expect(text.includes("sleep pending")).toBe(pending);
  });

  it.each([
    ["before Pricing v3", null, 900, "0.9 credits used"],
    ["under Pricing v3", { creditScale: 10 }, 42_950, "429 credits used"],
  ])("cloud list shows a computer's credit spend %s", (_label, pricing, usedMilli, shown) => {
    const account = pricing ? { pricing } : undefined;
    const text = formatOutput({ machines: [box({ sleep: { state: "auto" }, usedMilli })], runningCount: 1, ...(account ? { account } : {}) }, textOpts(), "cloud-list");
    expect(text).toContain(shown);
  });

  it("cloud status --json adds the credits --text prints and keeps every raw field", () => {
    const status = {
      hours: { included: 2000, used: 288.615, left: 1711.385, state: "none" },
      credits: { iphonePerMinute: 0.5 },
      pricing: { creditScale: 10, sizes: [] },
      mac: { label: "Mac", ratePerMinute: 0.5 },
      sizes: [{ id: "small", hoursRate: 0 }, { id: "large", hoursRate: 2.5 }],
    };
    const parsed = JSON.parse(formatOutput(status, jsonOpts(), "cloud-status"));
    expect(parsed.hours).toEqual(status.hours);
    expect(parsed.sizes).toEqual(status.sizes);
    expect(parsed.credits).toMatchObject({
      iphonePerMinute: 0.5,
      unit: "credits",
      scale: 10,
      included: 20000,
      left: 17113,
      used: 2886,
      iphoneRatePerMinute: 5,
      macRatePerMinute: 5,
      sizes: [{ id: "small", ratePerHour: 0 }, { id: "large", ratePerHour: 25 }],
    });
    // The same "left" the text prints.
    expect(formatOutput(status, textOpts(), "cloud-status")).toContain("17,113 of 20,000 left");
  });

  it.each([
    ["a brain before Pricing v3 keeps credits at scale 1", undefined, { included: 100, used: 0.35, left: 99.65 }, { scale: 1, included: 100, left: 99.6, used: 0.3 }],
    // The server holds `left` at 0 once extra or earned credits carry use past the plan's; `used` keeps counting.
    ["use past the plan's credits counts every credit used", undefined, { included: 100, used: 125, left: 0 }, { scale: 1, included: 100, left: 0, used: 125 }],
    ["use past the plan's credits under Pricing v3", { creditScale: 10 }, { included: 100, used: 125, left: 0 }, { scale: 10, included: 1000, left: 0, used: 1250 }],
  ])("cloud status --json: %s", (_label, pricing, hours, credits) => {
    const parsed = JSON.parse(formatOutput({ hours, credits: { iphonePerMinute: 0.5 }, ...(pricing ? { pricing } : {}) }, jsonOpts(), "cloud-status"));
    expect(parsed.credits).toMatchObject(credits);
  });
});
