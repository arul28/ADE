/* @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdeAccountStatus, RemoteRuntimeConnectionStatus } from "../../../shared/types";
import type * as AccountOwnedCaches from "../../state/accountOwnedCaches";

// The account-change drops, run by hand: a sign-out runs every registered one.
const accountDrops = vi.hoisted(() => new Map<string, () => void>());
vi.mock("../../state/accountOwnedCaches", async (importOriginal) => ({
  ...(await importOriginal<typeof AccountOwnedCaches>()),
  registerAccountOwnedCache: (name: string, drop: () => void) => {
    accountDrops.set(name, drop);
    return () => accountDrops.delete(name);
  },
}));

const STORAGE_KEY = "ade.machineUpdates.inFlightAttempts.v1";
const USER_ID = "user-a";

/** Saved the way `accountScopedCopy` keeps a value: under the account it was read for. */
function saveAttempts(value: unknown): void {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, userId: USER_ID, value }));
}

function storedAttempt(startedAgoMs: number, downloading = false) {
  return { message: "Studio updated — reconnecting…", pendingVersion: "1.3.0", downloading, startedAtMs: Date.now() - startedAgoMs };
}

function disconnected(targetId: string): RemoteRuntimeConnectionStatus {
  return {
    target: { id: targetId, name: targetId, hostname: `${targetId}.local`, sshUser: null, port: 22, sshKeyPath: null },
    state: "error",
    arch: "darwin-arm64",
    version: "1.2.0",
    projects: [],
    lastError: "Could not reach the machine.",
    lastErrorInfo: { kind: "unreachable", failure: "unreachable", message: "Could not reach the machine." },
    lastAttemptedAt: Date.now(),
    connectedAt: null,
  } as unknown as RemoteRuntimeConnectionStatus;
}

async function loadStore() {
  vi.resetModules();
  accountDrops.clear();
  const updates = await import("./machineUpdates");
  const updating = await import("./useMachineUpdatingState");
  // The account status answers: the copy saved for this account comes back.
  const { publishAccountStatus } = await import("../../lib/account");
  publishAccountStatus({ signedIn: true, userId: USER_ID } as AdeAccountStatus);
  return { ...updates, ...updating };
}

describe("machine update attempts across a restart", () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete (window as { __adeWebClient?: boolean }).__adeWebClient;
  });
  afterEach(() => {
    window.localStorage.clear();
    delete (window as { __adeWebClient?: boolean }).__adeWebClient;
  });

  it("keeps only in-flight attempts, and only an install masks a lost link", async () => {
    saveAttempts({
      installing: storedAttempt(10_000),
      downloading: storedAttempt(10_000, true),
      expired: storedAttempt(6 * 60_000),
      malformed: { pendingVersion: 7, startedAtMs: "soon" },
      future: storedAttempt(-10 * 60_000),
    });
    const { machineUpdatesNow, machineUpdatingVerdictFor } = await loadStore();
    const { attempts } = machineUpdatesNow();
    expect(Object.keys(attempts).sort()).toEqual(["downloading", "installing"]);

    const nowMs = Date.now();
    expect(machineUpdatingVerdictFor({ nowMs, connection: disconnected("installing"), attempt: attempts.installing }))
      .toMatchObject({ updating: true, targetVersion: "1.3.0", source: "caller_install" });
    // A download never stops the machine, so it never explains a lost link.
    expect(machineUpdatingVerdictFor({ nowMs, connection: disconnected("downloading"), attempt: attempts.downloading }))
      .toEqual({ updating: false });
  });

  it("survives a garbled store as nothing kept", async () => {
    window.localStorage.setItem(STORAGE_KEY, "{not json");
    const { machineUpdatesNow } = await loadStore();
    expect(machineUpdatesNow().attempts).toEqual({});
  });

  it("drops the attempts, in memory and on disk, when the account changes", async () => {
    saveAttempts({ installing: storedAttempt(10_000) });
    const { machineUpdatesNow } = await loadStore();
    expect(Object.keys(machineUpdatesNow().attempts)).toEqual(["installing"]);

    for (const [name, drop] of accountDrops) if (name.startsWith("machine updat")) drop();

    expect(machineUpdatesNow().attempts).toEqual({});
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("never reads or keeps attempts on the hosted web client", async () => {
    saveAttempts({ installing: storedAttempt(10_000) });
    (window as { __adeWebClient?: boolean }).__adeWebClient = true;
    const { machineUpdatesNow } = await loadStore();
    expect(machineUpdatesNow().attempts).toEqual({});
  });

  it("drops the directory's install announcements when the account changes", async () => {
    const { noteAccountMachinesForUpdating, machineUpdatingVerdictNow } = await loadStore();
    const connection = {
      ...disconnected("studio"),
      target: { ...disconnected("studio").target, pairedMachine: { machineKey: "mk-studio", hostIdentity: "dev" } },
    } as RemoteRuntimeConnectionStatus;
    noteAccountMachinesForUpdating([{
      machineKey: "mk-studio",
      name: "Studio",
      deviceId: "dev",
      platform: "darwin",
      online: false,
      lastSeenAt: Date.now() - 20_000,
      updateState: "installing",
      updateTargetVersion: "1.3.0",
      updateStateAt: Date.now() - 10_000,
    } as never]);
    expect(machineUpdatingVerdictNow(connection)).toMatchObject({ updating: true, source: "directory" });

    for (const [name, drop] of accountDrops) if (name.startsWith("machine updat")) drop();

    expect(machineUpdatingVerdictNow(connection)).toEqual({ updating: false });
  });

  it("lets a non-installing directory row's sleep announcement override hostLive fail-closed", async () => {
    const { noteAccountMachinesForUpdating, machineUpdatingVerdictNow } = await loadStore();
    const now = Date.now();
    const connection = {
      ...disconnected("studio"),
      hostUpdating: { targetVersion: "1.3.0", startedAt: now - 30_000, platform: "darwin" },
      target: { ...disconnected("studio").target, pairedMachine: { machineKey: "mk-studio", hostIdentity: "dev" } },
    } as RemoteRuntimeConnectionStatus;
    expect(machineUpdatingVerdictNow(connection, now)).toMatchObject({ updating: true, source: "host_live" });

    // Directory reports sleep after the install began (with no updateState).
    noteAccountMachinesForUpdating([{
      machineKey: "mk-studio",
      name: "Studio",
      deviceId: "dev",
      platform: "darwin",
      online: false,
      lastSeenAt: now - 10_000,
      sleepState: "asleep",
      sleepStateAt: now - 5_000,
    } as never]);

    expect(machineUpdatingVerdictNow(connection, now)).toEqual({ updating: false });
  });
});
