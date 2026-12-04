import type { MacDesktopEventPayload, MacDesktopLeaseState, MacDesktopStatus, WindowsDesktopStatus } from "../shared/types/macDesktop";
import { MOCK_MAC_STREAM_URL } from "./browserMockAndroid";
import { mockParam } from "./browserMockAndroidUtil";

/**
 * A running Mac Desktop for the browser preview: `?mockMacScreen` (add
 * `&mockHostPlatform=darwin`). The picture is drawn here. Take over, Return to
 * agent, Record and Stop work. `=empty` has no app open, so Stop asks nothing.
 * `=windows-private` and `=windows-shared` are a Windows PC's two screens, with
 * `&mockHostPlatform=win32`.
 */
export function createMockMacScreen(base: Record<string, unknown>): Record<string, unknown> | null {
  const mode = mockParam("mockMacScreen");
  if (mode === null) return null;
  const seatMode = mode === "windows-private" ? "private" : mode === "windows-shared" ? "shared" : null;
  const windowsDesktop: WindowsDesktopStatus | null = seatMode && {
    state: "ready", locked: false, childSessionsEnabled: true, remoteDesktopAllowed: true, passwordSaved: true,
    consoleSessionId: 1, driverSessionId: 2, hostIsConsoleSession: true, childSessionId: seatMode === "private" ? 2 : null,
    edition: "Windows 11 Pro", heldByLaneId: null, heldByLaneName: null, seatMode, privateAvailable: true, privateUnavailableReason: null,
  };
  const listeners = new Set<(event: MacDesktopEventPayload) => void>();
  const now = () => new Date().toISOString();
  let on = true;
  let lease: MacDesktopLeaseState | null = null;
  let recordingSince: string | null = null;
  const agentLease = (laneId: string): MacDesktopLeaseState => ({
    laneId, holder: "agent", holderId: "mock-chat", holderLabel: "Fix the header", grantedAt: now(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const window_ = (laneId: string, id: number, appName: string) => ({
    id, pid: 500 + id, appName, bundleId: null, title: appName, frame: { x: 60, y: 60, width: 900, height: 600 },
    laneId, origin: "ade_launched", onDisplayId: 7, minimized: false, singleInstance: false,
  });
  const recording = () => ({ running: recordingSince != null, startedAt: recordingSince, filePath: null, caption: null });
  const status = (laneId: string | null | undefined): MacDesktopStatus => ({
    ...base,
    platform: seatMode ? "win32" : "darwin",
    ...(windowsDesktop ? { windowsDesktop } : {}),
    supported: true,
    unsupportedReason: null,
    driver: { state: "running", title: "Running", message: "", recovery: null, version: "mock" },
    permissions: { screenRecording: "granted", accessibility: "granted" },
    displayMode: "virtual",
    display: on && laneId ? {
      laneId, displayId: 7, name: "DAEX · preview", mode: "virtual", width: 1440, height: 900, scale: 1,
      origin: { x: 0, y: 0 }, createdAt: now(), windowCount: 2, lastActivityAt: now(), ...(seatMode ? { seatMode } : {}),
    } : null,
    windows: on && laneId && mode !== "empty" ? [window_(laneId, 1, "TextEdit"), window_(laneId, 2, "Notes")] : [],
    lease: on && laneId ? lease ?? agentLease(laneId) : null,
    stream: on && laneId ? { running: true, fps: 30, idle: false, lastError: null, clients: 1 } : null,
    recording: recordingSince ? recording() : null,
    lanes: [],
    hostIsLocal: true,
  } as unknown as MacDesktopStatus);
  const changed = (laneId: string) => {
    const display = status(laneId).display;
    for (const listener of listeners) {
      listener(display ? { type: "display-created", display } : { type: "display-destroyed", laneId, reason: "stopped" });
    }
  };
  return {
    getStatus: async (args?: { laneId?: string | null }) => status(args?.laneId),
    start: async ({ laneId }: { laneId: string }) => { on = true; changed(laneId); return status(laneId); },
    stop: async ({ laneId }: { laneId: string }) => {
      on = false;
      lease = null;
      recordingSince = null;
      changed(laneId);
      return { stopped: true, releasedWindows: 0, quitApps: [], appsLeftOpen: [] };
    },
    listWindows: async (args?: { laneId?: string | null }) => status(args?.laneId ?? null).windows,
    startStream: async ({ laneId }: { laneId: string }) => ({
      laneId, running: on, fps: 30, idle: false, bitrateKbps: 2_000, lastError: null, clients: 1, viewerChatSessionIds: [],
      transport: { url: MOCK_MAC_STREAM_URL, port: 9, token: "mock-token", codec: "avc1.42001f", width: 1440, height: 900 },
    }),
    resolveStreamUrl: async (url: string) => ({ url, forwarded: false, error: null }),
    takeControl: async (args: { laneId: string; controllerId: string; ownPointer?: boolean }) => {
      lease = { ...agentLease(args.laneId), holder: "user", holderId: args.controllerId, holderLabel: "You", ownPointer: args.ownPointer };
      return lease;
    },
    renewLease: async () => lease,
    returnControl: async ({ laneId }: { laneId: string }) => { lease = null; return agentLease(laneId); },
    startRecording: async ({ laneId }: { laneId: string }) => { recordingSince = now(); changed(laneId); return recording(); },
    stopRecording: async ({ laneId }: { laneId: string }) => { recordingSince = null; changed(laneId); return recording(); },
    onEvent: (listener: (event: MacDesktopEventPayload) => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
