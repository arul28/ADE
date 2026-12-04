/* @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenProjectBinding } from "../../../../shared/types";
import type { BuiltInBrowserRemoteTabFrame } from "../../../../shared/types/builtInBrowser";
import { RemoteBrowserTabViewer, useRemoteBrowserTabs } from "./RemoteBrowserTabs";

type RemotePin = Extract<OpenProjectBinding, { kind: "remote" }>;
const PIN = { kind: "remote", key: "studio" } as unknown as RemotePin;

const CHALLENGE = {
  id: "challenge-1",
  url: "https://intranet.test/",
  origin: "https://intranet.test",
  host: "intranet.test",
  port: 443,
  realm: "Staff only",
  scheme: "basic",
  isProxy: false,
  requestedAt: "2026-12-02T00:00:00.000Z",
};

function frameWith(
  pendingHttpAuth: BuiltInBrowserRemoteTabFrame["pendingHttpAuth"],
  host: { supportsDesktopViewport?: boolean } = { supportsDesktopViewport: true },
): BuiltInBrowserRemoteTabFrame {
  return {
    tabId: "tab-1",
    url: "https://intranet.test/",
    title: "Intranet",
    isLoading: true,
    frame: { dataUrl: "data:image/jpeg;base64,AA==", width: 1200, height: 760, capturedAt: "t1" },
    pendingHttpAuth,
    ...host,
  };
}

/** A ResizeObserver the test resizes by hand. */
const resizeObservers: Array<() => void> = [];
class MockResizeObserver {
  constructor(private readonly callback: () => void) {}
  observe() {
    resizeObservers.push(this.callback);
  }
  disconnect() {}
  unobserve() {}
}

let readBrowserTabFrame: ReturnType<typeof vi.fn>;
let sendBrowserTabInput: ReturnType<typeof vi.fn>;

beforeEach(() => {
  readBrowserTabFrame = vi.fn(async () => frameWith(CHALLENGE));
  sendBrowserTabInput = vi.fn(async () => ({ ok: true }));
  (window as unknown as { ade: unknown }).ade = { workTools: { readBrowserTabFrame, sendBrowserTabInput } };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resizeObservers.length = 0;
  delete (window as unknown as { ade?: unknown }).ade;
});

function renderViewer() {
  return render(
    <RemoteBrowserTabViewer pin={PIN} machineName="Studio" tabId="tab-1" onClose={() => {}} onOpenHere={() => {}} />,
  );
}

describe("RemoteBrowserTabViewer — HTTP sign-in", () => {
  it("signs in with what the person typed, for the pending challenge's id", async () => {
    renderViewer();
    const username = await screen.findByLabelText("Username");
    await waitFor(() => expect(document.activeElement).toBe(username));
    // The dialog's title stays static (it shows in session replay); the host,
    // realm and machine are in its masked body.
    expect(screen.getByRole("dialog", { name: "Sign in" })).toBeTruthy();
    expect(screen.getByText(/https:\/\/intranet\.test asks you to sign in\. The site says: Staff only\..*open on Studio/)).toBeTruthy();

    fireEvent.change(username, { target: { value: "alice" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "pw" } });
    fireEvent.keyDown(screen.getByLabelText("Password"), { key: "Enter" });

    await waitFor(() => expect(sendBrowserTabInput).toHaveBeenCalledWith(
      { tabId: "tab-1", event: { type: "httpAuth", challengeId: "challenge-1", username: "alice", password: "pw" } },
      PIN,
    ));
    // Answered: the form closes before the next frame says the sign-in ended.
    await waitFor(() => expect(screen.queryByLabelText("Username")).toBeNull());
  });

  it("Cancel cancels the sign-in on that machine", async () => {
    renderViewer();
    await screen.findByLabelText("Username");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(sendBrowserTabInput).toHaveBeenCalledWith(
      { tabId: "tab-1", event: { type: "httpAuth", challengeId: "challenge-1", cancel: true } },
      PIN,
    ));
    await waitFor(() => expect(screen.queryByLabelText("Username")).toBeNull());
  });

  it("keeps the form and says so when that machine refuses the answer", async () => {
    sendBrowserTabInput.mockResolvedValue({ ok: false });
    renderViewer();
    await screen.findByLabelText("Username");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByLabelText("Username")).toBeTruthy();
  });

  it("closes the form when the link to that machine is lost", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      renderViewer();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByLabelText("Username")).toBeTruthy();

      readBrowserTabFrame.mockRejectedValue(new Error("link dropped"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4_000);
      });

      expect(screen.getByText(/Lost the link to Studio/)).toBeTruthy();
      expect(screen.queryByLabelText("Username")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("RemoteBrowserTabViewer — page size", () => {
  it("asks that machine to lay the page out at the stage's size, as a desktop page", async () => {
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
    readBrowserTabFrame.mockResolvedValue(frameWith(null));
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 1_210, height: 765, top: 0, left: 0, right: 1_210, bottom: 765, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);
    try {
      renderViewer();
      // The first read cannot know whether that machine lays out desktop pages yet.
      await waitFor(() => expect(readBrowserTabFrame).toHaveBeenCalled());
      expect(readBrowserTabFrame.mock.calls[0]![0]).toEqual({ tabId: "tab-1", maxWidth: 1_440 });
      // Quantized to 16 px steps, the device scale as the screen reports it.
      await waitFor(() => expect(readBrowserTabFrame).toHaveBeenCalledWith(
        { tabId: "tab-1", maxWidth: 1_440, viewport: { width: 1_200, height: 752, deviceScaleFactor: window.devicePixelRatio || 1, mobile: false } },
        PIN,
      ));
      rect.mockReturnValue({
        width: 640, height: 480, top: 0, left: 0, right: 640, bottom: 480, x: 0, y: 0, toJSON: () => ({}),
      } as DOMRect);
      act(() => {
        for (const resized of resizeObservers) resized();
      });
      await waitFor(() => expect(readBrowserTabFrame).toHaveBeenLastCalledWith(
        expect.objectContaining({ viewport: expect.objectContaining({ width: 640, height: 480, mobile: false }) }),
        PIN,
      ), { timeout: 2_000 });
    } finally {
      rect.mockRestore();
    }
  });

  it("never sends a viewport to an older machine, which would lay the page out as a phone's", async () => {
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
    readBrowserTabFrame.mockResolvedValue(frameWith(null, {}));
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 1_210, height: 765, top: 0, left: 0, right: 1_210, bottom: 765, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);
    try {
      renderViewer();
      await waitFor(() => expect(readBrowserTabFrame.mock.calls.length).toBeGreaterThanOrEqual(3), { timeout: 2_000 });
      for (const [args] of readBrowserTabFrame.mock.calls) expect(args).not.toHaveProperty("viewport");
    } finally {
      rect.mockRestore();
    }
  });
});

describe("useRemoteBrowserTabs — the watched tab", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps a watch through a missed read, drops it when the tab is gone, and when the machine stops answering", async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    const tab = { id: "tab-1", title: "Dev", url: "http://localhost:5173/" };
    const lane = (tabs: unknown[]) => ({ browser: { tabs }, agentBrowserPresence: [] });
    // Each poll takes the next answer: an Error is thrown, anything else returned.
    const answers: unknown[] = [
      lane([tab]),
      { browser: null, agentBrowserPresence: [] }, // its desktop did not answer
      lane([tab]),
      lane([]), // the tab closed over there
      lane([tab]),
      new Error("offline"),
      new Error("offline"),
      new Error("offline"),
    ];
    const getLaneState = vi.fn(async () => {
      const next = answers.shift();
      if (next instanceof Error) throw next;
      return next;
    });
    (window as unknown as { ade: { workTools: Record<string, unknown> } }).ade.workTools.getLaneState = getLaneState;
    const poll = () => act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    const { result } = renderHook(() => useRemoteBrowserTabs(PIN, "lane-1", null));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.tabs.map((entry) => entry.id)).toEqual(["tab-1"]);
    act(() => result.current.watch("tab-1"));

    await poll(); // the missed read
    expect(result.current.watchedTabId).toBe("tab-1");
    await poll();
    expect(result.current.watchedTabId).toBe("tab-1");
    await poll(); // a real, empty list
    expect(result.current.watchedTabId).toBeNull();

    await poll();
    act(() => result.current.watch("tab-1"));
    await poll();
    await poll();
    expect(result.current.watchedTabId).toBe("tab-1");
    await poll(); // the third failure in a row
    expect(result.current.watchedTabId).toBeNull();
    expect(result.current.tabs).toEqual([]);
  });
});
