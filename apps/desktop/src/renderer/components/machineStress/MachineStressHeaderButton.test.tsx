// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MACHINE_SCOPE_PROJECT_ID, MACHINE_SCOPE_ROOT_PATH, machineScopePin } from "../../../shared/machineScope";
import type { OpenProjectBinding } from "../../../shared/types";
import type { RemoteRuntimeConnectionStatus } from "../../../shared/types/remoteRuntime";
import type { MachineMemoryPressure, MemoryHogGroup } from "../../../shared/types/machineStats";
import { publishAccountStatus, SIGNED_OUT_ACCOUNT } from "../../lib/account";
import { getToasts } from "../app/toast/toastStore";
import { DialogHost } from "../ui/dialog";
import { __resetDialogRequestsForTests } from "../ui/dialog/confirm";
import { accountScope } from "../../state/accountScopedStorage";
import { noteCloudLaneMachines } from "../../state/adeCloudLaneIndex";
import { useAppStore } from "../../state/appStore";
import {
  MEMORY_STRESS_QUIET_MS,
  memoryPressureKeyForPin,
  noteMemoryPressure,
  showMemoryStressAgain,
  useMachineMemoryPressure,
} from "../../state/machineStats";
import { MemoryHogList } from "./MachineMemoryPanel";
import { MachineStressHeaderButton, type MachineStressHeaderButtonProps } from "./MachineStressHeaderButton";

const GB = 1024 * 1024 * 1024;
let targetSeq = 0;

/** A new remote connection per test: the pressure store is shared per machine across the module. */
function nextConnection(
  name = "Windows PC",
  overrides: Partial<RemoteRuntimeConnectionStatus> = {},
): RemoteRuntimeConnectionStatus {
  targetSeq += 1;
  const id = `pc-${targetSeq}`;
  return {
    target: {
      id,
      name,
      hostname: `${id}.local`,
      transport: "paired",
    },
    state: "connected",
    platform: "win32",
    arch: "x64",
    version: "1.2.138",
    capabilities: { machineScope: true, machineScopeDomains: ["machine_stats"] },
    projects: [],
    lastError: null,
    lastAttemptedAt: null,
    connectedAt: 1,
    ...overrides,
  } as RemoteRuntimeConnectionStatus;
}

function nextPin(name = "Windows PC"): OpenProjectBinding {
  targetSeq += 1;
  return {
    kind: "remote",
    key: `remote:pc-${targetSeq}:p`,
    targetId: `pc-${targetSeq}`,
    runtimeName: name,
    projectId: "p",
    rootPath: "C:\\p",
    displayName: "p",
  };
}

function pressure(level: MachineMemoryPressure["level"], availableGb = 4): MachineMemoryPressure {
  return {
    at: 1,
    platform: "win32",
    level,
    reasons: level === "ok" ? [] : ["commit"],
    totalBytes: 128 * GB,
    availableBytes: availableGb * GB,
    commitUsedBytes: level === "ok" ? 50 * GB : level === "critical" ? 124 * GB : 120 * GB,
    commitLimitBytes: 128 * GB,
    swapUsedBytes: null,
    swapTotalBytes: null,
    osPressure: null,
  };
}

const CHROME: MemoryHogGroup = {
  groupKey: "user_app:chrome",
  displayName: "Chrome",
  processCount: 42,
  memoryBytes: 20 * GB,
  commitBytes: 68 * GB,
  category: "user_app",
  canStop: true,
  cannotStopReason: null,
};
const DAEX: MemoryHogGroup = {
  groupKey: "daex",
  displayName: "DAEX",
  processCount: 9,
  memoryBytes: 3 * GB,
  commitBytes: 3 * GB,
  category: "daex",
  canStop: false,
  cannotStopReason: "DAEX itself.",
};

let api: {
  getMemoryPressure: ReturnType<typeof vi.fn>;
  listMemoryHogs: ReturnType<typeof vi.fn>;
  stopProcessGroup: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  api = {
    getMemoryPressure: vi.fn(async () => pressure("warn")),
    listMemoryHogs: vi.fn(async () => ({ at: 1, platform: "win32", groups: [CHROME, DAEX] })),
    stopProcessGroup: vi.fn(async () => ({
      groupKey: CHROME.groupKey,
      displayName: "Chrome",
      force: false,
      notFound: false,
      stoppedCount: 42,
      remainingCount: 0,
      stillRunning: false,
      freedBytesEstimate: 60 * GB,
      memoryBefore: pressure("warn"),
      memoryAfter: pressure("ok"),
    })),
  };
  (window as unknown as { ade: unknown }).ade = { machineStats: api };
  const localKey = memoryPressureKeyForPin(machineScopePin({ kind: "this", name: "This computer" }));
  noteMemoryPressure(localKey, pressure("ok"));
  showMemoryStressAgain(localKey);
});

afterEach(() => {
  cleanup();
  noteCloudLaneMachines([]);
  useAppStore.setState({ projectBinding: null });
  __resetDialogRequestsForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function renderIndicator(props: MachineStressHeaderButtonProps = {}) {
  return render(
    <MemoryRouter>
      <MachineStressHeaderButton webMode {...props} />
      <DialogHost />
    </MemoryRouter>,
  );
}

describe("MachineStressHeaderButton", () => {
  it("watches This computer on desktop plus eligible online remote machines only, and skips resting cloud and local on web", async () => {
    api.getMemoryPressure.mockResolvedValue(pressure("ok"));
    const online = nextConnection("Windows PC");
    const offline = nextConnection("Offline Mac", { state: "idle" });
    const reconnecting = nextConnection("Flaky Linux", { reconnectingSinceMs: 1234 });
    const legacy = nextConnection("Old Mac", {
      capabilities: { machineScope: false } as RemoteRuntimeConnectionStatus["capabilities"],
    });
    const restingCloud = nextConnection("cloud-resting", {
      target: { id: "cloud-rest-1", name: "cloud-resting", hostname: "inst-resting", transport: "paired" } as RemoteRuntimeConnectionStatus["target"],
    });
    const awakeCloud = nextConnection("cloud-awake", {
      target: { id: "cloud-live-1", name: "cloud-awake", hostname: "inst-awake", transport: "paired" } as RemoteRuntimeConnectionStatus["target"],
    });
    noteCloudLaneMachines([
      {
        instanceId: "inst-resting",
        machineKey: null,
        state: "stopped",
        lane: { laneId: "l-rest", laneName: "sleep-lane", projectOrigin: null },
      },
      {
        instanceId: "inst-awake",
        machineKey: null,
        state: "running",
        lane: { laneId: "l-live", laneName: "live-lane", projectOrigin: null },
      },
    ] as unknown as Parameters<typeof noteCloudLaneMachines>[0]);

    const desktopRender = render(
      <MemoryRouter>
        <MachineStressHeaderButton
          webMode={false}
          connections={[online, offline, reconnecting, legacy, restingCloud, awakeCloud]}
        />
      </MemoryRouter>,
    );
    await waitFor(() => expect(api.getMemoryPressure).toHaveBeenCalledTimes(3));
    expect(api.getMemoryPressure).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "local", rootPath: MACHINE_SCOPE_ROOT_PATH }),
    );
    expect(api.getMemoryPressure).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "remote", targetId: online.target.id, projectId: MACHINE_SCOPE_PROJECT_ID }),
    );
    expect(api.getMemoryPressure).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "remote", targetId: "cloud-live-1", projectId: MACHINE_SCOPE_PROJECT_ID }),
    );
    expect(api.getMemoryPressure).not.toHaveBeenCalledWith(
      expect.objectContaining({ targetId: "cloud-rest-1" }),
    );
    expect(screen.queryByRole("button", { name: /Memory pressure/i })).toBeNull();
    desktopRender.unmount();

    api.getMemoryPressure.mockClear();
    const webOnline = nextConnection("Linux Box");
    renderIndicator({ connections: [webOnline, offline, restingCloud] });
    await waitFor(() => expect(api.getMemoryPressure).toHaveBeenCalledTimes(1));
    expect(api.getMemoryPressure).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "remote", targetId: webOnline.target.id, projectId: MACHINE_SCOPE_PROJECT_ID }),
    );
  });

  it("stops polling an older remote brain once it refuses getMemoryPressure", async () => {
    vi.useFakeTimers();
    const older = nextConnection("Older Mac");
    api.getMemoryPressure.mockRejectedValue(new Error("Unknown action: machine_stats.getMemoryPressure"));
    renderIndicator({ connections: [older] });
    await act(async () => {
      await Promise.resolve();
    });
    expect(api.getMemoryPressure).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(5 * 60_000);
      await Promise.resolve();
    });
    expect(api.getMemoryPressure).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /Memory pressure/i })).toBeNull();
  });

  it("keeps the top bar on the machine-scope route even when Settings opens a project-copy subscriber", async () => {
    vi.useFakeTimers();
    const conn = nextConnection("Windows PC");
    const copyPin: OpenProjectBinding = {
      kind: "remote",
      key: `remote:${conn.target.id}:proj-1`,
      targetId: conn.target.id,
      runtimeName: "Windows PC",
      projectId: "proj-1",
      rootPath: "C:\\proj",
      displayName: "proj",
    };

    function SettingsCopyReader() {
      useMachineMemoryPressure(copyPin, true);
      return null;
    }

    const { rerender } = render(
      <MemoryRouter>
        <MachineStressHeaderButton webMode connections={[conn]} />
        <SettingsCopyReader />
      </MemoryRouter>,
    );
    await act(async () => {
      await Promise.resolve();
    });

    // Unmount Settings reader and advance one poll interval: the top bar must still use machine scope.
    rerender(
      <MemoryRouter>
        <MachineStressHeaderButton webMode connections={[conn]} />
      </MemoryRouter>,
    );
    api.getMemoryPressure.mockClear();
    await act(async () => {
      vi.advanceTimersByTime(60_000);
      await Promise.resolve();
    });
    expect(api.getMemoryPressure).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "remote", targetId: conn.target.id, projectId: MACHINE_SCOPE_PROJECT_ID }),
    );
  });

  it("closes an app only after the person confirms, and never offers Close on a protected row", async () => {
    const conn = nextConnection("Windows PC");
    renderIndicator({ connections: [conn] });
    fireEvent.click(await screen.findByRole("button", { name: "Memory pressure on Windows PC" }));
    const sheet = await screen.findByRole("dialog", { name: "Memory pressure on Windows PC" });
    await within(sheet).findByText("Chrome");
    expect(within(sheet).getAllByRole("button", { name: "Close" })).toHaveLength(1);
    expect(within(sheet).getByText("Protected")).toBeTruthy();

    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    const confirm = await screen.findByText("Close this app?");
    expect(api.stopProcessGroup).not.toHaveBeenCalled();
    const dialog = confirm.closest("[role='dialog'],[role='alertdialog']") as HTMLElement;
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(api.stopProcessGroup).toHaveBeenCalledWith(
        { groupKey: "user_app:chrome" },
        expect.objectContaining({ kind: "remote", targetId: conn.target.id, projectId: MACHINE_SCOPE_PROJECT_ID }),
      ),
    );
    await waitFor(() => expect(screen.queryByRole("button", { name: /Memory pressure/i })).toBeNull());
  });

  it("does nothing when the person cancels the confirm", async () => {
    const conn = nextConnection("Windows PC");
    renderIndicator({ connections: [conn] });
    fireEvent.click(await screen.findByRole("button", { name: "Memory pressure on Windows PC" }));
    const sheet = await screen.findByRole("dialog", { name: "Memory pressure on Windows PC" });
    fireEvent.click(await within(sheet).findByRole("button", { name: "Close" }));
    const dialog = (await screen.findByText("Close this app?")).closest("[role='dialog'],[role='alertdialog']") as HTMLElement;
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText("Close this app?")).toBeNull());
    expect(api.stopProcessGroup).not.toHaveBeenCalled();
  });

  it("lists stressed machines worst-first on hover, supports keyboard tab navigation, and hides per machine", async () => {
    const mac = nextConnection("Mac Studio");
    const win = nextConnection("Windows PC");
    api.getMemoryPressure.mockImplementation(async (pin: OpenProjectBinding | null) => {
      if (pin?.kind === "remote" && pin.targetId === win.target.id) return pressure("critical", 1);
      if (pin?.kind === "remote" && pin.targetId === mac.target.id) return pressure("warn", 4);
      return pressure("ok");
    });

    const fallbackRef = React.createRef<HTMLDivElement>();
    render(
      <MemoryRouter>
        <div ref={fallbackRef} tabIndex={-1} data-testid="top-bar-fallback">
          <MachineStressHeaderButton webMode connections={[mac, win]} focusFallback={fallbackRef} />
        </div>
        <DialogHost />
      </MemoryRouter>,
    );

    const trigger = await screen.findByRole("button", { name: "Memory pressure on 2 machines" });
    expect(trigger.getAttribute("data-memory-stress")).toBe("critical");
    expect(trigger.getAttribute("data-memory-stress-count")).toBe("2");

    // Hover lists both stressed machines with the critical machine before the warning machine.
    fireEvent.mouseEnter(trigger);
    const tooltip = await screen.findByRole("tooltip");
    const text = tooltip.textContent ?? "";
    expect(text).toContain("Windows PC");
    expect(text).toContain("Mac Studio");
    expect(text.indexOf("Windows PC")).toBeLessThan(text.indexOf("Mac Studio"));

    // Click opens the sheet on the worst-off machine with ARIA tabs + tabpanel.
    fireEvent.click(trigger);
    const sheet = await screen.findByRole("dialog", { name: "Memory pressure" });
    const tabs = within(sheet).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Windows PC", "Mac Studio"]);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(within(sheet).getByRole("tabpanel")).toBeTruthy();
    await waitFor(() =>
      expect(api.listMemoryHogs).toHaveBeenCalledWith({ limit: 6 }, expect.objectContaining({ targetId: win.target.id })),
    );

    // ArrowRight moves both selection and focus to Mac Studio, loading its hogs through its pin.
    tabs[0]!.focus();
    fireEvent.keyDown(tabs[0]!, { key: "ArrowRight" });
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[1]);
    await waitFor(() =>
      expect(api.listMemoryHogs).toHaveBeenCalledWith({ limit: 6 }, expect.objectContaining({ targetId: mac.target.id })),
    );

    // Hide removes only Mac Studio and keeps the sheet open on Windows PC (count drops 2 → 1).
    fireEvent.click(within(sheet).getByRole("button", { name: "Hide" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Memory pressure on Windows PC" })).toBeTruthy());
    expect(screen.getByRole("dialog", { name: "Memory pressure on Windows PC" })).toBeTruthy();

    // Hiding the last machine removes the badge and returns focus to the top-bar fallback.
    const lastHide = within(screen.getByRole("dialog", { name: "Memory pressure on Windows PC" })).getByRole("button", { name: "Hide" });
    lastHide.focus();
    fireEvent.click(lastHide);
    await waitFor(() => expect(screen.queryByRole("button", { name: /Memory pressure/i })).toBeNull());
    expect(document.activeElement).toBe(fallbackRef.current);
  });

  it("drops remote machine pressure on account sign-out while keeping This computer", async () => {
    accountScope();
    publishAccountStatus({
      ...SIGNED_OUT_ACCOUNT,
      signedIn: true,
      userId: "user_alpha",
    });

    const remote = nextConnection("Remote Box");
    const localKey = memoryPressureKeyForPin(machineScopePin({ kind: "this", name: "This computer" }));
    const remotePending = new Promise<MachineMemoryPressure | null>(() => undefined);
    let signedOut = false;
    api.getMemoryPressure.mockImplementation(async (pin: OpenProjectBinding | null) => {
      if (pin?.kind === "remote") return signedOut ? remotePending : pressure("critical", 1);
      return pressure("warn", 4);
    });
    // Ensure This computer starts stressed regardless of earlier tests' fresh cache entry.
    noteMemoryPressure(localKey, pressure("warn", 4));

    render(
      <MemoryRouter>
        <MachineStressHeaderButton webMode={false} connections={[remote]} />
      </MemoryRouter>,
    );
    await screen.findByRole("button", { name: "Memory pressure on 2 machines" });

    signedOut = true;
    act(() => {
      publishAccountStatus(SIGNED_OUT_ACCOUNT);
    });
    // Remote Box's cached reading was dropped; only This computer remains stressed.
    await screen.findByRole("button", { name: "Memory pressure on This computer" });
  });

  // A null pin (Settings › Service status on this computer) freezes its target when the list reads,
  // so rebinding the tab while a confirm is open never closes an app on the other computer.
  it.each([
    ["a tab bound to one machine, rebound to another", true],
    ["a tab bound to no machine, then bound to one", false],
  ] as const)("MemoryHogList closes only on the machine the list was read from: %s", async (_name, boundFirst) => {
    const first = nextPin();
    const second = nextPin();
    if (boundFirst) useAppStore.setState({ projectBinding: first });
    render(
      <MemoryRouter>
        <MemoryHogList pin={null} pressureKey={memoryPressureKeyForPin(null, boundFirst ? first : null)} machineLabel="Windows PC" />
        <DialogHost />
      </MemoryRouter>,
    );
    await waitFor(() => expect(api.listMemoryHogs).toHaveBeenCalledWith({ limit: 6 }, boundFirst ? first : null));
    fireEvent.click(await screen.findByRole("button", { name: "Close" }));
    const dialog = (await screen.findByText("Close this app?")).closest("[role='dialog'],[role='alertdialog']") as HTMLElement;

    act(() => useAppStore.setState({ projectBinding: second }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    if (boundFirst) {
      await waitFor(() => expect(api.stopProcessGroup).toHaveBeenCalledTimes(1));
      expect(api.stopProcessGroup).toHaveBeenCalledWith({ groupKey: "user_app:chrome" }, first);
    } else {
      await waitFor(() => expect(getToasts().some((toast) => toast.title === "Nothing was closed")).toBe(true));
      expect(api.stopProcessGroup).not.toHaveBeenCalled();
    }
    expect(api.stopProcessGroup).not.toHaveBeenCalledWith(expect.anything(), second);
  });

  it("says it couldn't load the list, never an empty one, and Retry reads again", async () => {
    api.listMemoryHogs.mockRejectedValueOnce(new Error("offline"));
    const conn = nextConnection("Windows PC");
    renderIndicator({ connections: [conn] });
    fireEvent.click(await screen.findByRole("button", { name: "Memory pressure on Windows PC" }));
    const sheet = await screen.findByRole("dialog", { name: "Memory pressure on Windows PC" });
    expect(await within(sheet).findByText("Couldn't load process details")).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Retry" }));
    expect(await within(sheet).findByText("Chrome")).toBeTruthy();
    expect(api.listMemoryHogs).toHaveBeenCalledTimes(2);
  });

  it("Hide keeps it away for this incident, and it returns after memory has been healthy for a while", async () => {
    const conn = nextConnection("Windows PC");
    const pin = machineScopePin({ kind: "remote", targetId: conn.target.id, name: "Windows PC" });
    const pressureKey = memoryPressureKeyForPin(pin);
    renderIndicator({ connections: [conn] });
    fireEvent.click(await screen.findByRole("button", { name: "Memory pressure on Windows PC" }));
    fireEvent.click(await screen.findByRole("button", { name: "Hide" }));
    expect(screen.queryByRole("button", { name: "Memory pressure on Windows PC" })).toBeNull();

    const now = vi.spyOn(Date, "now");
    const t0 = 1_000_000_000_000;
    now.mockReturnValue(t0);
    // Still the same incident: a short recovery is not enough.
    act(() => noteMemoryPressure(pressureKey, pressure("ok")));
    now.mockReturnValue(t0 + 60_000);
    act(() => noteMemoryPressure(pressureKey, pressure("warn")));
    expect(screen.queryByRole("button", { name: "Memory pressure on Windows PC" })).toBeNull();

    now.mockReturnValue(t0 + 120_000);
    act(() => noteMemoryPressure(pressureKey, pressure("ok")));
    now.mockReturnValue(t0 + 180_000);
    act(() => noteMemoryPressure(pressureKey, pressure("ok")));
    act(() => noteMemoryPressure(pressureKey, pressure("critical")));
    expect(screen.queryByRole("button", { name: "Memory pressure on Windows PC" })).toBeNull();

    now.mockReturnValue(t0 + 200_000);
    act(() => noteMemoryPressure(pressureKey, pressure("ok")));
    now.mockReturnValue(t0 + 200_000 + MEMORY_STRESS_QUIET_MS);
    act(() => noteMemoryPressure(pressureKey, pressure("ok")));
    act(() => noteMemoryPressure(pressureKey, pressure("critical")));
    expect(screen.queryByRole("button", { name: "Memory pressure on Windows PC" })).not.toBeNull();
  });
});
