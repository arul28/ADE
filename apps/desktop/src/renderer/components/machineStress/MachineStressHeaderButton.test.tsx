// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenProjectBinding } from "../../../shared/types";
import type { MachineMemoryPressure, MemoryHogGroup } from "../../../shared/types/machineStats";
import { getToasts } from "../app/toast/toastStore";
import { DialogHost } from "../ui/dialog";
import { __resetDialogRequestsForTests } from "../ui/dialog/confirm";
import { useAppStore } from "../../state/appStore";
import { MEMORY_STRESS_QUIET_MS, noteMemoryPressure } from "../../state/machineStats";
import { MachineStressHeaderButton } from "./MachineStressHeaderButton";

const GB = 1024 * 1024 * 1024;
let pinSeq = 0;

/** A new machine per test: the store is shared per pin key across the module. */
function nextPin(): OpenProjectBinding {
  pinSeq += 1;
  return { kind: "remote", key: `remote:pc-${pinSeq}:p`, targetId: `pc-${pinSeq}`, runtimeName: "Windows PC", projectId: "p", rootPath: "C:\\p", displayName: "p" };
}

function pressure(level: MachineMemoryPressure["level"]): MachineMemoryPressure {
  return {
    at: 1, platform: "win32", level, reasons: level === "ok" ? [] : ["commit"], totalBytes: 128 * GB,
    availableBytes: 4 * GB, commitUsedBytes: level === "ok" ? 50 * GB : 120 * GB, commitLimitBytes: 128 * GB,
    swapUsedBytes: null, swapTotalBytes: null, osPressure: null,
  };
}

const CHROME: MemoryHogGroup = {
  groupKey: "user_app:chrome", displayName: "Chrome", processCount: 42, memoryBytes: 20 * GB, commitBytes: 68 * GB,
  category: "user_app", canStop: true, cannotStopReason: null,
};
const DAEX: MemoryHogGroup = {
  groupKey: "daex", displayName: "DAEX", processCount: 9, memoryBytes: 3 * GB, commitBytes: 3 * GB,
  category: "daex", canStop: false, cannotStopReason: "DAEX itself.",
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
      groupKey: CHROME.groupKey, displayName: "Chrome", force: false, notFound: false, stoppedCount: 42, remainingCount: 0,
      stillRunning: false, freedBytesEstimate: 60 * GB, memoryBefore: pressure("warn"), memoryAfter: pressure("ok"),
    })),
  };
  (window as unknown as { ade: unknown }).ade = { machineStats: api };
});

afterEach(() => {
  cleanup();
  useAppStore.setState({ projectBinding: null });
  __resetDialogRequestsForTests();
  vi.restoreAllMocks();
});

function renderButton(pin: OpenProjectBinding | null) {
  return render(
    <MemoryRouter>
      <MachineStressHeaderButton pin={pin} machineName="Windows PC" />
      <DialogHost />
    </MemoryRouter>,
  );
}

const badge = () => screen.queryByRole("button", { name: "Memory pressure on Windows PC" });

describe("MachineStressHeaderButton", () => {
  it("draws nothing while the machine is healthy, and reads through the machine's pin", async () => {
    api.getMemoryPressure.mockResolvedValue(pressure("ok"));
    const pin = nextPin();
    renderButton(pin);
    await waitFor(() => expect(api.getMemoryPressure).toHaveBeenCalledWith(pin));
    expect(badge()).toBeNull();
  });

  it("closes an app only after the person confirms, and never offers Close on a protected row", async () => {
    renderButton(nextPin());
    fireEvent.click(await screen.findByRole("button", { name: "Memory pressure on Windows PC" }));
    const sheet = await screen.findByRole("dialog", { name: "Memory pressure on Windows PC" });
    expect(within(sheet).getByText(/94% of commit used/)).toBeTruthy();
    await within(sheet).findByText("Chrome");
    // One Close: Chrome's. DAEX's row says it is protected.
    expect(within(sheet).getAllByRole("button", { name: "Close" })).toHaveLength(1);
    expect(within(sheet).getByText("Protected")).toBeTruthy();

    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    const confirm = await screen.findByText("Close this app?");
    expect(api.stopProcessGroup).not.toHaveBeenCalled();
    const dialog = confirm.closest("[role='dialog'],[role='alertdialog']") as HTMLElement;
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(api.stopProcessGroup).toHaveBeenCalledWith({ groupKey: "user_app:chrome" }, expect.objectContaining({ key: expect.any(String) })));
    // Memory recovered: the badge goes.
    await waitFor(() => expect(badge()).toBeNull());
  });

  it("does nothing when the person cancels the confirm", async () => {
    renderButton(nextPin());
    fireEvent.click(await screen.findByRole("button", { name: "Memory pressure on Windows PC" }));
    const sheet = await screen.findByRole("dialog", { name: "Memory pressure on Windows PC" });
    fireEvent.click(await within(sheet).findByRole("button", { name: "Close" }));
    const dialog = (await screen.findByText("Close this app?")).closest("[role='dialog'],[role='alertdialog']") as HTMLElement;
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText("Close this app?")).toBeNull());
    expect(api.stopProcessGroup).not.toHaveBeenCalled();
  });

  // A null pin means the tab's machine. The Close goes where the list was read,
  // never to a machine the tab was bound to while the confirm was open.
  it.each([
    ["a tab bound to one machine, rebound to another", true],
    ["a tab bound to no machine, then bound to one", false],
  ] as const)("closes only on the machine the list was read from: %s", async (_name, boundFirst) => {
    const first = nextPin();
    const second = nextPin();
    if (boundFirst) useAppStore.setState({ projectBinding: first });
    renderButton(null);
    fireEvent.click(await screen.findByRole("button", { name: "Memory pressure on Windows PC" }));
    const sheet = await screen.findByRole("dialog", { name: "Memory pressure on Windows PC" });
    await waitFor(() => expect(api.listMemoryHogs).toHaveBeenCalledWith({ limit: 6 }, boundFirst ? first : null));
    fireEvent.click(await within(sheet).findByRole("button", { name: "Close" }));
    const dialog = (await screen.findByText("Close this app?")).closest("[role='dialog'],[role='alertdialog']") as HTMLElement;

    act(() => useAppStore.setState({ projectBinding: second }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    if (boundFirst) {
      await waitFor(() => expect(api.stopProcessGroup).toHaveBeenCalledTimes(1));
      expect(api.stopProcessGroup).toHaveBeenCalledWith({ groupKey: "user_app:chrome" }, first);
    } else {
      // The null call would now reach the newly bound machine: refused, nothing sent.
      await waitFor(() => expect(getToasts().some((toast) => toast.title === "Nothing was closed")).toBe(true));
      expect(api.stopProcessGroup).not.toHaveBeenCalled();
    }
    expect(api.stopProcessGroup).not.toHaveBeenCalledWith(expect.anything(), second);
  });

  it("says it couldn't load the list, never an empty one, and Retry reads again", async () => {
    api.listMemoryHogs.mockRejectedValueOnce(new Error("offline"));
    renderButton(nextPin());
    fireEvent.click(await screen.findByRole("button", { name: "Memory pressure on Windows PC" }));
    const sheet = await screen.findByRole("dialog", { name: "Memory pressure on Windows PC" });
    expect(await within(sheet).findByText("Couldn't load process details")).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Retry" }));
    expect(await within(sheet).findByText("Chrome")).toBeTruthy();
    expect(api.listMemoryHogs).toHaveBeenCalledTimes(2);
  });

  it("Hide keeps it away for this incident, and it returns after memory has been healthy for a while", async () => {
    const pin = nextPin();
    renderButton(pin);
    fireEvent.click(await screen.findByRole("button", { name: "Memory pressure on Windows PC" }));
    fireEvent.click(await screen.findByRole("button", { name: "Hide" }));
    expect(badge()).toBeNull();

    const now = vi.spyOn(Date, "now");
    const t0 = 1_000_000_000_000;
    now.mockReturnValue(t0);
    // Still the same incident: a short recovery is not enough.
    act(() => noteMemoryPressure(pin.key, pressure("ok")));
    now.mockReturnValue(t0 + 60_000);
    act(() => noteMemoryPressure(pin.key, pressure("warn")));
    expect(badge()).toBeNull();

    now.mockReturnValue(t0 + 120_000);
    act(() => noteMemoryPressure(pin.key, pressure("ok")));
    now.mockReturnValue(t0 + 180_000);
    act(() => noteMemoryPressure(pin.key, pressure("ok")));
    act(() => noteMemoryPressure(pin.key, pressure("critical")));
    expect(badge()).toBeNull();

    now.mockReturnValue(t0 + 200_000);
    act(() => noteMemoryPressure(pin.key, pressure("ok")));
    now.mockReturnValue(t0 + 200_000 + MEMORY_STRESS_QUIET_MS);
    act(() => noteMemoryPressure(pin.key, pressure("ok")));
    act(() => noteMemoryPressure(pin.key, pressure("critical")));
    expect(badge()).not.toBeNull();
  });
});
