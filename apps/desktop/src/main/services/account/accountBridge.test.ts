import { afterEach, describe, expect, it, vi } from "vitest";
import { EncryptedFileCredentialStore } from "../../../../../ade-cli/src/services/credentials/credentialStore";
import {
  createAccountBridge,
  createBrainAccountActionCaller,
  describeAccountDeviceLoginFailure,
  describeMachinePairingRepairFailure,
  readAccountDeviceLoginProgress,
  readAccountDeviceLoginStart,
  readMachinePairingRepairResult,
  type BrainAccountActionCaller,
} from "./accountBridge";

// The bridge constructs the shared ade-cli account services at call time, so
// every one of them is stubbed at the module boundary. One stub serves the
// whole file: the device-login suite needs the richer shape, and the repair
// suite never exercises these beyond construction.
const startLogin = vi.fn();
// Mutable so the auto-repair suite can put the store into the one state that
// path exists for. Everything else in this file reads "available".
const session = vi.hoisted(() => ({
  readState: "available" as "available" | "missing" | "unreadable",
  signedIn: true,
}));
vi.mock(
  "../../../../../ade-cli/src/services/account/sharedAccountAuthService",
  () => ({
    getSharedAccountAuthService: () => ({
      getStatus: () => ({
        signedIn: session.signedIn,
        userId: "user_1",
        email: "ada@example.com",
        name: "Ada",
        expiresAt: null,
      }),
      getSessionReadState: () => session.readState,
      startLogin,
      pollLogin: vi.fn(),
      cancelLogin: vi.fn(),
      signOut: vi.fn(),
    }),
    registerAccountConfigProjectRoot: vi.fn(),
    resolveAccountOAuthConfig: () => ({ issuer: "https://clerk.test", clientId: "id" }),
    resolveOfficialAccountDirectoryBaseUrl: () => "https://directory.test",
  }),
);

// The bridge builds a directory service per call, so the stub forwards to a
// mutable hook the removal suite can point at a success or a rejection.
const deleteMachine = vi.fn();
vi.mock(
  "../../../../../ade-cli/src/services/account/accountMachineDirectoryService",
  async (importActual) => {
    const actual = await importActual<
      typeof import("../../../../../ade-cli/src/services/account/accountMachineDirectoryService")
    >();
    return {
      ...actual,
      AccountMachineDirectoryService: class {
        deleteMachine(machineKey: string) {
          return deleteMachine(machineKey);
        }
      },
    };
  },
);

vi.mock(
  "../../../../../ade-cli/src/services/projects/machineLayout",
  () => ({ resolveMachineAdeLayout: () => ({ secretsDir: "/tmp/ade-account-bridge-test" }) }),
);

const DEVICE_START = {
  domain: "account",
  action: "startDeviceLogin",
  result: {
    sessionId: "sess_1",
    userCode: "WDJB-MJHT",
    verificationUri: "https://directory.test/device",
    verificationUriComplete: "https://directory.test/device?user_code=WDJB-MJHT",
    expiresAt: "2026-08-05T00:15:00.000Z",
    intervalSec: 5,
  },
  statusHints: {},
};

describe("accountBridge device sign-in", () => {
  /**
   * The load-bearing property of this whole path. The directory mints the
   * pairing grant on its `/device/*` flow, and the auth service that receives
   * it keeps it in memory for the publisher that shares its process. That
   * publisher runs in the brain — so a device flow driven by Electron main
   * would earn a grant nothing could ever spend.
   */
  it("runs the flow inside the brain, where the grant's only consumer lives", async () => {
    const callBrainAccountAction = vi.fn(async () => DEVICE_START);
    const bridge = createAccountBridge({
      getProjectRoot: () => "/repos/ade",
      callBrainAccountAction,
    });

    const start = await bridge.startDeviceLogin();

    expect(callBrainAccountAction).toHaveBeenCalledWith("startDeviceLogin", {
      projectRoot: "/repos/ade",
    });
    // The loopback flow is untouched: it is still the normal sign-in path.
    expect(startLogin).not.toHaveBeenCalled();
    expect(start.verificationUriComplete).toBe(
      "https://directory.test/device?user_code=WDJB-MJHT",
    );
  });

  it("re-derives the account status locally instead of trusting the RPC record", async () => {
    const bridge = createAccountBridge({
      getProjectRoot: () => null,
      // A poll payload with no authStatus at all — the brain persisted the
      // session to the machine credential store this process also reads.
      callBrainAccountAction: async () => ({ result: { status: "signed_in", message: null } }),
    });

    const poll = await bridge.pollDeviceLogin("sess_1");

    expect(poll.status).toBe("signed_in");
    expect(poll.authStatus).toMatchObject({
      signedIn: true,
      userId: "user_1",
      configured: true,
      sessionReadState: "available",
    });
  });

  it("reconciles locally paired machines once a device sign-in completes", async () => {
    const reconcileAccountOwnership = vi.fn(() => ({
      currentOwnerUserId: "user_1",
      removedTargetIds: [],
      removedCredentialHostIds: [],
      removedCredentials: [],
    }));
    const bridge = createAccountBridge({
      getProjectRoot: () => null,
      reconcileAccountOwnership,
      callBrainAccountAction: async () => ({ result: { status: "signed_in" } }),
    });

    await bridge.pollDeviceLogin("sess_1");

    expect(reconcileAccountOwnership).toHaveBeenCalledWith("user_1", undefined);
  });

  it("does not reconcile while the sign-in is still pending", async () => {
    const reconcileAccountOwnership = vi.fn();
    const bridge = createAccountBridge({
      getProjectRoot: () => null,
      reconcileAccountOwnership,
      callBrainAccountAction: async () => ({ result: { status: "pending", intervalSec: 7 } }),
    });

    const poll = await bridge.pollDeviceLogin("sess_1");

    expect(poll.status).toBe("pending");
    expect(poll.intervalSec).toBe(7);
    expect(reconcileAccountOwnership).not.toHaveBeenCalled();
  });

  it("explains a missing brain instead of starting a flow that cannot help", async () => {
    const bridge = createAccountBridge({ getProjectRoot: () => null });

    await expect(bridge.startDeviceLogin()).rejects.toThrow(
      /background service isn't running/i,
    );
  });

  it("keeps the raw RPC string out of the copy and on the cause", async () => {
    const raw = new Error("method account.call failed: connect ECONNREFUSED /tmp/ade.sock");
    const bridge = createAccountBridge({
      getProjectRoot: () => null,
      callBrainAccountAction: async () => {
        throw raw;
      },
    });

    await expect(bridge.startDeviceLogin()).rejects.toThrow(/background service isn't running/i);
    await expect(bridge.startDeviceLogin()).rejects.toMatchObject({ cause: raw });
  });

  it("cancels through the brain and never fails the caller for it", async () => {
    const callBrainAccountAction = vi.fn(async () => {
      throw new Error("session already gone");
    });
    const bridge = createAccountBridge({ getProjectRoot: () => null, callBrainAccountAction });

    await expect(bridge.cancelDeviceLogin("sess_1")).resolves.toBeUndefined();
    expect(callBrainAccountAction).toHaveBeenCalledWith("cancelLogin", { sessionId: "sess_1" });
  });
});

describe("readAccountDeviceLoginStart", () => {
  it("unwraps the account.call envelope", () => {
    expect(readAccountDeviceLoginStart(DEVICE_START).sessionId).toBe("sess_1");
  });

  it("throws rather than showing a card that names no code", () => {
    expect(() => readAccountDeviceLoginStart({ result: { sessionId: "s" } }))
      .toThrow(/couldn't start a sign-in/i);
    expect(() => readAccountDeviceLoginStart(null)).toThrow(/couldn't start a sign-in/i);
  });
});

describe("readAccountDeviceLoginProgress", () => {
  it("reads an unrecognised answer as an error, never as a sign-in", () => {
    expect(readAccountDeviceLoginProgress({ result: { status: "who knows" } }).status)
      .toBe("error");
    expect(readAccountDeviceLoginProgress(null).status).toBe("error");
  });

  it("passes the directory's backoff through", () => {
    expect(readAccountDeviceLoginProgress({ result: { status: "slow_down", intervalSec: 10 } }))
      .toEqual({ status: "slow_down", message: null, intervalSec: 10 });
  });
});

describe("describeAccountDeviceLoginFailure", () => {
  it("translates each failure class into an action the user can take", () => {
    expect(
      describeAccountDeviceLoginFailure(
        new Error("ADE_ACCOUNT_TOKEN is already providing account authentication"),
      ).message,
    ).toMatch(/signs in with ADE_ACCOUNT_TOKEN/);
    expect(describeAccountDeviceLoginFailure(new Error("ETIMEDOUT")).message)
      .toMatch(/timed out/i);
    expect(describeAccountDeviceLoginFailure(new Error("boom")).message)
      .toBe("DAEX couldn't start a sign-in on this computer. Try again in a moment.");
  });
});

const BRAIN_SUCCESS = {
  domain: "account",
  action: "repairMachinePairing",
  result: {
    repaired: true,
    wasRevoked: true,
    published: true,
    pushRestored: true,
    state: "registered",
    reason: null,
  },
  statusHints: {},
};

describe("accountBridge.removeMachine", () => {
  afterEach(() => {
    deleteMachine.mockReset();
  });

  it("reports the removal the directory accepted, with no outcome but the pair", async () => {
    deleteMachine.mockResolvedValue({ removed: true });
    const recordMachineRemoved = vi.fn();
    const bridge = createAccountBridge({ getProjectRoot: () => null, recordMachineRemoved });

    await bridge.removeMachine("machine_1");

    expect(recordMachineRemoved).toHaveBeenCalledTimes(1);
    expect(recordMachineRemoved).toHaveBeenCalledWith("completed");
    // Nothing identifying the machine may be handed to the sink.
    expect(recordMachineRemoved.mock.calls[0]).toHaveLength(1);
  });

  it("reports a refused removal as failed", async () => {
    deleteMachine.mockRejectedValue(new Error("The account directory returned HTTP 403."));
    const recordMachineRemoved = vi.fn();
    const bridge = createAccountBridge({ getProjectRoot: () => null, recordMachineRemoved });

    await expect(bridge.removeMachine("machine_1")).rejects.toThrow(/403/);

    expect(recordMachineRemoved).toHaveBeenCalledWith("failed");
  });

  /**
   * The reason this fact is recorded here and not at the IPC handler. The
   * directory delete is the authoritative membership change; the Activity purge
   * that follows rethrows so the user can retry clearing it. The machine IS off
   * the account, and telemetry that called that a failed removal would be wrong
   * about the only thing it reports.
   */
  it("still reports the removal when only the Activity purge fails", async () => {
    deleteMachine.mockResolvedValue({ removed: true });
    const recordMachineRemoved = vi.fn();
    const bridge = createAccountBridge({
      getProjectRoot: () => null,
      recordMachineRemoved,
      purgeMachineActivity: async () => {
        throw new Error("activity store is locked");
      },
    });

    await expect(bridge.removeMachine("machine_1")).rejects.toThrow(/Activity could not be cleared/);

    expect(recordMachineRemoved).toHaveBeenCalledWith("completed");
  });

  it("never lets the telemetry sink break the removal", async () => {
    deleteMachine.mockResolvedValue({ removed: true });
    const bridge = createAccountBridge({
      getProjectRoot: () => null,
      recordMachineRemoved: () => {
        throw new Error("analytics state file is unwritable");
      },
    });

    await expect(bridge.removeMachine("machine_1")).resolves.toEqual({ removed: true });
  });
});

describe("accountBridge.repairMachinePairing", () => {
  it("forwards to the brain, because only that process owns the live push gate", async () => {
    const callBrainAccountAction = vi.fn(async () => BRAIN_SUCCESS);
    const bridge = createAccountBridge({
      getProjectRoot: () => null,
      callBrainAccountAction,
    });

    const result = await bridge.repairMachinePairing();

    expect(callBrainAccountAction).toHaveBeenCalledWith("repairMachinePairing");
    expect(result.repaired).toBe(true);
    expect(result.pushRestored).toBe(true);
  });

  it("reports the brain's refusal as a result, not a throw", async () => {
    const bridge = createAccountBridge({
      getProjectRoot: () => null,
      callBrainAccountAction: async () => ({
        result: {
          repaired: false,
          wasRevoked: true,
          published: false,
          pushRestored: false,
          state: "directory_rejected",
          reason: "The account directory did not accept this machine.",
        },
      }),
    });

    const result = await bridge.repairMachinePairing();

    expect(result.repaired).toBe(false);
    expect(result.reason).toBe("The account directory did not accept this machine.");
  });

  it("surfaces a rejected brain call as legible copy and keeps the cause", async () => {
    const raw = new Error("method account.call failed: connect ECONNREFUSED /tmp/ade.sock");
    const bridge = createAccountBridge({
      getProjectRoot: () => null,
      callBrainAccountAction: async () => {
        throw raw;
      },
    });

    await expect(bridge.repairMachinePairing()).rejects.toThrow(
      /background service isn't running/i,
    );
    // The raw RPC string never reaches the user, but the logs keep it.
    await expect(bridge.repairMachinePairing()).rejects.toMatchObject({ cause: raw });
  });

  it("explains a missing brain instead of pretending the machine was repaired", async () => {
    const bridge = createAccountBridge({ getProjectRoot: () => null });

    await expect(bridge.repairMachinePairing()).rejects.toThrow(
      /background service isn't running/i,
    );
  });
});

describe("accountBridge.startSyncHost", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // The renderer's IPC timer used to be the only answer a stuck start got, so
  // the card showed the raw "IPC handler ... timed out" text in red. The bridge
  // now answers first with a sentence the card shows as a warning.
  it.each([
    ["never answers", () => new Promise<never>(() => {})],
    [
      "gives up at its own sync budget",
      async () => {
        throw new Error("Remote ADE service timed out waiting for method account.call (30000ms).");
      },
    ],
  ])("answers with a human message when the brain %s", async (_label, callBrainAccountAction) => {
    vi.useFakeTimers();
    const logger = { info: vi.fn(), warn: vi.fn() };
    const bridge = createAccountBridge({
      getProjectRoot: () => null,
      callBrainAccountAction,
      logger,
    });

    const started = bridge.startSyncHost();
    await vi.runAllTimersAsync();

    await expect(started).resolves.toEqual({
      ok: false,
      state: "starting",
      message: expect.stringMatching(/taking longer than expected.*check again/i),
    });
    expect(logger.warn).toHaveBeenCalledWith("account.sync_host_start.timed_out", expect.any(Object));
  });
});

describe("createBrainAccountActionCaller", () => {
  it("calls the brain's account.call with a bounded budget", async () => {
    const callSync = vi.fn(async () => BRAIN_SUCCESS);
    const call = createBrainAccountActionCaller(
      { callSync } as unknown as BrainAccountActionCaller,
      30_000,
    );

    await call?.("repairMachinePairing");

    expect(callSync).toHaveBeenCalledWith(
      "account.call",
      { action: "repairMachinePairing" },
      { timeoutMs: 30_000 },
    );
  });

  it("is absent without a runtime pool, so the bridge explains instead of crashing", () => {
    expect(createBrainAccountActionCaller(null, 30_000)).toBeUndefined();
  });

  it("lets a brain rejection through for the bridge to translate", async () => {
    const call = createBrainAccountActionCaller(
      {
        callSync: async () => {
          throw new Error("Remote ADE service timed out waiting for method account.call (30000ms).");
        },
      },
      30_000,
    );

    await expect(call?.("repairMachinePairing")).rejects.toThrow(/timed out/);
  });
});

describe("readMachinePairingRepairResult", () => {
  it("unwraps the account.call envelope and normalizes partial payloads", () => {
    expect(
      readMachinePairingRepairResult({
        result: { repaired: true, published: true, state: "  registered  " },
      }),
    ).toEqual({
      repaired: true,
      wasRevoked: false,
      published: true,
      pushRestored: false,
      state: "registered",
      reason: null,
      // Absent on the wire reads as "unknown", never as a negative answer —
      // which is exactly what a brain older than `reasonCode` sends.
      reasonCode: null,
    });
  });

  it("carries the brain's refusal code through, including ones it predates", () => {
    expect(
      readMachinePairingRepairResult({
        result: {
          repaired: false,
          state: "http_error",
          reason: "Sign in to your ADE account again on this computer to reconnect it.",
          reasonCode: " pairing_authentication_required ",
        },
      }).reasonCode,
    ).toBe("pairing_authentication_required");
    // Not filtered against a known-code list: a newer brain's vocabulary stays
    // visible instead of vanishing at the boundary, and the renderer fails
    // closed on anything it does not recognise.
    expect(
      readMachinePairingRepairResult({
        repaired: false,
        state: "http_error",
        reasonCode: "some_future_refusal",
      }).reasonCode,
    ).toBe("some_future_refusal");
    // Junk is normalized to "unknown", not passed off as a code.
    expect(
      readMachinePairingRepairResult({ repaired: false, reasonCode: "   " }).reasonCode,
    ).toBeNull();
    expect(
      readMachinePairingRepairResult({ repaired: false, reasonCode: 7 }).reasonCode,
    ).toBeNull();
  });

  it("throws on an unreadable payload rather than reporting a false failure", () => {
    // A fabricated `repaired: false` would send the user to re-run a repair
    // that already worked, and would erode what `repaired: false` means.
    expect(() => readMachinePairingRepairResult({ ok: true })).toThrow(/couldn't read the result/i);
    expect(() => readMachinePairingRepairResult(null)).toThrow(/couldn't read the result/i);
  });
});

describe("describeMachinePairingRepairFailure", () => {
  it("translates each failure class into an action the user can take", () => {
    expect(
      describeMachinePairingRepairFailure(
        new Error("This ADE brain is not publishing this machine to your account yet."),
      ).message,
    ).toMatch(/Open a project on this computer/);
    expect(describeMachinePairingRepairFailure(new Error("ETIMEDOUT")).message)
      .toMatch(/timed out/i);
    expect(describeMachinePairingRepairFailure(new Error("HTTP 401 unauthorized")).message)
      .toMatch(/Sign in to DAEX again/);
    expect(describeMachinePairingRepairFailure(new Error("boom")).message)
      .toBe("DAEX couldn't reconnect this computer to your account. Try again in a moment.");
  });
});

describe("accountBridge.repairCredentialStore", () => {
  const bridgeFor = (report: {
    state: "available" | "missing" | "unreadable";
    reason: string | null;
    recoveredKeys: number;
    quarantine: { recoverable: boolean } | null;
  }) => {
    const repairSync = vi.fn(() => report);
    vi.spyOn(
      EncryptedFileCredentialStore.prototype,
      "repairSync",
    ).mockImplementation(repairSync as never);
    return createAccountBridge({ getProjectRoot: () => "/tmp/project" });
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports a restored credential as repaired", () => {
    expect(bridgeFor({
      state: "available",
      reason: null,
      recoveredKeys: 1,
      quarantine: null,
    }).repairCredentialStore()).toEqual({
      outcome: "repaired",
      readable: true,
      recoveredKeys: 1,
    });
  });

  it("requires a sign-in only when the LIVE store cannot be read", () => {
    // An unrecoverable quarantine marker is a fact about a file set aside
    // earlier, and it is deliberately never cleared while the ciphertext is kept
    // for diagnostics. Treating it as "sign in again" made every later Repair
    // demand a sign-in on a machine that is signed in and perfectly fine.
    expect(bridgeFor({
      state: "available",
      reason: null,
      recoveredKeys: 0,
      quarantine: { recoverable: false },
    }).repairCredentialStore()).toEqual({
      outcome: "no_problem_found",
      readable: true,
      recoveredKeys: 0,
    });

    expect(bridgeFor({
      state: "unreadable",
      reason: "decrypt_failure",
      recoveredKeys: 0,
      quarantine: null,
    }).repairCredentialStore()).toEqual({
      outcome: "sign_in_required",
      readable: false,
      recoveredKeys: 0,
    });
  });
});

// "Can't read your sign-in" is the scariest thing this surface can say, and the
// overwhelmingly common cause is transient: 1,148 of these in a single day on
// one machine were all ENOSPC on the lock file. Asking the user a frightening
// question the machine could have answered itself is the bug.
describe("accountBridge.status auto-repair", () => {
  const bridgeFor = (
    reports: Array<{ state: "available" | "missing" | "unreadable"; recoveredKeys: number }>,
  ) => {
    const repairSync = vi.fn(() => {
      const next = reports.shift() ?? { state: "unreadable", recoveredKeys: 0 };
      return { ...next, reason: null, quarantine: null };
    });
    vi.spyOn(
      EncryptedFileCredentialStore.prototype,
      "repairSync",
    ).mockImplementation(repairSync as never);
    return { bridge: createAccountBridge({ getProjectRoot: () => "/tmp/project" }), repairSync };
  };

  afterEach(() => {
    vi.restoreAllMocks();
    session.readState = "available";
    session.signedIn = true;
  });

  it("does not touch the store when the session reads fine", () => {
    const { bridge, repairSync } = bridgeFor([]);
    bridge.status();
    expect(repairSync).not.toHaveBeenCalled();
  });

  it("repairs once and reports the recovered session instead of the scare", () => {
    session.readState = "unreadable";
    session.signedIn = false;
    const { bridge, repairSync } = bridgeFor([{ state: "available", recoveredKeys: 1 }]);
    // A real repair converges the store, so the re-read that follows it is what
    // the user actually sees. Modelling that as a side effect of the repair is
    // the point of the test: flipping it beforehand would never enter the path.
    repairSync.mockImplementation((() => {
      session.readState = "available";
      session.signedIn = true;
      return { state: "available", recoveredKeys: 1, reason: null, quarantine: null };
    }) as never);

    expect(bridge.status()).toMatchObject({ signedIn: true, sessionState: "active" });
    expect(repairSync).toHaveBeenCalledTimes(1);
  });

  it("reports unreadable honestly when the repair could not fix it", () => {
    session.readState = "unreadable";
    session.signedIn = false;
    const { bridge } = bridgeFor([{ state: "unreadable", recoveredKeys: 0 }]);

    expect(bridge.status()).toMatchObject({ sessionState: "unreadable" });
  });

  // The flag is set before the attempt on purpose: a store that cannot be
  // repaired must not turn every later status read into another attempt at the
  // same broken file, and status is polled.
  it("tries exactly once per process, even while the store stays unreadable", () => {
    session.readState = "unreadable";
    session.signedIn = false;
    const { bridge, repairSync } = bridgeFor([
      { state: "unreadable", recoveredKeys: 0 },
      { state: "unreadable", recoveredKeys: 0 },
      { state: "unreadable", recoveredKeys: 0 },
    ]);

    bridge.status();
    bridge.status();
    bridge.status();
    expect(repairSync).toHaveBeenCalledTimes(1);
  });

  it("survives a repair that throws and still reports the real state", () => {
    session.readState = "unreadable";
    session.signedIn = false;
    vi.spyOn(
      EncryptedFileCredentialStore.prototype,
      "repairSync",
    ).mockImplementation((() => {
      throw new Error("ENOSPC: no space left on device");
    }) as never);
    const bridge = createAccountBridge({ getProjectRoot: () => "/tmp/project" });

    expect(bridge.status()).toMatchObject({ sessionState: "unreadable" });
  });
});
