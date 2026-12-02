/* @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { WorkToolPanelProps } from "./workToolPanels";

/**
 * Round 4 §B4, from the panel's side: the pane's unmount has to photograph the
 * last frame, take a lease and open the floating player in ONE synchronous
 * pass, before anything it owns is released.
 *
 * The pane itself is stubbed with a canvas — this is a test about the handover,
 * not about the device.
 */
/** 300×150 is the HTML default: a decoder canvas that has never drawn a frame. */
const decoder = { width: 320, height: 640 };

vi.mock("../apple/AppleDevicePane", () => ({
  AppleDevicePane: () => <canvas data-testid="fake-decoder" width={decoder.width} height={decoder.height} />,
}));

vi.mock("./WorkToolReadOnlyView", () => ({
  WorkToolReadOnlyView: ({ tool }: { tool: string }) => <div data-testid={`read-only-${tool}`} />,
}));

const { WORK_TOOL_COMPONENTS } = await import("./workToolPanels");
// The Mac Desktop panel's code loads on first use. Loaded here, before any
// timed wait, so a cold import on a busy runner is not counted against one.
await import("../chat/ChatMacDesktopPanel");
const {
  appleStreamLeaseKey,
  acquireAppleStreamLease,
  appleStreamLeaseCount,
  resetAppleStreamLeases,
} = await import("../apple/appleStreamLease");
const {
  getAppleMiniPlayerLaneDevice,
  getAppleMiniPlayerTarget,
  openAppleMiniPlayer,
  resetAppleMiniPlayerForTests,
  takeAppleMiniPlayerPoster,
} = await import("../apple/appleMiniPlayerStore");
const { isWorkSurfaceElementMounted, resetWorkToolOnScreenForTests, workSurfaceKey } = await import("../../lib/workToolOnScreen");
const { useAppStore } = await import("../../state/appStore");

const LANE = "lane-1";
const UDID = "UDID-1";
/** The tab's copy: the lane's device runs on its machine. */
const TAB = { kind: "local", key: "local:/repo", rootPath: "/repo", displayName: "repo" } as const;
const KEY = appleStreamLeaseKey({ pin: null, bound: TAB, laneId: LANE, deviceUdid: UDID });

const LANE_DEVICE = {
  laneId: LANE,
  udid: UDID,
  name: "ADE Repro",
  origin: "attached",
  family: "iphone",
  runtime: "iOS 26.2",
  createdAt: new Date(0).toISOString(),
  templateUdid: null,
};

function props(): WorkToolPanelProps {
  return {
    laneId: LANE,
    laneRoot: "/repo/.ade/worktrees/lane-1",
    activeLane: null,
    activeSession: null,
    runtimePin: null,
    panelSessionId: "chat-1",
    terminalOwnerSessionId: null,
    // A Mac host: on any other the tool asks for a Mac before it opens a device.
    toolContext: { supportsIosSimulator: true, isWebClient: false },
    deviceMachines: {},
    pinnedMachineOffline: false,
    pinnedMachineName: null,
    canInsertContext: false,
    shouldPersistPanelAttachment: false,
    resumingSession: false,
    selectedPath: null,
    selectedMode: null,
    selectedCommit: null,
    onSelectFile: vi.fn(),
    onSelectCommit: vi.fn(),
    onClearDiffSelection: vi.fn(),
    onAddAttachment: undefined,
    onAddBuiltInBrowserContext: undefined,
    onAttachBrowserTab: undefined,
    onAddAppControlContext: undefined,
    onAddIosContext: undefined,
    onAddContextAttachment: undefined,
    onInsertDraft: undefined,
    deviceChoice: { machines: [], read: "ok", viewOnly: false, choose: null, cloudIphone: null },
    onAskAgent: null,
    onResumeEndedSession: vi.fn(),
    onToolChange: vi.fn(),
    onClose: vi.fn(),
  };
}

let deviceList: ReturnType<typeof vi.fn>;
let onEvent: ReturnType<typeof vi.fn>;

beforeEach(() => {
  decoder.width = 320;
  decoder.height = 640;
  resetAppleStreamLeases();
  resetAppleMiniPlayerForTests();
  useAppStore.setState({ projectBinding: TAB });
  deviceList = vi.fn(async () => ({ lane: LANE_DEVICE, installed: [{ udid: UDID, state: "Booted" }] }));
  onEvent = vi.fn(() => () => {});
  (window as unknown as { ade: unknown }).ade = {
    iosSimulator: { deviceList, onEvent, stopStream: vi.fn(async () => undefined) },
  };
  // jsdom's canvas has no 2D backend, so `toDataURL` is stubbed rather than
  // drawn — the assertion is that the panel ASKS, and what it does with it.
  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => "data:image/jpeg;base64,POSTER");
});

afterEach(() => {
  cleanup();
  useAppStore.setState({ projectBinding: null });
  resetAppleStreamLeases();
  resetAppleMiniPlayerForTests();
  vi.restoreAllMocks();
});

const WorkIosTool = WORK_TOOL_COMPONENTS.ios;

describe("the Apple tool panel's handover", () => {
  /*
   * `apple show` while the device floats: the pane takes the device back
   * through its own retake handover, and only the mounted tool counts as
   * "on screen" for the show's answer.
   */
  it("takes the device back from the floating player on mount, and says it is mounted", async () => {
    resetWorkToolOnScreenForTests();
    openAppleMiniPlayer({
      laneId: LANE,
      chatSessionId: "chat-1",
      deviceUdid: UDID,
      deviceName: "ADE Repro",
      deviceRuntime: "iOS 26.2",
      family: "iphone",
      runtimePin: null,
    });
    expect(isWorkSurfaceElementMounted(workSurfaceKey("ios", TAB.key, LANE))).toBe(false);
    const view = render(<WorkIosTool {...props()} />);
    // The tool mounts once its panel code is in (`gatedWorkTool`): the pane's
    // hand-over runs from that mount, not from an empty body.
    await screen.findByTestId("fake-decoder", {}, { timeout: 5_000 });
    expect(getAppleMiniPlayerTarget()).toBeNull();
    expect(isWorkSurfaceElementMounted(workSurfaceKey("ios", TAB.key, LANE))).toBe(true);
    view.unmount();
    expect(isWorkSurfaceElementMounted(workSurfaceKey("ios", TAB.key, LANE))).toBe(false);
  });

  it("caches the lane's device while it is open, so the unmount needs no question", async () => {
    render(<WorkIosTool {...props()} />);
    await vi.waitFor(() => expect(getAppleMiniPlayerLaneDevice({ laneId: LANE, runtimePin: null })).toEqual({
      udid: UDID, name: "ADE Repro", runtime: "iOS 26.2", family: "iphone",
    }));
    expect(deviceList).toHaveBeenCalledWith({ laneId: LANE, installed: true }, null);
    // Event-driven, never a poll: a device booted from Xcode still lands here.
    expect(onEvent).toHaveBeenCalled();
  });

  it("photographs the last frame and floats the device in one pass on unmount", async () => {
    // The pane, streaming.
    acquireAppleStreamLease(KEY, { laneId: LANE, deviceUdid: UDID, pinKey: TAB.key });
    const view = render(<WorkIosTool {...props()} />);
    await vi.waitFor(() => expect(getAppleMiniPlayerLaneDevice({ laneId: LANE, runtimePin: null })).not.toBeNull());

    view.unmount();

    // Synchronously, with no await between the pane going and the player:
    expect(getAppleMiniPlayerTarget()).toMatchObject({ deviceUdid: UDID, deviceName: "ADE Repro" });
    expect(takeAppleMiniPlayerPoster(UDID)).toBe("data:image/jpeg;base64,POSTER");
    // …and the capture is still held, by the handover's own lease.
    expect(appleStreamLeaseCount(KEY)).toBe(2);
  });

  it("holds no lease for a lane that was not streaming: there is no capture to keep alive", async () => {
    const view = render(<WorkIosTool {...props()} />);
    await vi.waitFor(() => expect(getAppleMiniPlayerLaneDevice({ laneId: LANE, runtimePin: null })).not.toBeNull());
    view.unmount();
    // The photograph is free either way — it comes off a canvas that is already
    // drawn — but with nothing streaming there is nothing to hold open, and the
    // cold path asks the runtime instead.
    expect(takeAppleMiniPlayerPoster(UDID)).toBe("data:image/jpeg;base64,POSTER");
    expect(appleStreamLeaseCount(KEY)).toBe(0);
  });

  it("takes no photograph of a decoder that has never drawn a frame", async () => {
    /*
     * `H264StreamView` only sizes its canvas on the first decode, so before
     * one it is the HTML default 300×150 — and, drawn with `alpha: false`,
     * solid black. The poster is painted full-bleed over the floating player,
     * so photographing that placeholder would stretch a black rectangle across
     * the picture: the exact failure the poster exists to prevent.
     */
    decoder.width = 300;
    decoder.height = 150;
    acquireAppleStreamLease(KEY, { laneId: LANE, deviceUdid: UDID, pinKey: TAB.key });
    const view = render(<WorkIosTool {...props()} />);
    await vi.waitFor(() => expect(getAppleMiniPlayerLaneDevice({ laneId: LANE, runtimePin: null })).not.toBeNull());
    view.unmount();

    expect(takeAppleMiniPlayerPoster(UDID)).toBeNull();
    // The handover itself still happens — it just opens on the live stream
    // rather than on a photograph of nothing.
    expect(getAppleMiniPlayerTarget()).toMatchObject({ deviceUdid: UDID });
  });

  it("does nothing at all without a lane", () => {
    render(<WorkIosTool {...props()} laneId={null} />);
    expect(deviceList).not.toHaveBeenCalled();
    expect(getAppleMiniPlayerTarget()).toBeNull();
  });
});

describe("the Mac Desktop tool panel on a read-only surface", () => {
  /*
   * The hosted web client shows the desktop's Mac Desktop read-only. `ade
   * mac-desktop show` answers "shown" only once the surface registers, so the
   * read-only view must register it the way the browser's read-only view does.
   */
  it("registers the read-only view as the lane's Mac Desktop surface", async () => {
    resetWorkToolOnScreenForTests();
    const WorkMacDesktopTool = WORK_TOOL_COMPONENTS["mac-desktop"];
    const key = workSurfaceKey("mac-desktop", TAB.key, LANE);
    expect(isWorkSurfaceElementMounted(key)).toBe(false);
    // The panel's code loads on first use; a cold import on a busy runner can pass the wait below, so it loads first.
    await import("../chat/ChatMacDesktopPanel");
    const view = render(
      <WorkMacDesktopTool
        {...props()}
        toolContext={{ isWebClient: true } as WorkToolPanelProps["toolContext"]}
      />,
    );
    // The gate still resolves its loaded code on a later tick.
    expect(await view.findByTestId("read-only-mac-desktop", {}, { timeout: 5_000 })).toBeTruthy();
    expect(isWorkSurfaceElementMounted(key)).toBe(true);
    view.unmount();
    expect(isWorkSurfaceElementMounted(key)).toBe(false);
  });
});
