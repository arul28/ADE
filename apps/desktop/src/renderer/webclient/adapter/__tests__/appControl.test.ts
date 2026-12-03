import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppControlEventPayload } from "../../../../shared/types/appControl";
import type { SyncAppControlStreamFramePayload } from "../../../../shared/types/sync";
import type { AdeSyncClient } from "../../sync";
import type { AdapterInfra } from "../types";
import { createAppControlNamespace } from "../appControl";

/** A host that serves App Control status and frame streams over the relay. */
function createHost() {
  const live = new Map<string, string>();
  let pushFrame: ((frame: SyncAppControlStreamFramePayload) => void) | null = null;
  const call = vi.fn(async (action: string, args: Record<string, unknown>) => {
    if (action === "appControl.status") {
      return { platform: "darwin", supported: true, laneId: args.laneId ?? null, session: null };
    }
    if (action === "appControl.streamSubscribe") {
      live.set(String(args.subscriptionId), String(args.laneId));
      return { ok: true, laneId: args.laneId, maxFps: 10, session: null, width: null, height: null };
    }
    if (action === "appControl.streamUnsubscribe") {
      live.delete(String(args.subscriptionId));
      return { ok: true };
    }
    return null;
  });
  const client = {
    supportsAppControlStream: () => true,
    subscribe: () => () => undefined,
    onAppControlStreamFrame: (listener: (frame: SyncAppControlStreamFramePayload) => void) => {
      pushFrame = listener;
      return () => {
        pushFrame = null;
      };
    },
    onAppControlStreamEnded: () => () => undefined,
  } as unknown as AdeSyncClient;
  const disposers: Array<() => void> = [];
  const infra = {
    client,
    commands: { call },
    addDispose: (dispose: () => void) => disposers.push(dispose),
  } as unknown as AdapterInfra;
  return {
    appControl: createAppControlNamespace(infra),
    /** Lanes the host is streaming to this client. */
    streamingLanes: () => [...live.values()].sort(),
    /** The host pushes one frame on every live subscription of `laneId`. */
    paint: (laneId: string, capturedAt: string) => {
      for (const [subscriptionId, lane] of live) {
        if (lane !== laneId) continue;
        pushFrame?.({
          subscriptionId,
          laneId,
          seq: 1,
          sessionId: "session-1",
          cdpTargetId: "target-1",
          mimeType: "image/jpeg",
          data: `jpeg-${capturedAt}`,
          width: 800,
          height: 600,
          scale: 1,
          capturedAt,
        });
      }
    },
    dispose: () => disposers.forEach((dispose) => dispose()),
  };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe("App Control on the web: frame holds", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("streams the lane each view holds, whatever lane another status read named last", async () => {
    const host = createHost();
    const frames: AppControlEventPayload[] = [];
    host.appControl.onEvent((event) => frames.push(event));
    await host.appControl.getStatus({ laneId: "lane-b" });
    const releaseA = host.appControl.holdFrames("lane-a");
    await settle();
    // A later read for another lane (a status-only card) moves nothing.
    await host.appControl.getStatus({ laneId: "lane-b" });
    await settle();
    expect(host.streamingLanes()).toEqual(["lane-a"]);

    host.paint("lane-a", "t1");
    expect(frames.filter((event) => event.type === "frame").map((event) => event.laneId)).toEqual(["lane-a"]);

    const releaseC = host.appControl.holdFrames("lane-c");
    await settle();
    expect(host.streamingLanes()).toEqual(["lane-a", "lane-c"]);

    releaseA();
    await settle();
    expect(host.streamingLanes()).toEqual(["lane-c"]);
    releaseC();
    await settle();
    expect(host.streamingLanes()).toEqual([]);
    host.dispose();
  });

  it("keeps the newest picture of the eight lanes used last", async () => {
    const host = createHost();
    host.appControl.onEvent(() => undefined);
    const view = async (laneId: string) => {
      const release = host.appControl.holdFrames(laneId);
      await settle();
      host.paint(laneId, laneId);
      release();
      await settle();
    };
    const latest = async (laneId: string) =>
      await (host.appControl.getLatestFrame as (args: unknown) => Promise<{ data: string } | null>)({ laneId });
    for (let lane = 1; lane <= 8; lane += 1) await view(`lane-${lane}`);
    // Looked at again, so lane-2 is now the one used longest ago.
    expect((await latest("lane-1"))?.data).toBe("jpeg-lane-1");
    await view("lane-9");

    expect(await latest("lane-2")).toBeNull();
    expect((await latest("lane-1"))?.data).toBe("jpeg-lane-1");
    expect((await latest("lane-9"))?.data).toBe("jpeg-lane-9");
    host.dispose();
  });

  it("a hold released before its subscribe answered leaves nothing streaming", async () => {
    const host = createHost();
    host.appControl.onEvent(() => undefined);
    const release = host.appControl.holdFrames("lane-a");
    release();
    await settle();
    expect(host.streamingLanes()).toEqual([]);
    host.dispose();
  });
});
