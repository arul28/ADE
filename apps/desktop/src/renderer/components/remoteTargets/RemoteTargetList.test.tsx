// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { __resetDialogRequestsForTests } from "../ui/dialog/confirm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AdeAccountMachine,
  RemoteRuntimeTarget,
  UpdateImpact,
} from "../../../shared/types";
import { DEFAULT_ADE_TUNNEL_RELAY_URL } from "../../../shared/accountDirectory";
import { AccountMachineRow } from "./AccountMachineRow";
import { RemoteTargetList } from "./RemoteTargetList";
import { resetReconnectFlowForTests } from "../../lib/reconnectThisComputer";

const remoteRuntimeMock = {
  listTargets: vi.fn(),
  listDiscoveredMachines: vi.fn(),
  saveTarget: vi.fn(),
  removeTarget: vi.fn(),
  getSshHostKeyTrust: vi.fn(),
  trustSshHostKey: vi.fn(),
  connect: vi.fn(),
  listProjects: vi.fn(),
  addProject: vi.fn(),
  openProject: vi.fn(),
  callAction: vi.fn(),
  streamEvents: vi.fn(),
  disconnect: vi.fn(),
  setAutoConnect: vi.fn(),
  onConnectionSnapshotChanged: vi.fn(),
  getLocalPairingInfo: vi.fn(),
  parsePairingInput: vi.fn(),
  pairWithMachine: vi.fn(),
  runDoctor: vi.fn(),
  updateAndRestart: vi.fn(),
  getUpdateImpact: vi.fn(async (_id: string): Promise<UpdateImpact> => ({ checked: true, chats: [], cliSessions: 0, terminals: 0 })),
};

const updateGetStateMock = vi.fn();
const onUpdateEventMock = vi.fn();

/** Steady-state auto-update snapshot: this computer runs `currentVersion`. */
function autoUpdateSnapshot(currentVersion: string, latestKnownVersion: string | null = null) {
  return {
    status: "idle",
    currentVersion,
    latestKnownVersion,
    version: null,
    progressPercent: null,
    bytesPerSecond: null,
    transferredBytes: null,
    totalBytes: null,
    releaseNotesUrl: null,
    error: null,
    errorDetails: null,
    recentlyInstalled: null,
    parked: null,
    lastInstallFailed: null,
    autoApplyPending: null,
    autoApplySuppressedUntil: null,
  };
}

const lanesMock = {
  list: vi.fn(),
  listSnapshots: vi.fn(),
};

const appMock = {
  writeClipboardText: vi.fn(),
  getInfo: vi.fn(),
  restartBackgroundService: vi.fn(),
  openExternal: vi.fn(async () => undefined),
};

const accountMock = {
  pairMachine: vi.fn(),
  renameMachine: vi.fn(),
  getLocalMachineIdentity: vi.fn(),
  onPairMachineProgress: vi.fn(),
  repairMachinePairing: vi.fn(),
  startDeviceLogin: vi.fn(),
  pollDeviceLogin: vi.fn(),
  cancelDeviceLogin: vi.fn(async () => ({})),
};

function installAdeMock(): void {
  remoteRuntimeMock.onConnectionSnapshotChanged.mockReturnValue(() => {});
  remoteRuntimeMock.getSshHostKeyTrust.mockResolvedValue({ state: "trusted" });
  remoteRuntimeMock.getLocalPairingInfo.mockResolvedValue({
    url: "https://ade-app.dev/pair#payload",
    pin: "123456",
    machineName: "This computer",
    relayAvailable: false,
  });
  remoteRuntimeMock.runDoctor.mockResolvedValue({ checks: [] });
  onUpdateEventMock.mockReturnValue(() => {});
  updateGetStateMock.mockResolvedValue(autoUpdateSnapshot("1.0.0"));
  appMock.getInfo.mockResolvedValue({ localRuntime: null });
  accountMock.getLocalMachineIdentity.mockResolvedValue({ machineKey: "local-mk", deviceId: "local-dev" });
  accountMock.onPairMachineProgress.mockReturnValue(() => {});
  accountMock.repairMachinePairing.mockResolvedValue({
    repaired: false,
    wasRevoked: true,
    published: false,
    pushRestored: false,
    state: "not_revoked",
    reason: null,
  });
  accountMock.renameMachine.mockImplementation(async (machineKey: string, customName: string | null) => ({
    ...accountMachine({ machineKey, name: customName ?? "Studio" }),
    customName,
  }));
  Object.defineProperty(window, "ade", {
    configurable: true,
    value: {
      remoteRuntime: remoteRuntimeMock,
      lanes: lanesMock,
      app: appMock,
      account: accountMock,
      updateGetState: updateGetStateMock,
      onUpdateEvent: onUpdateEventMock,
    },
  });
}

function accountMachine(
  overrides: Partial<AdeAccountMachine> & Pick<AdeAccountMachine, "machineKey" | "name">,
): AdeAccountMachine {
  return {
    deviceId: `${overrides.machineKey}-device`,
    platform: "darwin",
    deviceType: "desktop",
    reachableEndpoints: [
      {
        kind: "relay",
        url: `${DEFAULT_ADE_TUNNEL_RELAY_URL.replace("https:", "wss:")}/connect/${overrides.machineKey}`,
      },
    ],
    lastSeenAt: Date.now(),
    online: true,
    ...overrides,
  };
}

function getAccountRow(name: string): HTMLElement {
  const row = screen.getByText(name).closest("[data-account-machine-key]");
  if (!(row instanceof HTMLElement)) {
    throw new Error(`Account row not found for ${name}`);
  }
  return row;
}

function openAddMode(label: "Find nearby" | "SSH"): void {
  fireEvent.click(screen.getByRole("button", { name: "Add machine" }));
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${label}`) }));
}

/** Opens a machine row's ⋯ menu (the first row's, unless named). */
function openRowMenu(machine?: string): void {
  const triggers = screen.getAllByRole("button", {
    name: machine ? `Actions for ${machine}` : /^Actions for /,
  });
  fireEvent.click(triggers[0]!);
}

/** A row's action, from its ⋯ menu. The menu stays open until an item is chosen. */
function menuAction(name: string, machine?: string): HTMLElement {
  openRowMenu(machine);
  return screen.getByRole("menuitem", { name });
}

/** Whether a row's ⋯ menu offers an action; closes the menu again. */
function rowOffers(name: string, machine?: string): boolean {
  openRowMenu(machine);
  const found = screen.queryByRole("menuitem", { name }) != null;
  openRowMenu(machine);
  return found;
}

// The reconnect flow is one per window, so it outlives each test's render.
afterEach(() => {
  resetReconnectFlowForTests();
});

describe("RemoteTargetList", () => {
  afterEach(() => {
    __resetDialogRequestsForTests();
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    Reflect.deleteProperty(remoteRuntimeMock, "getConnectionSnapshot");
    Reflect.deleteProperty(window, "ade");
  });

  it("hides a publish-failing banner while signed out", async () => {
    remoteRuntimeMock.listTargets.mockResolvedValue([]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({ machines: [], diagnostics: [] });
    installAdeMock();
    appMock.getInfo.mockResolvedValue({
      localRuntime: {
        publishHealth: {
          state: "http_error",
          failingSinceMs: Date.now() - 5 * 60_000,
          lastLegDurations: { snapshot: null, token: null, http: null },
        },
      },
    });

    render(<RemoteTargetList accountSignedIn={false} />);
    await screen.findByRole("button", { name: "Add machine" });
    expect(screen.queryByText(/couldn't publish it/)).toBeNull();
    expect(screen.queryByText(/route publish failing/)).toBeNull();
  });

  it("signed-in refusal hides the sign-in helper", async () => {
    remoteRuntimeMock.listTargets.mockResolvedValue([]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({ machines: [], diagnostics: [] });
    installAdeMock();
    appMock.getInfo.mockResolvedValue({
      localRuntime: {
        publishHealth: {
          state: "http_error",
          failingSinceMs: Date.now() - 5 * 60_000,
          lastLegDurations: { snapshot: null, token: null, http: null },
          lastHttpStatus: 403,
          lastHttpReason: "machine_revoked",
        },
      },
    });

    render(<RemoteTargetList accountSignedIn />);

    fireEvent.click(await screen.findByRole("button", { name: "Add machine" }));
    // A publish refusal is not "signed out": the sign-in path must not appear.
    expect(screen.queryByRole("button", { name: /Sign in to DAEX/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^Find nearby/ })).toBeTruthy();
  });

  it("pairs a discovered ADE machine with its 6-digit code instead of creating an SSH target", async () => {
    remoteRuntimeMock.listTargets.mockResolvedValue([]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [
        {
          id: "device-1::service",
          serviceName: "ADE Sync Studio",
          machineName: "Studio",
          hostIdentity: "device-1",
          hostName: "studio.local",
          port: 8787,
          addresses: ["192.168.1.42"],
          primaryRoute: "192.168.1.42",
          tailscaleAddress: "studio.tailnet.ts.net",
          runtimeKind: "daemon",
          runtimeVersion: "0.0.0",
          connectable: true,
          projectIds: ["project-1", "project-2"],
          projectCount: 2,
          lastSeenAt: 1234,
        },
      ],
      diagnostics: [],
    });
    remoteRuntimeMock.parsePairingInput.mockResolvedValue({
      hostIdentity: {
        deviceId: "device-1",
        siteId: "",
        name: "Studio",
        platform: "unknown",
        deviceType: "desktop",
      },
      machineName: "Studio",
      endpoints: [
        "wss://192.168.1.42:8787",
        "wss://studio.local:8787",
        "wss://studio.tailnet.ts.net:8787",
      ],
      requiresPin: true,
    });
    const pairedTarget = {
      id: "target-1",
      name: "Studio",
      hostname: "192.168.1.42",
      transport: "paired",
      sshUser: null,
      port: null,
      sshKeyPath: null,
      routes: [],
      lastSeenArch: null,
      runtimeBinaryVersion: null,
      lastConnectedAt: null,
    };
    remoteRuntimeMock.pairWithMachine.mockResolvedValue({ targetId: "target-1" });
    remoteRuntimeMock.connect.mockResolvedValue({
      target: pairedTarget,
      arch: "darwin-arm64",
      version: "1.0.0",
      projects: [],
    });
    installAdeMock();

    render(<RemoteTargetList />);

    openAddMode("Find nearby");

    await waitFor(() => expect(screen.getByText("Studio")).toBeTruthy());
    expect(screen.getByText(/ready to pair/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pair" }));
    await screen.findByText(/Studio ready to pair/);

    fireEvent.change(screen.getByLabelText("6-digit code"), {
      target: { value: "654321" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() => expect(remoteRuntimeMock.pairWithMachine).toHaveBeenCalledWith({
      input: expect.stringMatching(/^https:\/\/ade-app\.dev\/pair#/),
      pin: "654321",
      deviceName: "This computer",
    }));
    await waitFor(() => expect(remoteRuntimeMock.connect).toHaveBeenCalledWith("target-1"));
    expect(remoteRuntimeMock.saveTarget).not.toHaveBeenCalled();
  });

  it("does not treat a raw Tailscale peer as an implicit SSH pairing", async () => {
    remoteRuntimeMock.listTargets.mockResolvedValue([]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [
        {
          id: "tailscale:peer-linux",
          serviceName: "Tailscale peer",
          machineName: "Linux box",
          hostIdentity: "peer-linux",
          hostName: "linux-box",
          port: 22,
          addresses: ["100.64.0.20"],
          primaryRoute: "100.64.0.20",
          tailscaleAddress: "100.64.0.20",
          runtimeKind: "tailscale-peer",
          runtimeVersion: null,
          os: "linux",
          connectable: true,
          projectIds: [],
          projectCount: null,
          lastSeenAt: 1234,
        },
      ],
      diagnostics: [],
    });
    installAdeMock();

    render(<RemoteTargetList />);

    openAddMode("Find nearby");

    await screen.findByText(/No computers found/);
    expect(screen.queryByText("Linux box")).toBeNull();
    expect(screen.queryByText(/SSH/i)).toBeNull();
  });

  it("prefers the structured connection error message without rewriting it", async () => {
    const target = {
      id: "target-1",
      name: "Mac Studio",
      hostname: "studio.local",
      sshUser: null,
      port: 22,
      sshKeyPath: null,
      lastSeenArch: null,
      runtimeBinaryVersion: null,
      lastConnectedAt: null,
    };
    Object.defineProperty(remoteRuntimeMock, "getConnectionSnapshot", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        connections: [
          {
            target,
            state: "error",
            arch: null,
            version: null,
            projects: [],
            lastError: "All configured authentication methods failed",
            lastErrorInfo: {
              kind: "ssh_auth",
              message:
                'SSH authentication failed for user(s) "ade" using key /Users/ade/.ssh/id_ed25519.',
            },
            lastAttemptedAt: 1234,
            connectedAt: null,
          },
        ],
        connectedCount: 0,
        updatedAt: 1234,
      }),
    });
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    installAdeMock();

    render(<RemoteTargetList />);

    // A failure the person did not cause by pressing Connect opens from ···.
    await screen.findByRole("button", { name: "Actions for Mac Studio" });
    fireEvent.click(menuAction("Why offline?"));
    expect(
      await screen.findByText(
        'SSH authentication failed for user(s) "ade" using key /Users/ade/.ssh/id_ed25519.',
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText(
        "SSH authentication failed. Check the SSH user, key path, and that this key is allowed on the remote machine.",
      ),
    ).toBeNull();
  });

  it("connects a saved machine without listing remote projects in the connection manager", async () => {
    const target = {
      id: "target-1",
      name: "Mac Studio",
      hostname: "studio.local",
      sshUser: "ade",
      port: 22,
      sshKeyPath: null,
      lastSeenArch: "darwin-arm64",
      runtimeBinaryVersion: "1.0.0",
      lastConnectedAt: null,
    };
    const project = {
      projectId: "project-1",
      rootPath: "/remote/ADE",
      displayName: "ADE",
      addedAt: 1,
      lastOpenedAt: 2,
      gitOriginUrl: "git@github.com:example/ade.git",
    };
    remoteRuntimeMock.listTargets.mockResolvedValue([target]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    remoteRuntimeMock.connect.mockResolvedValue({
      target,
      arch: "darwin-arm64",
      version: "0.9.0",
      compatibilityWarnings: [
        "This machine is on ADE 1.0.0. The other machine is on 0.9.0. They can still connect — update the other machine when you can.",
      ],
      projects: [project],
    });
    lanesMock.list.mockResolvedValue([]);
    installAdeMock();

    render(<RemoteTargetList />);

    await waitFor(() =>
      expect(screen.getAllByText("Mac Studio").length).toBeGreaterThan(0),
    );
    const connectButton = screen
      .getAllByRole("button", { name: "Connect" })
      .find((button) => !button.hasAttribute("disabled"));
    expect(connectButton).toBeTruthy();
    fireEvent.click(connectButton!);
    await waitFor(() =>
      expect(remoteRuntimeMock.connect).toHaveBeenCalledWith("target-1"),
    );
    expect(rowOffers("Disconnect")).toBe(true);
    expect(screen.queryByText(/Never connected/)).toBeNull();
    // A connected row names where it is now; the version chip carries the
    // build instead of a separate version-skew sentence.
    expect(screen.getByText("Online")).toBeTruthy();
    expect(screen.getByText("0.9.0")).toBeTruthy();
    expect(screen.queryByText(/They can still connect/)).toBeNull();
    expect(screen.queryByText("/remote/ADE")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();

    fireEvent.click(menuAction("Disconnect"));
    await waitFor(() =>
      expect(remoteRuntimeMock.disconnect).toHaveBeenCalledWith("target-1", {
        manual: true,
      }),
    );
    // The hollow dot and the section already say "not connected", so the line
    // only carries when the machine was last seen.
    expect(screen.getByText(/^Last seen /)).toBeTruthy();
  });

  it("locks only the connecting row, and Cancel ends that attempt without an error", async () => {
    const savedTarget = (id: string, name: string) => ({
      id,
      name,
      hostname: `${id}.local`,
      sshUser: "ade",
      port: 22,
      sshKeyPath: null,
      lastSeenArch: "darwin-arm64",
      runtimeBinaryVersion: "1.0.0",
      lastConnectedAt: null,
    });
    remoteRuntimeMock.listTargets.mockResolvedValue([
      savedTarget("alpha", "Alpha"),
      savedTarget("beta", "Beta"),
    ]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    let failAlphaLate: (error: Error) => void = () => {};
    remoteRuntimeMock.connect.mockImplementation(
      (targetId: string) =>
        new Promise((_resolve, reject) => {
          if (targetId === "alpha") failAlphaLate = reject;
        }),
    );
    remoteRuntimeMock.disconnect.mockResolvedValue(undefined);
    lanesMock.list.mockResolvedValue([]);
    installAdeMock();

    render(<RemoteTargetList />);
    // Two computers that are not connected fold to one line until opened.
    fireEvent.click(await screen.findByRole("button", { name: "Show not connected computers" }));
    await screen.findByText("Alpha");
    const enabledConnects = () =>
      screen
        .getAllByRole("button", { name: "Connect" })
        .filter((button) => !button.hasAttribute("disabled"));
    expect(enabledConnects()).toHaveLength(2);
    fireEvent.click(enabledConnects()[0]!);
    await waitFor(() =>
      expect(remoteRuntimeMock.connect).toHaveBeenCalledWith("alpha"),
    );

    // Alpha is connecting; Beta keeps every action.
    const cancel = screen.getByRole("button", {
      name: "Cancel connecting to Alpha",
    });
    expect(enabledConnects()).toHaveLength(1);
    expect(menuAction("Remove Beta", "Beta").hasAttribute("disabled")).toBe(false);
    openRowMenu("Beta");
    expect(menuAction("Remove Alpha", "Alpha").hasAttribute("disabled")).toBe(false);
    openRowMenu("Alpha");

    fireEvent.click(cancel);
    await waitFor(() =>
      expect(remoteRuntimeMock.disconnect).toHaveBeenCalledWith("alpha", {
        manual: true,
      }),
    );
    await waitFor(() => expect(enabledConnects()).toHaveLength(2));
    expect(
      screen.queryByRole("button", { name: "Cancel connecting to Alpha" }),
    ).toBeNull();

    // Main's answer to the cancelled attempt arrives late and is ignored.
    await act(async () => {
      failAlphaLate(new Error("late connect failure"));
    });
    expect(screen.queryByText(/late connect failure/)).toBeNull();
    expect(enabledConnects()).toHaveLength(2);
  });

  it("keeps an account row locked until a cancelled pairing finishes in main", async () => {
    remoteRuntimeMock.listTargets.mockResolvedValue([]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    let finishPairing: (error: Error) => void = () => {};
    accountMock.pairMachine.mockReturnValue(
      new Promise((_resolve, reject) => {
        finishPairing = reject;
      }),
    );
    installAdeMock();

    render(
      <RemoteTargetList
        accountMachines={[accountMachine({ machineKey: "mk-stop", name: "Stop Studio" })]}
        accountMachinesState="ok"
        accountSignedIn
      />,
    );
    await screen.findByText("Stop Studio");
    const row = getAccountRow("Stop Studio");
    fireEvent.click(within(row).getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(accountMock.pairMachine).toHaveBeenCalledTimes(1));

    fireEvent.click(
      within(row).getByRole("button", { name: "Cancel connecting to Stop Studio" }),
    );
    // Main cannot interrupt a pairing: a second one must not start meanwhile.
    const stopping = await within(row).findByRole("button", { name: "Stopping…" });
    expect(stopping.hasAttribute("disabled")).toBe(true);
    fireEvent.click(stopping);
    expect(accountMock.pairMachine).toHaveBeenCalledTimes(1);

    await act(async () => {
      finishPairing(new Error("cancelled pairing ended"));
    });
    const connect = await within(row).findByRole("button", { name: "Connect" });
    expect(connect.hasAttribute("disabled")).toBe(false);
    expect(screen.queryByText(/cancelled pairing ended/)).toBeNull();
  });

  it("does not let an older event overwrite a local connection-setting snapshot", async () => {
    const target = {
      id: "target-1",
      name: "Mac Studio",
      hostname: "studio.local",
      sshUser: "ade",
      port: 22,
      sshKeyPath: null,
      lastSeenArch: "darwin-arm64",
      runtimeBinaryVersion: "1.0.0",
      lastConnectedAt: null,
      autoConnect: false,
    };
    Object.defineProperty(remoteRuntimeMock, "getConnectionSnapshot", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        connections: [{
          target,
          state: "idle",
          arch: target.lastSeenArch,
          version: target.runtimeBinaryVersion,
          projects: [],
          lastError: null,
          lastAttemptedAt: null,
          connectedAt: null,
        }],
        connectedCount: 0,
        updatedAt: 10,
      }),
    });
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    installAdeMock();
    let emitSnapshot: ((snapshot: {
      connections: Array<{
        target: typeof target;
        state: "idle";
        arch: string;
        version: string;
        projects: never[];
        lastError: null;
        lastAttemptedAt: null;
        connectedAt: null;
      }>;
      connectedCount: number;
      updatedAt: number;
    }) => void) | undefined;
    remoteRuntimeMock.onConnectionSnapshotChanged.mockImplementation((listener) => {
      emitSnapshot = listener;
      return () => {};
    });
    const updatedTarget = { ...target, autoConnect: true };
    remoteRuntimeMock.setAutoConnect.mockResolvedValue(updatedTarget);
    vi.spyOn(Date, "now").mockReturnValue(20);

    render(<RemoteTargetList />);

    await screen.findByText("Mac Studio");
    fireEvent.click(menuAction("Edit"));
    const checkbox = screen.getByRole("checkbox", {
      name: /Reconnect automatically/,
    }) as HTMLInputElement;
    fireEvent.click(checkbox);
    await waitFor(() => expect(checkbox.checked).toBe(true));

    act(() => {
      emitSnapshot?.({
        connections: [{
          target,
          state: "idle",
          arch: target.lastSeenArch,
          version: target.runtimeBinaryVersion,
          projects: [],
          lastError: null,
          lastAttemptedAt: null,
          connectedAt: null,
        }],
        connectedCount: 0,
        updatedAt: 15,
      });
    });

    expect(checkbox.checked).toBe(true);
  });

  it("does not disconnect when the disconnect confirmation callback rejects it", async () => {
    const target = {
      id: "target-1",
      name: "Mac Studio",
      hostname: "studio.local",
      sshUser: "ade",
      port: 22,
      sshKeyPath: null,
      lastSeenArch: "darwin-arm64",
      runtimeBinaryVersion: "1.0.0",
      lastConnectedAt: null,
    };
    remoteRuntimeMock.listTargets.mockResolvedValue([target]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    remoteRuntimeMock.connect.mockResolvedValue({
      target,
      arch: "darwin-arm64",
      version: "1.0.0",
      projects: [],
    });
    const onDisconnectRequested = vi.fn(async () => false);
    installAdeMock();

    render(<RemoteTargetList onDisconnectRequested={onDisconnectRequested} />);

    await waitFor(() =>
      expect(screen.getAllByText("Mac Studio").length).toBeGreaterThan(0),
    );
    const connectButton = screen
      .getAllByRole("button", { name: "Connect" })
      .find((button) => !button.hasAttribute("disabled"));
    fireEvent.click(connectButton!);
    // A connected row reads "Online"; wait on that, then check its menu.
    await screen.findByText("Online");
    expect(rowOffers("Disconnect")).toBe(true);

    fireEvent.click(menuAction("Disconnect"));

    await waitFor(() =>
      expect(onDisconnectRequested).toHaveBeenCalledWith(
        expect.objectContaining({ id: "target-1", name: "Mac Studio" }),
      ),
    );
    expect(remoteRuntimeMock.disconnect).not.toHaveBeenCalled();
    expect(rowOffers("Disconnect")).toBe(true);
  });

  it("toggles the saved machine edit details from the row's Edit action", async () => {
    const target = {
      id: "target-1",
      name: "Mac Studio",
      hostname: "100.75.20.63",
      sshUser: "admin",
      port: 22,
      sshKeyPath: "/Users/arul/.ssh/id_ed25519",
      lastSeenArch: "darwin-arm64",
      runtimeBinaryVersion: "1.0.0",
      lastConnectedAt: null,
    };
    remoteRuntimeMock.listTargets.mockResolvedValue([target]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    installAdeMock();

    render(<RemoteTargetList />);

    await waitFor(() =>
      expect(screen.getAllByText("Mac Studio").length).toBeGreaterThan(0),
    );
    expect(screen.queryByText("Edit Mac Studio")).toBeNull();

    fireEvent.click(menuAction("Edit"));

    expect(screen.getByText("Edit Mac Studio")).toBeTruthy();
    expect((screen.getByLabelText("Host") as HTMLInputElement).value).toBe(
      "100.75.20.63",
    );

    fireEvent.click(menuAction("Edit"));

    expect(screen.queryByText("Edit Mac Studio")).toBeNull();
  });

  it("keeps a paired target and creates one manual SSH route when its host changes", async () => {
    const target = {
      id: "target-paired",
      name: "Paired Studio",
      hostname: "studio.local",
      transport: "paired" as const,
      pairedMachine: {
        hostIdentity: "host-device-1",
        machineKey: "machine-key-1",
      },
      sshUser: "admin",
      port: 22,
      sshKeyPath: "/Users/admin/.ssh/id_ed25519",
      routes: [
        {
          hostname: "studio.local",
          port: null,
          source: "bonjour" as const,
          lastSucceededAt: null,
        },
      ],
      lastSeenArch: "darwin-arm64",
      runtimeBinaryVersion: "1.0.0",
      lastConnectedAt: null,
    };
    const updatedTarget = {
      ...target,
      name: "Renamed Studio",
      hostname: "100.75.20.64",
    };
    remoteRuntimeMock.listTargets.mockResolvedValue([target]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    remoteRuntimeMock.saveTarget.mockResolvedValue(updatedTarget);
    remoteRuntimeMock.connect.mockResolvedValue({
      target: updatedTarget,
      arch: "darwin-arm64",
      version: "1.0.0",
      projects: [],
    });
    installAdeMock();

    render(<RemoteTargetList />);

    await screen.findByText("Paired Studio");
    fireEvent.click(menuAction("Edit"));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Renamed Studio" },
    });
    fireEvent.change(screen.getByLabelText("Host"), {
      target: { value: "100.75.20.64" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save and connect" }));

    await waitFor(() =>
      expect(remoteRuntimeMock.saveTarget).toHaveBeenCalled(),
    );
    const savedInput = remoteRuntimeMock.saveTarget.mock.calls[0]?.[0];
    expect(savedInput.transport).toBe("paired");
    expect(savedInput.pairedMachine).toEqual(target.pairedMachine);
    expect(savedInput.hostname).toBe("100.75.20.64");
    expect(savedInput.routes).toEqual([
      {
        hostname: "100.75.20.64",
        port: 22,
        source: "manual",
        lastSucceededAt: null,
      },
    ]);
    expect(remoteRuntimeMock.removeTarget).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(remoteRuntimeMock.connect).toHaveBeenCalledWith("target-paired"),
    );
  });

  it("shows an actionable message when the SSH host-key probe is reset", async () => {
    const target = {
      id: "target-1",
      name: "Mac Studio",
      hostname: "100.75.20.63",
      sshUser: "admin",
      port: 22,
      sshKeyPath: null,
      lastSeenArch: null,
      runtimeBinaryVersion: null,
      lastConnectedAt: null,
    };
    remoteRuntimeMock.listTargets.mockResolvedValue([target]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    installAdeMock();
    remoteRuntimeMock.getSshHostKeyTrust.mockRejectedValue(
      new Error(
        "Error invoking remote method 'ade.remoteRuntime.getSshHostKeyTrust': Error: read ECONNRESET",
      ),
    );

    render(<RemoteTargetList />);

    await waitFor(() =>
      expect(screen.getAllByText("Mac Studio").length).toBeGreaterThan(0),
    );
    const connectButton = screen
      .getAllByRole("button", { name: "Connect" })
      .find((button) => !button.hasAttribute("disabled"));
    expect(connectButton).toBeTruthy();
    fireEvent.click(connectButton!);

    await waitFor(() =>
      expect(
        screen.getByText(
          /SSH server closed the connection before DAEX could finish the SSH handshake/,
        ),
      ).toBeTruthy(),
    );
    expect(screen.queryByText(/Error invoking remote method/)).toBeNull();
    expect(screen.queryByText(/read ECONNRESET/)).toBeNull();
    expect(remoteRuntimeMock.connect).not.toHaveBeenCalled();
  });

  it("prompts to trust a new machine identity before connecting", async () => {
    const target = {
      id: "target-1",
      name: "Mac Studio",
      hostname: "studio.local",
      sshUser: "ade",
      port: 22,
      sshKeyPath: null,
      lastSeenArch: null,
      runtimeBinaryVersion: null,
      lastConnectedAt: null,
    };
    remoteRuntimeMock.listTargets.mockResolvedValue([target]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    remoteRuntimeMock.getSshHostKeyTrust.mockResolvedValueOnce({
      state: "needs_trust",
      targetId: "target-1",
      host: "studio.local",
      port: 22,
      route: {
        hostname: "studio.local",
        port: 22,
        source: "manual",
        lastSucceededAt: null,
      },
      keyType: "ssh-ed25519",
      fingerprintSha256: "SHA256:abc123",
      knownHostsPath: "/Users/test/.ssh/known_hosts",
    });
    remoteRuntimeMock.trustSshHostKey.mockResolvedValue({
      trusted: true,
      identity: {
        targetId: "target-1",
        host: "studio.local",
        port: 22,
        route: {
          hostname: "studio.local",
          port: 22,
          source: "manual",
          lastSucceededAt: null,
        },
        keyType: "ssh-ed25519",
        fingerprintSha256: "SHA256:abc123",
        knownHostsPath: "/Users/test/.ssh/known_hosts",
      },
    });
    remoteRuntimeMock.connect.mockResolvedValue({
      target,
      arch: "darwin-arm64",
      version: "1.0.0",
      projects: [],
    });
    installAdeMock();

    render(<RemoteTargetList />);

    await waitFor(() =>
      expect(screen.getAllByText("Mac Studio").length).toBeGreaterThan(0),
    );
    const connectButton = screen
      .getAllByRole("button", { name: "Connect" })
      .find((button) => !button.hasAttribute("disabled"));
    fireEvent.click(connectButton!);

    await waitFor(() =>
      expect(screen.getByText("Trust this machine")).toBeTruthy(),
    );
    expect(screen.getByText("SHA256:abc123")).toBeTruthy();
    expect(remoteRuntimeMock.connect).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Trust & connect" }));

    await waitFor(() =>
      expect(remoteRuntimeMock.trustSshHostKey).toHaveBeenCalledWith(
        "target-1",
        "SHA256:abc123",
      ),
    );
    await waitFor(() =>
      expect(remoteRuntimeMock.connect).toHaveBeenCalledWith("target-1"),
    );
    expect(screen.getByText("Connected")).toBeTruthy();
  });

  it("surfaces SSH trust when a paired connection falls back after connect starts", async () => {
    const target = {
      id: "target-paired",
      name: "Paired Studio",
      hostname: "studio.local",
      transport: "paired" as const,
      pairedMachine: { hostIdentity: "host-device-1", machineKey: null },
      sshUser: "ade",
      port: 22,
      sshKeyPath: null,
      lastSeenArch: null,
      runtimeBinaryVersion: null,
      lastConnectedAt: null,
    };
    const trustRequired = {
      state: "needs_trust" as const,
      targetId: target.id,
      host: target.hostname,
      port: 22,
      route: {
        hostname: target.hostname,
        port: 22,
        source: "manual" as const,
        lastSucceededAt: null,
      },
      keyType: "ssh-ed25519",
      fingerprintSha256: "SHA256:fallback",
      knownHostsPath: "/Users/test/.ssh/known_hosts",
    };
    remoteRuntimeMock.listTargets.mockResolvedValue([target]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    remoteRuntimeMock.connect.mockRejectedValue(
      new Error("SSH host key verification failed during paired fallback."),
    );
    installAdeMock();
    remoteRuntimeMock.getSshHostKeyTrust
      .mockResolvedValueOnce({ state: "trusted" })
      .mockResolvedValueOnce(trustRequired);

    render(<RemoteTargetList />);

    await screen.findByText("Paired Studio");
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    await screen.findByText("Trust this machine");
    expect(screen.getByText("SHA256:fallback")).toBeTruthy();
    expect(remoteRuntimeMock.connect).toHaveBeenCalledTimes(1);
    expect(remoteRuntimeMock.getSshHostKeyTrust).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/SSH host-key verification failed/)).toBeNull();
  });

  it("hides discovered machines that are already saved as SSH targets", async () => {
    const target = {
      id: "target-1",
      name: "Mac Studio",
      hostname: "aruls-mac-studio.tail7497a6.ts.net",
      sshUser: null,
      port: null,
      sshKeyPath: null,
      routes: [
        {
          hostname: "aruls-mac-studio.tail7497a6.ts.net",
          port: null,
          source: "tailscale",
          lastSucceededAt: null,
        },
      ],
      lastSeenArch: "darwin-arm64",
      runtimeBinaryVersion: "1.0.0",
      lastConnectedAt: null,
    };
    remoteRuntimeMock.listTargets.mockResolvedValue([target]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [
        {
          id: "tailscale::mac-studio",
          serviceName: "tailscale-ssh",
          machineName: "Arul's Mac Studio",
          hostIdentity: "mac-studio",
          hostName: "aruls-mac-studio.tail7497a6.ts.net",
          port: 22,
          addresses: [],
          primaryRoute: "aruls-mac-studio.tail7497a6.ts.net",
          tailscaleAddress: "aruls-mac-studio.tail7497a6.ts.net",
          runtimeKind: "tailscale-peer",
          runtimeVersion: null,
          projectIds: [],
          projectCount: 0,
          lastSeenAt: 1234,
        },
      ],
      diagnostics: [],
    });
    installAdeMock();

    render(<RemoteTargetList />);

    await waitFor(() =>
      expect(screen.getAllByText("Mac Studio").length).toBeGreaterThan(0),
    );
    expect(screen.queryByText("Arul's Mac Studio")).toBeNull();
    expect(screen.queryByRole("button", { name: "Use host" })).toBeNull();
    expect(screen.queryByText("Nearby machines are already saved.")).toBeNull();
  });

  it("matches saved Bonjour machines by SSH default port instead of the ADE service port", async () => {
    const target = {
      id: "target-1",
      name: "Studio",
      hostname: "studio.local",
      sshUser: null,
      port: null,
      sshKeyPath: null,
      routes: [
        {
          hostname: "studio.local",
          port: null,
          source: "bonjour",
          lastSucceededAt: null,
        },
      ],
      lastSeenArch: null,
      runtimeBinaryVersion: null,
      lastConnectedAt: null,
    };
    remoteRuntimeMock.listTargets.mockResolvedValue([target]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [
        {
          id: "bonjour::studio",
          serviceName: "ADE Studio",
          machineName: "Studio",
          hostIdentity: "studio",
          hostName: "studio.local",
          port: 8787,
          addresses: [],
          primaryRoute: "studio.local",
          tailscaleAddress: null,
          runtimeKind: "daemon",
          runtimeVersion: "1.0.0",
          projectIds: [],
          projectCount: 0,
          lastSeenAt: 1234,
        },
      ],
      diagnostics: [],
    });
    installAdeMock();

    render(<RemoteTargetList />);

    await waitFor(() =>
      expect(screen.getAllByText("Studio").length).toBeGreaterThan(0),
    );
    expect(screen.queryByText("studio.local:8787")).toBeNull();
    expect(screen.queryByRole("button", { name: "Use host" })).toBeNull();
    expect(screen.queryByText("Nearby machines are already saved.")).toBeNull();
  });

  it("keeps the saved connected state without surfacing raw tailnet peers as setup choices", async () => {
    const connectedTarget = {
      id: "target-c",
      name: "Connected Mac",
      hostname: "100.64.0.5",
      sshUser: "ade",
      port: 22,
      sshKeyPath: null,
      lastSeenArch: "darwin-arm64",
      runtimeBinaryVersion: "1.0.0",
      lastConnectedAt: 1,
    };
    Object.defineProperty(remoteRuntimeMock, "getConnectionSnapshot", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        connections: [
          {
            target: connectedTarget,
            state: "connected",
            arch: "darwin-arm64",
            version: "1.0.0",
            route: { kind: "tailnet", endpoint: "100.64.0.5", latencyMs: 4 },
            projects: [],
            lastError: null,
            lastAttemptedAt: 1,
            connectedAt: 1,
          },
        ],
        connectedCount: 1,
        updatedAt: 1,
      }),
    });
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [
        {
          id: "tailscale:windows-pc",
          serviceName: "Tailscale peer",
          machineName: "Windows PC",
          hostIdentity: "windows-pc",
          hostName: "windows-pc",
          port: 22,
          addresses: ["100.64.0.12"],
          primaryRoute: "100.64.0.12",
          tailscaleAddress: "100.64.0.12",
          runtimeKind: "tailscale-peer",
          runtimeVersion: null,
          os: "windows",
          connectable: false,
          unsupportedReason: "Windows — not supported yet",
          projectIds: [],
          projectCount: null,
          lastSeenAt: 1234,
        },
      ],
      diagnostics: [],
    });
    installAdeMock();

    render(<RemoteTargetList />);

    await waitFor(() =>
      expect(screen.getAllByText("Connected Mac").length).toBeGreaterThan(0),
    );
    expect(screen.getByText("Connected")).toBeTruthy();
    expect(rowOffers("Disconnect")).toBe(true);

    openAddMode("Find nearby");
    // Opening Find nearby scans again; the answer lands when the scan does.
    expect(await screen.findByText(/No computers found/)).toBeTruthy();
    expect(screen.queryByText("Windows PC")).toBeNull();
    expect(screen.queryByText("Windows — not supported yet")).toBeNull();
  });

  it("reveals capped technical detail behind the error card expander", async () => {
    const target = {
      id: "target-1",
      name: "Mac Studio",
      hostname: "studio.local",
      sshUser: null,
      port: 22,
      sshKeyPath: null,
      lastSeenArch: null,
      runtimeBinaryVersion: null,
      lastConnectedAt: null,
    };
    Object.defineProperty(remoteRuntimeMock, "getConnectionSnapshot", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        connections: [
          {
            target,
            state: "error",
            arch: null,
            version: null,
            projects: [],
            lastError: "ENOSPC",
            lastErrorInfo: {
              kind: "disk_full",
              message: "The remote machine is out of disk space.",
              detail: "df: /: 100% used (0 bytes free)\nextract aborted",
            },
            lastAttemptedAt: 1,
            connectedAt: null,
          },
        ],
        connectedCount: 0,
        updatedAt: 1,
      }),
    });
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    installAdeMock();

    render(<RemoteTargetList />);

    await screen.findByRole("button", { name: "Actions for Mac Studio" });
    fireEvent.click(menuAction("Why offline?"));
    expect(
      await screen.findByText("The remote machine is out of disk space."),
    ).toBeTruthy();
    // The raw error shows as one line; the rest opens from it.
    expect(screen.queryByText(/extract aborted/)).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: /100% used/ }),
    );

    expect(screen.getByText(/extract aborted/)).toBeTruthy();
  });

  it("shows bounded privacy-safe route diagnostics without endpoint paths", async () => {
    const target = {
      id: "target-1",
      name: "Mac Studio",
      hostname: "studio.local",
      sshUser: null,
      port: 22,
      sshKeyPath: null,
      lastSeenArch: null,
      runtimeBinaryVersion: null,
      lastConnectedAt: null,
      transport: "paired" as const,
    };
    Object.defineProperty(remoteRuntimeMock, "getConnectionSnapshot", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        connections: [
          {
            target,
            state: "error",
            arch: null,
            version: null,
            projects: [],
            lastError: "Connection failed",
            lastErrorInfo: {
              kind: "generic",
              message: "ADE could not reach this machine.",
              correlationId: "123e4567-e89b-42d3-a456-426614174000",
              attempts: [
                {
                  kind: "lan",
                  host: "studio.local:8787",
                  startedAt: 1,
                  durationMs: 250.4,
                  outcome: "failed",
                  failure: "timeout",
                },
                {
                  kind: "relay",
                  host: "wss://relay.example/connect/machine?token=secret",
                  startedAt: 2,
                  durationMs: 81.2,
                  outcome: "failed",
                  failure: "unreachable",
                },
              ],
            },
            lastAttemptedAt: 1,
            connectedAt: null,
          },
        ],
        connectedCount: 0,
        updatedAt: 1,
      }),
    });
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    installAdeMock();

    render(<RemoteTargetList />);

    await screen.findByRole("button", { name: "Actions for Mac Studio" });
    fireEvent.click(menuAction("Why offline?"));
    fireEvent.click(await screen.findByText("Details"));
    expect(screen.getByText("studio.local:8787 · 250ms · Failed — timed out")).toBeTruthy();
    expect(screen.getByText("relay.example · 81ms · Failed — no answer")).toBeTruthy();
    expect(screen.getByText("123e4567-e89b-42d3-a456-426614174000")).toBeTruthy();
    expect(screen.queryByText(/connect\/machine/)).toBeNull();
    expect(screen.queryByText(/token=secret/)).toBeNull();
  });

  it("surfaces discovery warnings separately from empty results", async () => {
    remoteRuntimeMock.listTargets.mockResolvedValue([]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [
        {
          source: "bonjour",
          severity: "warning",
          code: "bonjour-discovery-failed",
          message: "LAN discovery failed; Tailscale discovery still ran.",
          detail: "boom",
        },
      ],
    });
    installAdeMock();

    render(<RemoteTargetList />);

    const warning = await waitFor(() =>
      screen.getByText("LAN discovery failed; Tailscale discovery still ran."),
    );
    expect(warning.querySelector("svg")).not.toBeNull();
    expect(screen.getByText("Connect your other computers")).toBeTruthy();
  });

  it("adopts a desktop account machine as paired-only instead of saving a broken SSH target", async () => {
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    const savedTarget = {
      id: "target-account",
      name: "Cloud Studio",
      hostname: "100.92.14.3",
      transport: "paired" as const,
      pairedMachine: { hostIdentity: "dev_cloud", machineKey: "mk_cloud" },
      sshUser: null,
      port: null,
      sshKeyPath: null,
      routes: null,
      lastSeenArch: null,
      runtimeBinaryVersion: null,
      lastConnectedAt: null,
    };
    remoteRuntimeMock.listTargets
      .mockResolvedValueOnce([])
      .mockResolvedValue([savedTarget]);
    accountMock.pairMachine.mockResolvedValue({
      targetId: savedTarget.id,
      machineKey: "mk_cloud",
      deviceId: "dev_cloud",
      name: "Cloud Studio",
    });
    remoteRuntimeMock.connect.mockResolvedValue({
      target: savedTarget,
      arch: "darwin-arm64",
      version: "1.0.0",
      projects: [],
    });
    installAdeMock();

    const accountMachines: AdeAccountMachine[] = [
      {
        machineKey: "mk_cloud",
        deviceId: "dev_cloud",
        name: "Cloud Studio",
        platform: "darwin",
        deviceType: "desktop",
        reachableEndpoints: [
          { kind: "tailnet", url: "http://100.92.14.3:8787" },
          {
            kind: "relay",
            url: `${DEFAULT_ADE_TUNNEL_RELAY_URL.replace("https:", "wss:")}/connect/mk_cloud`,
          },
        ],
        lastSeenAt: Date.now() - 30_000,
        online: true,
      },
    ];

    render(
      <RemoteTargetList
        accountMachines={accountMachines}
        accountMachinesState="ok"
        accountSignedIn
      />,
    );

    await waitFor(() =>
      expect(screen.getByText("Cloud Studio")).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() =>
      expect(accountMock.pairMachine).toHaveBeenCalledWith("mk_cloud"),
    );
    expect(remoteRuntimeMock.saveTarget).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(remoteRuntimeMock.connect).toHaveBeenCalledWith("target-account"),
    );
  });

  // A saved paired target that is also an account machine, failing with one
  // structured cause. Shared so the positive and negative cases differ by
  // exactly the `failure` value and nothing else.
  function renderAccountPairingFailure(failure: string) {
    const savedTarget: RemoteRuntimeTarget = {
      id: "target-account",
      name: "Cloud Studio",
      hostname: "cloud-studio",
      transport: "paired",
      pairedMachine: { hostIdentity: "dev_cloud", machineKey: "mk_cloud" },
      sshUser: null,
      port: null,
      sshKeyPath: null,
      lastSeenArch: null,
      runtimeBinaryVersion: null,
      lastConnectedAt: null,
    };
    const accountMachines: AdeAccountMachine[] = [
      {
        machineKey: "mk_cloud",
        deviceId: "dev_cloud",
        name: "Cloud Studio",
        platform: "darwin",
        deviceType: "desktop",
        reachableEndpoints: [],
        lastSeenAt: Date.now() - 30_000,
        online: true,
      },
    ];
    const message = "Cloud Studio says this device's pairing is out of date — pair it again.";
    remoteRuntimeMock.listTargets.mockResolvedValue([savedTarget]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({ machines: [], diagnostics: [] });
    Object.defineProperty(remoteRuntimeMock, "getConnectionSnapshot", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        connections: [
          {
            target: savedTarget,
            state: "error" as const,
            arch: null,
            version: null,
            projects: [],
            lastError: message,
            lastErrorInfo: {
              kind: "generic" as const,
              message,
              failure,
              correlationId: "123e4567-e89b-42d3-a456-426614174000",
              attempts: [
                {
                  kind: "lan" as const,
                  host: "192.168.1.240:8788",
                  startedAt: 1,
                  durationMs: 12,
                  outcome: "failed" as const,
                  failure,
                },
              ],
            },
            lastAttemptedAt: 1,
            connectedAt: null,
          },
        ],
        connectedCount: 0,
        updatedAt: 1,
      }),
    });
    accountMock.pairMachine.mockResolvedValue({
      targetId: savedTarget.id,
      machineKey: "mk_cloud",
      deviceId: "dev_cloud",
      name: "Cloud Studio",
    });
    remoteRuntimeMock.connect.mockResolvedValue({
      target: savedTarget,
      arch: "darwin-arm64",
      version: "1.0.0",
      projects: [],
    });
    installAdeMock();
    render(
      <RemoteTargetList
        accountMachines={accountMachines}
        accountMachinesState="ok"
        accountSignedIn
      />,
    );
  }

  it("offers one explicit Pair again when a machine rejects the saved pairing", async () => {
    renderAccountPairingFailure("pairing");

    await screen.findByRole("button", { name: "Actions for Cloud Studio" });
    fireEvent.click(menuAction("Test"));
    const pairAgain = await screen.findByRole("button", { name: "Pair again" });
    // The headline is one plain sentence; the addresses live behind a
    // collapsed Details, never in the line the user reads first.
    const headline = screen.getByText(/pairing is out of date/);
    expect(headline.textContent).not.toContain("192.168");
    expect(headline.textContent).not.toContain("8788");
    expect(document.querySelector("details")?.hasAttribute("open")).toBe(false);
    fireEvent.click(await screen.findByText("Details"));
    expect(screen.getByText(/192\.168\.1\.240:8788/)).toBeTruthy();
    expect(screen.getByText("123e4567-e89b-42d3-a456-426614174000")).toBeTruthy();

    // Nothing re-pairs on its own; the user has to press it.
    expect(accountMock.pairMachine).not.toHaveBeenCalled();
    fireEvent.click(pairAgain);
    await waitFor(() =>
      expect(accountMock.pairMachine).toHaveBeenCalledWith("mk_cloud"),
    );
  });

  it("does not offer Pair again when the machine was simply unreachable", async () => {
    renderAccountPairingFailure("unreachable");

    await screen.findByRole("button", { name: "Actions for Cloud Studio" });
    fireEvent.click(menuAction("Test"));
    await screen.findByText("Details");
    // Re-pairing cannot wake a sleeping Mac, so the action is not offered.
    expect(screen.queryByRole("button", { name: "Pair again" })).toBeNull();
  });

  it("does not claim the account is empty when the account list failed to load", async () => {
    remoteRuntimeMock.listTargets.mockResolvedValue([]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    installAdeMock();

    render(
      <RemoteTargetList
        accountMachines={[]}
        accountMachinesState="unavailable"
        accountSignedIn
      />,
    );

    await waitFor(() =>
      expect(screen.getByText(/Couldn't load machines from your account/i)).toBeTruthy(),
    );
    expect(screen.queryByText("Connect your other computers")).toBeNull();
  });

  it("does not repeat the account-load failure while signed out", async () => {
    remoteRuntimeMock.listTargets.mockResolvedValue([]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    installAdeMock();

    render(
      <RemoteTargetList
        accountMachines={[]}
        accountMachinesState="unavailable"
        accountSignedIn={false}
      />,
    );

    await screen.findByRole("button", { name: "Add machine" });
    expect(screen.queryByText(/Couldn't load machines from your account/i)).toBeNull();
    expect(screen.queryByText(/couldn't reach your DAEX account/i)).toBeNull();
  });

  it("shows an account connect failure only on the machine that failed", async () => {
    remoteRuntimeMock.listTargets.mockResolvedValue([]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    accountMock.pairMachine.mockRejectedValue(
      new Error("Account relay adoption failed."),
    );
    installAdeMock();

    render(
      <RemoteTargetList
        accountMachines={[
          accountMachine({ machineKey: "mk-failing", name: "Failing Studio" }),
          accountMachine({ machineKey: "mk-other", name: "Other Studio" }),
        ]}
        accountMachinesState="ok"
        accountSignedIn
      />,
    );

    await screen.findByText("Failing Studio");
    const failingRow = getAccountRow("Failing Studio");
    const otherRow = getAccountRow("Other Studio");
    fireEvent.click(
      within(failingRow).getByRole("button", { name: "Connect" }),
    );

    await waitFor(() =>
      expect(
        within(failingRow).getByText("Account relay adoption failed."),
      ).toBeTruthy(),
    );
    expect(
      within(otherRow).queryByText("Account relay adoption failed."),
    ).toBeNull();
  });

  it("offers nearby pairing only for a failed account row with a matching discovered machine", async () => {
    remoteRuntimeMock.listTargets.mockResolvedValue([]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [
        {
          id: "nearby-studio",
          serviceName: "ADE Sync Nearby Studio",
          machineName: "Nearby Studio",
          hostIdentity: "nearby-device",
          hostName: "nearby-studio.local",
          port: 8787,
          addresses: ["192.168.1.55"],
          primaryRoute: "192.168.1.55",
          tailscaleAddress: null,
          runtimeKind: "daemon",
          runtimeVersion: "1.0.0",
          connectable: true,
          projectIds: [],
          projectCount: 0,
          lastSeenAt: Date.now(),
        },
      ],
      diagnostics: [],
    });
    remoteRuntimeMock.parsePairingInput.mockResolvedValue({
      hostIdentity: {
        deviceId: "nearby-device",
        siteId: "",
        name: "Nearby Studio",
        platform: "macOS",
        deviceType: "desktop",
      },
      machineName: "Nearby Studio",
      endpoints: ["wss://192.168.1.55:8787"],
      requiresPin: true,
    });
    accountMock.pairMachine.mockRejectedValue(
      new Error("ADE relay was unavailable."),
    );
    installAdeMock();

    render(
      <RemoteTargetList
        accountMachines={[
          accountMachine({
            machineKey: "mk-nearby",
            deviceId: "nearby-device",
            name: "Nearby Studio",
          }),
          accountMachine({
            machineKey: "mk-unmatched",
            deviceId: "unmatched-device",
            name: "No Nearby Match",
          }),
        ]}
        accountMachinesState="ok"
        accountSignedIn
      />,
    );

    await screen.findByText("Nearby Studio");
    const matchingRow = getAccountRow("Nearby Studio");
    const unmatchedRow = getAccountRow("No Nearby Match");

    fireEvent.click(
      within(matchingRow).getByRole("button", { name: "Connect" }),
    );
    await waitFor(() =>
      expect(
        within(matchingRow).getByRole("button", {
          name: "It's on your network — Pair nearby instead ›",
        }),
      ).toBeTruthy(),
    );

    fireEvent.click(
      within(unmatchedRow).getByRole("button", { name: "Connect" }),
    );
    await waitFor(() =>
      expect(
        within(unmatchedRow).getByText("ADE relay was unavailable."),
      ).toBeTruthy(),
    );
    expect(
      within(unmatchedRow).queryByRole("button", {
        name: "It's on your network — Pair nearby instead ›",
      }),
    ).toBeNull();

    fireEvent.click(
      within(matchingRow).getByRole("button", {
        name: "It's on your network — Pair nearby instead ›",
      }),
    );

    const pinInput = await screen.findByLabelText("6-digit code");
    await waitFor(() =>
      expect(remoteRuntimeMock.parsePairingInput).toHaveBeenCalledWith(
        expect.stringMatching(/^https:\/\/ade-app\.dev\/pair#/),
      ),
    );
    expect(document.activeElement).toBe(pinInput);
  });

  it("shows account pairing progress on the matching row while it is connecting", async () => {
    remoteRuntimeMock.listTargets.mockResolvedValue([]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    accountMock.pairMachine.mockReturnValue(new Promise(() => {}));
    installAdeMock();

    render(
      <RemoteTargetList
        accountMachines={[
          accountMachine({ machineKey: "mk-progress", name: "Progress Studio" }),
        ]}
        accountMachinesState="ok"
        accountSignedIn
      />,
    );

    await screen.findByText("Progress Studio");
    const row = getAccountRow("Progress Studio");
    fireEvent.click(within(row).getByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(accountMock.pairMachine).toHaveBeenCalledWith("mk-progress"),
    );

    const progressListener = accountMock.onPairMachineProgress.mock.calls[0]?.[0] as
      | ((progress: {
          machineKey: string;
          stage: "relay";
          label: string;
        }) => void)
      | undefined;
    expect(progressListener).toBeTypeOf("function");
    act(() => {
      progressListener?.({
        machineKey: "mk-progress",
        stage: "relay",
        label: "Connecting through ADE relay…",
      });
    });

    expect(
      within(row).getByText("Connecting through ADE relay…"),
    ).toBeTruthy();
  });

  it("shows the winning account route briefly after connecting", async () => {
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
    const savedTarget = {
      id: "target-toast",
      name: "Toast Studio",
      hostname: "100.92.14.3",
      transport: "paired" as const,
      pairedMachine: {
        hostIdentity: "toast-device",
        machineKey: "mk-toast",
      },
      sshUser: null,
      port: null,
      sshKeyPath: null,
      routes: null,
      lastSeenArch: null,
      runtimeBinaryVersion: null,
      lastConnectedAt: null,
    };
    remoteRuntimeMock.listTargets
      .mockResolvedValueOnce([])
      .mockResolvedValue([savedTarget]);
    accountMock.pairMachine.mockResolvedValue({
      targetId: savedTarget.id,
      machineKey: "mk-toast",
      deviceId: "toast-device",
      name: "Toast Studio",
    });
    remoteRuntimeMock.connect.mockResolvedValue({
      target: savedTarget,
      arch: "darwin-arm64",
      version: "1.0.0",
      route: {
        kind: "tailnet",
        endpoint: "100.92.14.3",
        latencyMs: 12,
      },
      projects: [],
    });
    installAdeMock();

    render(
      <RemoteTargetList
        accountMachines={[
          accountMachine({
            machineKey: "mk-toast",
            deviceId: "toast-device",
            name: "Toast Studio",
          }),
        ]}
        accountMachinesState="ok"
        accountSignedIn
      />,
    );

    await screen.findByText("Toast Studio");
    const row = getAccountRow("Toast Studio");
    vi.useFakeTimers();
    fireEvent.click(within(row).getByRole("button", { name: "Connect" }));
    await act(async () => {
      for (let index = 0; index < 12; index += 1) {
        await Promise.resolve();
      }
    });

    expect(screen.getByText("Connected via Tailscale · 12ms")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(screen.queryByText("Connected via Tailscale · 12ms")).toBeNull();
  });

  it("never lists this computer as its own remote target (self-filter by machineKey or deviceId)", async () => {
    remoteRuntimeMock.listTargets.mockResolvedValue([]);
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({ machines: [], diagnostics: [] });
    installAdeMock();

    const machines: AdeAccountMachine[] = [
      {
        machineKey: "local-mk", // matches getLocalMachineIdentity().machineKey
        deviceId: "other-dev",
        name: "This Very Mac",
        platform: "darwin",
        deviceType: "desktop",
        reachableEndpoints: [],
        lastSeenAt: Date.now(),
        online: true,
      },
      {
        machineKey: "reinstalled-mk",
        deviceId: "local-dev", // matches getLocalMachineIdentity().deviceId (pre-reinstall row)
        name: "This computer Before Reinstall",
        platform: "darwin",
        deviceType: "desktop",
        reachableEndpoints: [],
        lastSeenAt: Date.now() - 60_000,
        online: false,
      },
      {
        machineKey: "mk_other",
        deviceId: "dev_other",
        name: "Other Studio",
        platform: "darwin",
        deviceType: "desktop",
        reachableEndpoints: [],
        lastSeenAt: Date.now(),
        online: true,
      },
    ];

    render(
      <RemoteTargetList
        accountMachines={machines}
        accountMachinesState="ok"
        accountSignedIn
      />,
    );

    await waitFor(() => expect(screen.getByText("Other Studio")).toBeTruthy());
    expect(accountMock.getLocalMachineIdentity).toHaveBeenCalled();
    expect(screen.queryByText("This Very Mac")).toBeNull();
    expect(screen.queryByText("This computer Before Reinstall")).toBeNull();
  });

  it("explains how to finish setup when an online account Mac has no ready route", () => {
    const machine: AdeAccountMachine = {
      machineKey: "studio",
      deviceId: "studio-device",
      name: "Studio",
      platform: "darwin",
      deviceType: "desktop",
      reachableEndpoints: [],
      lastSeenAt: Date.now(),
      online: true,
    };
    const onToggleDetail = vi.fn();
    const { rerender } = render(
      <AccountMachineRow
        row={{ kind: "account", id: "account:studio", machine, matchedTargetId: null }}
        section="available"
        busy={false}
        connecting={false}
        detailOpen={false}
        onToggleDetail={onToggleDetail}
        onConnect={vi.fn()}
        onCancelConnect={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    fireEvent.click(menuAction("How to connect"));
    expect(onToggleDetail).toHaveBeenCalledWith("account:studio");

    rerender(
      <AccountMachineRow
        row={{ kind: "account", id: "account:studio", machine, matchedTargetId: null }}
        section="available"
        busy={false}
        connecting={false}
        detailOpen
        onToggleDetail={onToggleDetail}
        onConnect={vi.fn()}
        onCancelConnect={vi.fn()}
      />,
    );
    expect(screen.getByText("Finish setup on the other computer")).toBeTruthy();
    expect(screen.getByText(/it appears here automatically/i)).toBeTruthy();
  });

  it("renames an account machine inline and refreshes the directory", async () => {
    installAdeMock();
    const machine = accountMachine({ machineKey: "studio", name: "Studio" });
    const onRenamed = vi.fn();
    render(
      <AccountMachineRow
        row={{ kind: "account", id: "account:studio", machine, matchedTargetId: null }}
        section="available"
        busy={false}
        connecting={false}
        detailOpen={false}
        onToggleDetail={vi.fn()}
        onConnect={vi.fn()}
        onCancelConnect={vi.fn()}
        onRenamed={onRenamed}
      />,
    );

    fireEvent.click(menuAction("Rename Studio"));
    fireEvent.change(screen.getByRole("textbox", { name: "Machine name" }), {
      target: { value: "Build Mac" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save machine name" }));

    await waitFor(() => expect(accountMock.renameMachine).toHaveBeenCalledWith("studio", "Build Mac"));
    expect(onRenamed).toHaveBeenCalledOnce();
  });
  // --- Update & restart on a connected machine ----------------------------

  // The update store outlives a page, and a test, by design, so each update
  // test uses its own machine id.
  function installConnectedMachine(remoteVersion: string, id = "target-c"): void {
    const connectedTarget = {
      id,
      name: "Studio Mac",
      hostname: "studio.local",
      transport: "paired" as const,
      pairedMachine: { hostIdentity: "studio" },
      sshUser: null,
      port: null,
      sshKeyPath: null,
      lastSeenArch: "darwin-arm64",
      runtimeBinaryVersion: remoteVersion,
      lastConnectedAt: 1,
    };
    Object.defineProperty(remoteRuntimeMock, "getConnectionSnapshot", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        connections: [
          {
            target: connectedTarget,
            state: "connected",
            arch: "darwin-arm64",
            version: remoteVersion,
            projects: [],
            lastError: null,
            lastAttemptedAt: 1,
            connectedAt: 1,
          },
        ],
        connectedCount: 1,
        updatedAt: 1,
      }),
    });
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({
      machines: [],
      diagnostics: [],
    });
  }

  it("does not offer an update to a machine already level with this computer", async () => {
    installConnectedMachine("1.2.0");
    installAdeMock();
    updateGetStateMock.mockResolvedValue(autoUpdateSnapshot("1.2.0"));

    render(<RemoteTargetList />);

    // A connected row reads "Online"; wait on that, then check its menu.
    await screen.findByText("Online");
    expect(rowOffers("Disconnect")).toBe(true);
    expect(
      screen.queryByRole("button", { name: "Update" }),
    ).toBeNull();
  });

  it("offers an update to a connected machine running an older ADE", async () => {
    installConnectedMachine("1.1.9");
    installAdeMock();
    updateGetStateMock.mockResolvedValue(autoUpdateSnapshot("1.2.0"));

    render(<RemoteTargetList />);

    expect(
      await screen.findByRole("button", { name: "Update" }),
    ).toBeTruthy();
  });

  it("names what is running there, then asks the machine to update to the newest version this computer knows", async () => {
    installConnectedMachine("1.1.9", "target-update-ok");
    remoteRuntimeMock.getUpdateImpact.mockResolvedValueOnce({
      checked: true,
      chats: [{ sessionId: "chat-1", title: "Nightly perf pass", projectName: "ADE" }],
      cliSessions: 0,
      terminals: 0,
    });
    installAdeMock();
    // This computer runs 1.2.0 but has already seen 1.3.0 published.
    updateGetStateMock.mockResolvedValue(autoUpdateSnapshot("1.2.0", "1.3.0"));
    remoteRuntimeMock.updateAndRestart.mockResolvedValue({
      ok: true,
      updateApplied: true,
      currentVersion: "1.1.9",
      targetVersion: "1.3.0",
      steps: [],
      message: "Studio Mac updated to 1.3.0 — restarting.",
    });

    render(<RemoteTargetList />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Update" }),
    );

    // Nothing restarts before the yes, and the question names the running chat.
    const question = await screen.findByRole("alertdialog");
    expect(question.textContent).toContain("Nightly perf pass");
    expect(remoteRuntimeMock.getUpdateImpact).toHaveBeenCalledWith("target-update-ok");
    expect(remoteRuntimeMock.updateAndRestart).not.toHaveBeenCalled();
    fireEvent.click(within(question).getByRole("button", { name: "Update & restart" }));

    await waitFor(() =>
      expect(remoteRuntimeMock.updateAndRestart).toHaveBeenCalledWith(
        "target-update-ok",
        "1.3.0",
      ),
    );
    // Still on 1.1.9: the update is in flight, so the row shows where the
    // update is and no longer offers a second Update over it.
    const progress = await screen.findByRole("progressbar", { name: "Update progress" });
    expect(progress.textContent).toContain("Back on 1.3.0");
    expect(screen.getByText("Updating to 1.3.0…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
  });

  it.each([
    // The machine finished an earlier update while the question was open: the
    // list said 1.1.9, the machine now says 1.3.0. Sending would restart it
    // for nothing.
    ["already on the target", "1.3.0", false],
    // A version the client cannot read is not proof the machine is current;
    // the host decides.
    ["reporting an unreadable version", "nightly", true],
  ])("re-reads a machine %s before sending the update (sent: %s)", async (label, liveVersion, sent) => {
    const id = `target-live-${label.replace(/\W+/g, "-")}`;
    installConnectedMachine("1.1.9", id);
    installAdeMock();
    updateGetStateMock.mockResolvedValue(autoUpdateSnapshot("1.2.0", "1.3.0"));
    remoteRuntimeMock.updateAndRestart.mockResolvedValue({
      ok: true,
      updateApplied: true,
      currentVersion: "1.1.9",
      targetVersion: "1.3.0",
      steps: [],
      message: "Studio Mac updated to 1.3.0 — restarting.",
    });

    render(<RemoteTargetList />);
    fireEvent.click(await screen.findByRole("button", { name: "Update" }));
    const question = await screen.findByRole("alertdialog");
    remoteRuntimeMock.updateAndRestart.mockClear();
    installConnectedMachine(liveVersion, id);
    fireEvent.click(within(question).getByRole("button", { name: "Update & restart" }));

    if (sent) {
      await waitFor(() =>
        expect(remoteRuntimeMock.updateAndRestart).toHaveBeenCalledWith(id, "1.3.0"),
      );
    } else {
      expect(await screen.findByText(/Already on 1\.3\.0/)).toBeTruthy();
      expect(remoteRuntimeMock.updateAndRestart).not.toHaveBeenCalled();
    }
  });

  it("shows the machine's own failure line when the update does not land", async () => {
    installConnectedMachine("1.1.9", "target-update-fails");
    installAdeMock();
    updateGetStateMock.mockResolvedValue(autoUpdateSnapshot("1.2.0"));
    remoteRuntimeMock.updateAndRestart.mockResolvedValue({
      ok: false,
      updateApplied: false,
      currentVersion: "1.1.9",
      targetVersion: "1.2.0",
      steps: [{ id: "apply", status: "failed", detail: "no disk space" }],
      message: "Could not install the update — the machine is out of disk space.",
    });

    render(<RemoteTargetList />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Update" }),
    );
    const question = await screen.findByRole("alertdialog");
    fireEvent.click(within(question).getByRole("button", { name: "Update & restart" }));

    expect(
      await screen.findByText(
        "Could not install the update — the machine is out of disk space.",
      ),
    ).toBeTruthy();
  });

  // A machine installing an update reads "Updating", never "Can't reach",
  // from any of the signals, and fails closed the moment any doubt shows.
  it.each([
    { name: "the machine's own announcement", hostAgoMs: 10_000, directoryAgoMs: null, failure: "unreachable", offline: false, asleep: false, shows: "Updating to 1.3.0…" },
    { name: "the account directory's announcement", hostAgoMs: null, directoryAgoMs: 10_000, failure: "unreachable", offline: false, asleep: false, shows: "Updating to 1.3.0…" },
    { name: "an install past the usual time", hostAgoMs: 60_000, directoryAgoMs: null, failure: "timeout", offline: false, asleep: false, shows: "Updating to 1.3.0 (taking longer than usual)…" },
    { name: "an install past its platform's limit", hostAgoMs: 100_000, directoryAgoMs: null, failure: "unreachable", offline: false, asleep: false, shows: null },
    { name: "a refused pairing", hostAgoMs: 10_000, directoryAgoMs: null, failure: "pairing", offline: false, asleep: false, shows: null },
    { name: "this computer offline", hostAgoMs: 10_000, directoryAgoMs: null, failure: "unreachable", offline: true, asleep: false, shows: null },
    { name: "sleep after the install", hostAgoMs: null, directoryAgoMs: 10_000, failure: "unreachable", offline: false, asleep: true, shows: null },
  ])("an unreachable machine with $name reads $shows", async ({ hostAgoMs, directoryAgoMs, failure, offline, asleep, shows }) => {
    const now = Date.now();
    const target = {
      id: "target-updating",
      name: "Studio Mac",
      hostname: "studio.local",
      sshUser: null,
      port: 22,
      sshKeyPath: null,
      lastSeenArch: "darwin-arm64",
      runtimeBinaryVersion: "1.2.0",
      lastConnectedAt: now - 60_000,
      transport: "paired" as const,
      pairedMachine: { machineKey: "mk-studio", hostIdentity: "mk-studio-device" },
    };
    Object.defineProperty(remoteRuntimeMock, "getConnectionSnapshot", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        connections: [{
          target,
          state: "error",
          arch: "darwin-arm64",
          version: "1.2.0",
          projects: [],
          lastError: "Could not reach the machine.",
          lastErrorInfo: { kind: "unreachable", failure, message: "Could not reach the machine." },
          lastAttemptedAt: now,
          connectedAt: null,
          hostUpdating: hostAgoMs == null ? null : { targetVersion: "1.3.0", startedAt: now - hostAgoMs, platform: "darwin" },
        }],
        connectedCount: 0,
        updatedAt: now,
      }),
    });
    remoteRuntimeMock.listDiscoveredMachines.mockResolvedValue({ machines: [], diagnostics: [] });
    installAdeMock();
    const directory = accountMachine({
      machineKey: "mk-studio",
      name: "Studio Mac",
      online: false,
      lastSeenAt: now - 30_000,
      ...(directoryAgoMs == null ? {} : { updateState: "installing" as const, updateTargetVersion: "1.3.0", updateStateAt: now - directoryAgoMs }),
      ...(asleep ? { sleepState: "asleep" as const, sleepStateAt: now - 1_000 } : {}),
    });

    render(<RemoteTargetList accountMachines={[directory]} accountMachinesState="ok" thisComputerOffline={offline} />);

    await screen.findByRole("button", { name: "Actions for Studio Mac" });
    if (shows) {
      expect(await screen.findByText(shows)).toBeTruthy();
      expect(screen.queryByText(/Can't reach/)).toBeNull();
      expect(screen.queryByText(/Offline/)).toBeNull();
    } else {
      await waitFor(() => expect(screen.queryByText(/Updating/)).toBeNull());
    }
  });
});
