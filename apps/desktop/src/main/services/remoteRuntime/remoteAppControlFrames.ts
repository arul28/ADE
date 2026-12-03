import type {
  AppControlEventPayload,
  AppControlScreencastFrame,
} from "../../../shared/types/appControl";

/**
 * Live App Control frames for a lane on another machine, while a window here
 * shows it.
 *
 * Frames never ride the runtime event subscription: runtime RPC is a required
 * send over the paired sync socket, and an unthrottled screencast there filled
 * the host's 16 MiB buffer and closed the connection (4001). The host's sync
 * frame stream (`appControl.streamSubscribe`) is not reachable either: a
 * desktop's runtime-only socket stays on the brain's projectless ingress, which
 * refuses every `appControl.*` command.
 *
 * So frames are pulled, one at a time, with calls the host already serves:
 * - `appControl.setFrameDemand` on the open connection names the held lanes,
 *   so the host keeps their screencast running (and its newest frame current).
 *   The demand belongs to that connection; the host drops it when it closes,
 *   and it is said again on every new connection.
 * - `app_control.getLatestFrame` reads the newest frame. It is a replay-safe
 *   read, so it goes conditional: a frame that did not change costs a
 *   "not modified" reply, not the picture.
 * One read per lane is out at a time and the next waits for its answer, so at
 * most one frame per lane is ever queued on the link. A changed frame is read
 * again soon; a still app backs off. A driving action from a window (a click)
 * reads at once and stays quick for a moment, so its effect shows.
 *
 * Nothing here dials or wakes a machine: a machine that is not connected is
 * checked again later, and frames resume once it is back.
 */

export type RemoteAppControlFrameHold = {
  /** The window's binding key; frames go back under it. */
  bindingKey: string;
  /** The saved connection the binding reaches. */
  targetId: string;
  projectId: string;
  laneId: string;
};

export type RemoteAppControlFrameHoldWithReceivers = RemoteAppControlFrameHold & {
  /** The windows (webContents ids) holding this lane. */
  receiverIds: readonly number[];
};

export type RemoteAppControlFrameDelivery = {
  bindingKey: string;
  event: Extract<AppControlEventPayload, { type: "frame" }> & { laneId: string };
};

export type RemoteAppControlFramePumpDeps = {
  /** True while the machine's connection is open (`RemoteConnectionPool.hasOpenConnection`). Never dials. */
  isConnected: (targetId: string) => boolean;
  /** One `app_control.getLatestFrame` read on the open connection. */
  readLatestFrame: (hold: RemoteAppControlFrameHold) => Promise<AppControlScreencastFrame | null>;
  /** `appControl.setFrameDemand` on the open connection; no-op when there is none. */
  setFrameDemand: (targetId: string, projectId: string, laneIds: readonly string[]) => Promise<void>;
  deliver: (receiverIds: readonly number[], delivery: RemoteAppControlFrameDelivery) => void;
  logger?: { debug?: (event: string, fields: Record<string, unknown>) => void };
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

/** Next read after a frame that changed. */
export const REMOTE_APP_CONTROL_FRAME_FAST_MS = 100;
/** Ceiling a still app backs off to. */
export const REMOTE_APP_CONTROL_FRAME_IDLE_MAX_MS = 1_000;
/** How long a driving action keeps the reads quick. */
export const REMOTE_APP_CONTROL_FRAME_KICK_WINDOW_MS = 2_500;
/** A machine that is not connected, or a read that failed, is tried again after this. */
export const REMOTE_APP_CONTROL_FRAME_RETRY_MS = 3_000;

type LaneState = {
  key: string;
  hold: RemoteAppControlFrameHold;
  receiverIds: readonly number[];
  timer: unknown;
  inFlight: boolean;
  /** A read was asked for while one was out: run it once that one answers. */
  readAgain: boolean;
  delayMs: number;
  fastUntilMs: number;
  lastFrameKey: string | null;
  stopped: boolean;
};

function laneKey(hold: RemoteAppControlFrameHold): string {
  return `${hold.bindingKey}\u0000${hold.targetId}\u0000${hold.projectId}\u0000${hold.laneId}`;
}

function projectKey(targetId: string, projectId: string): string {
  return `${targetId}\u0000${projectId}`;
}

/** What tells one frame from the next; a "not modified" read gives back the same frame. */
function frameKey(frame: AppControlScreencastFrame): string {
  return [frame.sessionId, frame.cdpTargetId ?? "", frame.capturedAt, frame.width, frame.height, frame.data.length].join("\u0000");
}

export function createRemoteAppControlFramePump(deps: RemoteAppControlFramePumpDeps) {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((callback: () => void, ms: number) => {
    const handle = setTimeout(callback, ms);
    handle.unref?.();
    return handle;
  });
  const clearTimer = deps.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  const lanes = new Map<string, LaneState>();
  /** project key → the lane list last said on the open connection ("" = none said). */
  const declared = new Map<string, string>();
  let disposed = false;

  const clearLaneTimer = (state: LaneState): void => {
    if (state.timer == null) return;
    clearTimer(state.timer);
    state.timer = null;
  };

  const schedule = (state: LaneState, delayMs: number): void => {
    clearLaneTimer(state);
    if (state.stopped) return;
    state.timer = setTimer(() => {
      state.timer = null;
      void read(state);
    }, Math.max(0, delayMs));
  };

  const read = async (state: LaneState): Promise<void> => {
    if (state.stopped || disposed) return;
    if (state.inFlight) {
      state.readAgain = true;
      return;
    }
    if (!deps.isConnected(state.hold.targetId)) {
      // `noteConnected` reads at once when it comes back; this is the fallback.
      schedule(state, REMOTE_APP_CONTROL_FRAME_RETRY_MS);
      return;
    }
    state.inFlight = true;
    state.readAgain = false;
    let frame: AppControlScreencastFrame | null = null;
    let failed = false;
    try {
      frame = await deps.readLatestFrame(state.hold);
    } catch (error) {
      failed = true;
      deps.logger?.debug?.("remote_app_control_frames.read_failed", {
        targetId: state.hold.targetId,
        laneId: state.hold.laneId,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      state.inFlight = false;
    }
    if (state.stopped || disposed) return;
    const fast = now() < state.fastUntilMs;
    if (frame && frame.data) {
      const key = frameKey(frame);
      if (key !== state.lastFrameKey) {
        state.lastFrameKey = key;
        state.delayMs = REMOTE_APP_CONTROL_FRAME_FAST_MS;
        try {
          deps.deliver(state.receiverIds, {
            bindingKey: state.hold.bindingKey,
            event: { type: "frame", laneId: state.hold.laneId, frame: { ...frame, laneId: frame.laneId ?? state.hold.laneId } },
          });
        } catch {
          // A window that went away mid-send; the hold registry drops it.
        }
      } else if (!fast) {
        state.delayMs = Math.min(REMOTE_APP_CONTROL_FRAME_IDLE_MAX_MS, state.delayMs * 2);
      }
    } else if (!fast) {
      state.delayMs = Math.min(REMOTE_APP_CONTROL_FRAME_IDLE_MAX_MS, state.delayMs * 2);
    }
    if (state.readAgain) {
      state.readAgain = false;
      schedule(state, 0);
      return;
    }
    schedule(state, failed ? REMOTE_APP_CONTROL_FRAME_RETRY_MS : fast ? REMOTE_APP_CONTROL_FRAME_FAST_MS : state.delayMs);
  };

  const declare = (targetId: string, projectId: string, laneIds: readonly string[], force = false): void => {
    const key = projectKey(targetId, projectId);
    const signature = [...laneIds].sort().join("\u0000");
    if (!force && declared.get(key) === signature) return;
    if (laneIds.length === 0) declared.delete(key);
    else declared.set(key, signature);
    // No connection check: `setFrameDemand` says nothing without one, and the
    // next connection is told again (`noteConnected`).
    void deps.setFrameDemand(targetId, projectId, laneIds).catch((error: unknown) => {
      // An older host has no demand and streams as it did; nothing to undo.
      deps.logger?.debug?.("remote_app_control_frames.demand_failed", {
        targetId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  };

  const lanesByProject = (): Map<string, { targetId: string; projectId: string; laneIds: Set<string> }> => {
    const byProject = new Map<string, { targetId: string; projectId: string; laneIds: Set<string> }>();
    for (const state of lanes.values()) {
      const key = projectKey(state.hold.targetId, state.hold.projectId);
      const entry = byProject.get(key) ?? { targetId: state.hold.targetId, projectId: state.hold.projectId, laneIds: new Set<string>() };
      entry.laneIds.add(state.hold.laneId);
      byProject.set(key, entry);
    }
    return byProject;
  };

  const syncDemand = (): void => {
    const byProject = lanesByProject();
    for (const { targetId, projectId, laneIds } of byProject.values()) declare(targetId, projectId, [...laneIds]);
    // A project no window shows any more: its lanes stop streaming there.
    for (const key of [...declared.keys()]) {
      if (byProject.has(key)) continue;
      const [targetId, projectId] = key.split("\u0000");
      if (targetId && projectId) declare(targetId, projectId, []);
      declared.delete(key);
    }
  };

  return {
    /** Every remote lane any window holds now. Lanes no longer held stop at once. */
    setHolds(holds: readonly RemoteAppControlFrameHoldWithReceivers[]): void {
      if (disposed) return;
      const next = new Map<string, RemoteAppControlFrameHoldWithReceivers>();
      for (const hold of holds) {
        if (!hold.bindingKey || !hold.targetId || !hold.projectId || !hold.laneId || hold.receiverIds.length === 0) continue;
        const key = laneKey(hold);
        const existing = next.get(key);
        next.set(key, existing
          ? { ...existing, receiverIds: [...new Set([...existing.receiverIds, ...hold.receiverIds])] }
          : hold);
      }
      for (const [key, state] of lanes) {
        if (next.has(key)) continue;
        state.stopped = true;
        clearLaneTimer(state);
        lanes.delete(key);
      }
      const added: LaneState[] = [];
      for (const [key, hold] of next) {
        const state = lanes.get(key);
        if (state) {
          state.receiverIds = hold.receiverIds;
          continue;
        }
        const created: LaneState = {
          key,
          hold: { bindingKey: hold.bindingKey, targetId: hold.targetId, projectId: hold.projectId, laneId: hold.laneId },
          receiverIds: hold.receiverIds,
          timer: null,
          inFlight: false,
          readAgain: false,
          delayMs: REMOTE_APP_CONTROL_FRAME_FAST_MS,
          fastUntilMs: 0,
          lastFrameKey: null,
          stopped: false,
        };
        lanes.set(key, created);
        added.push(created);
      }
      // Demand first, so the first read already finds the screencast running.
      syncDemand();
      for (const state of added) schedule(state, 0);
    },

    /**
     * A connection to the machine opened (first, or after a drop): the host
     * forgot the old connection's demand, and the lanes were not read meanwhile.
     */
    noteConnected(targetId: string): void {
      if (disposed) return;
      for (const { targetId: target, projectId, laneIds } of lanesByProject().values()) {
        if (target === targetId) declare(target, projectId, [...laneIds], true);
      }
      for (const state of lanes.values()) {
        if (state.hold.targetId !== targetId) continue;
        state.delayMs = REMOTE_APP_CONTROL_FRAME_FAST_MS;
        if (state.inFlight) state.readAgain = true;
        else schedule(state, 0);
      }
    },

    /** A window drove an app in this project (a click, typing): show the result soon. */
    kick(targetId: string, projectId: string): void {
      if (disposed) return;
      const until = now() + REMOTE_APP_CONTROL_FRAME_KICK_WINDOW_MS;
      for (const state of lanes.values()) {
        if (state.hold.targetId !== targetId || state.hold.projectId !== projectId) continue;
        state.fastUntilMs = until;
        state.delayMs = REMOTE_APP_CONTROL_FRAME_FAST_MS;
        if (state.inFlight) state.readAgain = true;
        else schedule(state, 0);
      }
    },

    dispose(): void {
      disposed = true;
      for (const state of lanes.values()) {
        state.stopped = true;
        clearLaneTimer(state);
      }
      lanes.clear();
      declared.clear();
    },
  };
}

export type RemoteAppControlFramePump = ReturnType<typeof createRemoteAppControlFramePump>;
