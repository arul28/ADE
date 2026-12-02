// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { THIS_MACHINE_ID, THIS_MACHINE_NAME } from "../../../shared/machineIdentity";
import type { OpenProjectBinding } from "../../../shared/types";
import type { RemoteRuntimeConnectionStatus } from "../../../shared/types/remoteRuntime";
import type { MachineMemoryPressure, MemoryHogGroup } from "../../../shared/types/machineStats";
import { getToasts } from "../app/toast/toastStore";
import { DialogHost } from "../ui/dialog";
import { __resetDialogRequestsForTests } from "../ui/dialog/confirm";
import { useAppStore } from "../../state/appStore";
import {
  MEMORY_STRESS_QUIET_MS,
  memoryPressureKeyForPin,
  noteMemoryPressure,
  showMemoryStressAgain,
} from "../../state/machineStats";
import { MemoryHogList } from "./MachineMemoryPanel";
import {
  buildMemoryPressureWatchTargets,
  MachineStressHeaderButton,
  type MachineStressHeaderButtonProps,
} from "./MachineStressHeaderButton";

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
  noteMemoryPressure("local:this-machine", pressure("ok"));
  showMemoryStressAgain("local:this-machine");
});

afterEach(() => {
  cleanup();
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

describe("buildMemoryPressureWatchTargets", () => {
  it("includes This computer on desktop and excludes offline, reconnecting, resting cloud, and legacy machines", () => {
    const online = nextConnection("Windows PC");
    const offline = nextConnection("Offline Mac", { state: "idle" });
    const reconnecting = nextConnection("Flaky Linux", { reconnectingSinceMs: 1234 });
    const legacy = nextConnection("Old Mac", { capabilities: { machineScope: false } as RemoteRuntimeConnectionStatus["capabilities"] });
    const restingCloud = nextConnection("cloud-box", {
      target: { id: "cloud-1", name: "cloud-box", hostname: "inst-resting", transport: "paired" } as RemoteRuntimeConnectionStatus["target"],
    });
    const awakeCloud = nextConnection("cloud-box-2", {
      target: { id: "cloud-2", name: "cloud-box-2", hostname: "inst-awake", transport: "paired" } as RemoteRuntimeConnectionStatus["target"],
    });

    const cloudIndex = {
      computers: [
        { instanceId: "inst-resting", machineKey: null, state: "sleeping", laneId: "l1", laneName: "l1", branch: "feat-sleep" },
        { instanceId: "inst-awake", machineKey: null, state: "running", laneId: "l2", laneName: "l2", branch: "feat-live" },
      ] as unknown as Parameters<typeof buildMemoryPressureWatchTargets>[0]["cloudIndex"]["computers"],
      cloudComputers: [],
    };

    const desktopTargets = buildMemoryPressureWatchTargets({
      webMode: false,
      connections: [online, offline, reconnecting, legacy, restingCloud, awakeCloud],
      cloudIndex,
    });
    expect(desktopTargets.map((t) => [t.id, t.label, t.pin.kind])).toEqual([
      [THIS_MACHINE_ID, THIS_MACHINE_NAME, "local"],
      [online.target.id, "Windows PC", "remote"],
      ["cloud-2", "DAEX Cloud", "remote"],
    ]);

    const webTargets = buildMemoryPressureWatchTargets({
      webMode: true,
      connections: [online, offline],
      cloudIndex,
    });
    expect(webTargets.map((t) => [t.id, t.pin.kind])).toEqual([[online.target.id, "remote"]]);
  });
});

describe("MachineStressHeaderButton", () => {
  it("draws nothing while the machine is healthy, and reads through the machine-scope pin", async () => {
    api.getMemoryPressure.mockResolvedValue(pressure("ok"));
    const conn = nextConnection("Windows PC");
    renderIndicator({ connections: [conn] });
    await waitFor(() =>
      expect(api.getMemoryPressure).toHaveBeenCalledWith(expect.objectContaining({ kind: "remote", targetId: conn.target.id })),
    );
    expect(screen.queryByRole("button", { name: /Memory pressure/i })).toBeNull();
  });

  it("closes an app only after the person confirms, and never offers Close on a protected row", async () => {
    const conn = nextConnection("Windows PC");
    renderIndicator({ connections: [conn] });
    fireEvent.click(await screen.findByRole("button", { name: "Memory pressure on Windows PC" }));
    const sheet = await screen.findByRole("dialog", { name: "Memory pressure on Windows PC" });
    expect(within(sheet).getByText(/94% of commit used/)).toBeTruthy();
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
        expect.objectContaining({ kind: "remote", targetId: conn.target.id }),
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

  it("shows one line per stressed machine on hover, switches machines in the sheet, and hides per machine", async () => {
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
    expect(trigger.textContent).toContain("2");

    // Hover lists every stressed machine, worst-first (critical Windows PC before warn Mac Studio).
    fireEvent.mouseEnter(trigger);
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toContain("Memory pressure (2 machines)");
    const text = tooltip.textContent ?? "";
    expect(text).toContain("Windows PC · Almost full");
    expect(text).toContain("Mac Studio · Running low");
    expect(text.indexOf("Windows PC")).toBeLessThan(text.indexOf("Mac Studio"));

    // Click opens the sheet on the worst-off machine with tabs for both machines.
    fireEvent.click(trigger);
    const sheet = await screen.findByRole("dialog", { name: "Memory pressure" });
    const tabs = within(sheet).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Windows PC", "Mac Studio"]);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    await waitFor(() =>
      expect(api.listMemoryHogs).toHaveBeenCalledWith({ limit: 6 }, expect.objectContaining({ targetId: win.target.id })),
    );

    // Switching tabs loads Mac Studio's list through Mac Studio's pin.
    fireEvent.click(tabs[1]!);
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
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
    const pressureKey = `remote:${conn.target.id}`;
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
