import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppControlScreencastFrame } from "../../../shared/types/appControl";
import {
  createRemoteAppControlFramePump,
  REMOTE_APP_CONTROL_FRAME_FAST_MS,
  REMOTE_APP_CONTROL_FRAME_IDLE_MAX_MS,
  REMOTE_APP_CONTROL_FRAME_RETRY_MS,
  type RemoteAppControlFrameDelivery,
  type RemoteAppControlFrameHold,
} from "./remoteAppControlFrames";

const HOLD = {
  bindingKey: "remote:mac:project-1",
  targetId: "mac",
  projectId: "project-1",
  laneId: "lane-1",
};

function frame(capturedAt: string): AppControlScreencastFrame {
  return {
    sessionId: "session-1",
    laneId: "lane-1",
    cdpTargetId: "target-1",
    data: `jpeg-${capturedAt}`,
    mimeType: "image/jpeg",
    width: 800,
    height: 600,
    scale: 1,
    capturedAt,
  };
}

/** The other machine, as the pump sees it: a link, a frame read and a demand call. */
function createHost() {
  let connected = true;
  let current: AppControlScreencastFrame | null = frame("t0");
  let failNext: Error | null = null;
  const reads: RemoteAppControlFrameHold[] = [];
  const demands: Array<{ targetId: string; projectId: string; laneIds: string[] }> = [];
  const deliveries: Array<{ receiverIds: readonly number[]; delivery: RemoteAppControlFrameDelivery }> = [];
  const pump = createRemoteAppControlFramePump({
    isConnected: () => connected,
    readLatestFrame: async (hold) => {
      reads.push(hold);
      if (failNext) {
        const error = failNext;
        failNext = null;
        throw error;
      }
      return current;
    },
    setFrameDemand: async (targetId, projectId, laneIds) => {
      demands.push({ targetId, projectId, laneIds: [...laneIds] });
    },
    deliver: (receiverIds, delivery) => {
      deliveries.push({ receiverIds, delivery });
    },
  });
  return {
    pump,
    reads,
    demands,
    deliveries,
    setConnected: (value: boolean) => {
      connected = value;
    },
    paint: (capturedAt: string) => {
      current = frame(capturedAt);
    },
    failNextRead: (error: Error) => {
      failNext = error;
    },
  };
}

describe("remote App Control frames", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks the host to stream a held lane, delivers its frames to the holding windows, and stops when released", async () => {
    const host = createHost();
    host.pump.setHolds([{ ...HOLD, receiverIds: [7, 9] }]);
    expect(host.demands).toEqual([{ targetId: "mac", projectId: "project-1", laneIds: ["lane-1"] }]);

    await vi.advanceTimersByTimeAsync(0);
    expect(host.deliveries).toEqual([{
      receiverIds: [7, 9],
      delivery: {
        bindingKey: "remote:mac:project-1",
        event: { type: "frame", laneId: "lane-1", frame: frame("t0") },
      },
    }]);

    // The app repaints after a click: the next read carries the new picture.
    host.paint("t1");
    await vi.advanceTimersByTimeAsync(REMOTE_APP_CONTROL_FRAME_FAST_MS);
    expect(host.deliveries.map((entry) => entry.delivery.event.frame.capturedAt)).toEqual(["t0", "t1"]);

    // A still app is not sent again.
    await vi.advanceTimersByTimeAsync(REMOTE_APP_CONTROL_FRAME_IDLE_MAX_MS * 3);
    expect(host.deliveries).toHaveLength(2);

    host.pump.setHolds([]);
    expect(host.demands.at(-1)).toEqual({ targetId: "mac", projectId: "project-1", laneIds: [] });
    const readsAtRelease = host.reads.length;
    host.paint("t2");
    await vi.advanceTimersByTimeAsync(REMOTE_APP_CONTROL_FRAME_RETRY_MS * 2);
    expect(host.reads).toHaveLength(readsAtRelease);
    expect(host.deliveries).toHaveLength(2);
  });

  it("reads nothing while the machine is not connected, and on reconnect says the demand again and reads at once", async () => {
    const host = createHost();
    host.setConnected(false);
    host.pump.setHolds([{ ...HOLD, receiverIds: [7] }]);
    await vi.advanceTimersByTimeAsync(REMOTE_APP_CONTROL_FRAME_RETRY_MS * 2);
    expect(host.reads).toHaveLength(0);

    host.setConnected(true);
    const demandsBefore = host.demands.length;
    host.pump.noteConnected("mac");
    // The host forgot the closed connection's demand: it is said again.
    expect(host.demands.slice(demandsBefore)).toEqual([{ targetId: "mac", projectId: "project-1", laneIds: ["lane-1"] }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.deliveries).toHaveLength(1);
  });

  it("keeps reading after a failed read, and a driving action reads at once", async () => {
    const host = createHost();
    host.failNextRead(new Error("Remote target is not connected: mac"));
    host.pump.setHolds([{ ...HOLD, receiverIds: [7] }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.deliveries).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(REMOTE_APP_CONTROL_FRAME_RETRY_MS);
    expect(host.deliveries).toHaveLength(1);

    // Backed off on a still app; a click is read without waiting that out.
    await vi.advanceTimersByTimeAsync(REMOTE_APP_CONTROL_FRAME_IDLE_MAX_MS * 3);
    host.paint("after-click");
    host.pump.kick("mac", "project-1");
    await vi.advanceTimersByTimeAsync(0);
    expect(host.deliveries.at(-1)?.delivery.event.frame.capturedAt).toBe("after-click");
  });
});
