/**
 * The App Control namespace for the hosted web client: watch only.
 *
 * App Control drives a local app over a CDP socket on the host, so a browser
 * tab cannot drive it. What it can do is watch: `appControl.status` says what
 * the lane has attached, and `appControl.streamSubscribe` pushes the lane's
 * throttled JPEG screencast frames as `appControl.streamFrame` envelopes.
 *
 * The desktop's App Control panel reads `getStatus` and listens on `onEvent`
 * for `frame` and session events. This namespace gives it the same shapes:
 * - `getStatus` answers from `appControl.status`;
 * - while `onEvent` has a listener, it polls status so listeners hear session
 *   changes (the host has no session push for sync clients). The poll backs
 *   off to every 15 s while the session does not change, pauses while the tab
 *   is hidden, and reads at once when the tab becomes visible again;
 * - while a view also holds `holdFrames(laneId)`, it holds one frame
 *   subscription on that lane (a hold with no lane follows the lane the last
 *   status named). Status-only listeners (the Work page's tool feed, recording
 *   cards) never keep frames flowing over the relay;
 * - the newest frame per lane stays cached after the subscription ends, so a
 *   view that mounts again paints it at once through `getLatestFrame`;
 * - the reads the panel makes while a session is connected answer empty, and
 *   every call that would drive the app rejects with a clear message.
 *
 * `streamSubscribe` / `streamUnsubscribe` / `onStreamFrame` / `onStreamEnded`
 * / `supportsLiveStream` are web-only members for a view that manages its own
 * subscription.
 */

import type {
  AppControlEventPayload,
  AppControlScreencastFrame,
  AppControlSession,
  AppControlStatus,
  AppControlTraceResult,
} from "../../../shared/types/appControl";
import type {
  SyncAppControlSession,
  SyncAppControlStatus,
  SyncAppControlStreamEndedPayload,
  SyncAppControlStreamFramePayload,
  SyncAppControlStreamSubscribeResult,
} from "../../../shared/types/sync";
import type { AdapterInfra } from "./types";
import { createBackoffPoller } from "../../lib/backoffPoller";

/** How often status is re-read while the panel listens for events. */
const STATUS_POLL_MS = 3_000;
/** A status that has not changed for a few reads backs off to this ceiling. */
const STATUS_POLL_MAX_MS = 15_000;
/** Wait before re-subscribing after the host ended a subscription. */
const RESUBSCRIBE_DELAY_MS = 1_500;
/** Lanes whose newest picture is kept; the one used longest ago goes first. */
const LATEST_FRAME_LANES = 8;

const WATCH_ONLY_MESSAGE = "App Control runs on the desktop. From here you can only watch it.";

export type AppControlStreamSubscribeArgs = {
  laneId: string;
  subscriptionId: string;
  viewerLabel?: string | null;
  maxFps?: number | null;
};

export type AppControlWebApi = {
  getStatus: (argsOrPin?: unknown) => Promise<AppControlStatus>;
  onEvent: (listener: (event: AppControlEventPayload) => void, pin?: unknown) => () => void;
  holdFrames: (laneId?: string | null) => () => void;
  supportsLiveStream: () => boolean;
  streamSubscribe: (args: AppControlStreamSubscribeArgs) => Promise<SyncAppControlStreamSubscribeResult | null>;
  streamUnsubscribe: (args: { subscriptionId: string }) => Promise<unknown>;
  onStreamFrame: (listener: (frame: SyncAppControlStreamFramePayload) => void) => () => void;
  onStreamEnded: (listener: (ended: SyncAppControlStreamEndedPayload) => void) => () => void;
  listTargets: () => Promise<[]>;
  getTrace: (args?: unknown) => Promise<AppControlTraceResult>;
  listArtifacts: () => Promise<[]>;
  listDevices: () => Promise<[]>;
} & Record<string, unknown>;

function stringArg(value: unknown, key: "laneId" | "chatSessionId"): string | null {
  if (!value || typeof value !== "object") return null;
  const raw = (value as Record<string, unknown>)[key];
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

/** Fills the host-only fields a sync client never receives with nulls. */
function toAppControlSession(session: SyncAppControlSession | null | undefined): AppControlSession | null {
  if (!session) return null;
  return {
    id: session.id,
    appKind: session.appKind as AppControlSession["appKind"],
    label: session.label,
    projectRoot: null,
    laneId: session.laneId,
    cwd: null,
    command: null,
    pid: null,
    terminalSessionId: null,
    terminalPtyId: null,
    cdpPort: null,
    cdpEndpoint: null,
    cdpTargetId: session.cdpTargetId,
    provider: session.provider as AppControlSession["provider"],
    driver: session.driver as AppControlSession["driver"],
    chatSessionId: session.chatSessionId,
    startedAt: session.startedAt,
    connectedAt: session.connectedAt,
    status: session.status as AppControlSession["status"],
    lastError: session.lastError,
    lastObservationId: null,
    lastTraceEntryId: null,
  };
}

function toAppControlStatus(status: SyncAppControlStatus | null): AppControlStatus {
  return {
    platform: (status?.platform ?? "darwin") as AppControlStatus["platform"],
    supported: status?.supported ?? false,
    laneId: status?.laneId ?? null,
    activeSession: toAppControlSession(status?.session),
    // The lane's own session only: a view never falls back to another lane's.
    sessions: status?.session ? [toAppControlSession(status.session)!] : [],
    providers: [],
  } as AppControlStatus;
}

function sessionKey(session: AppControlSession | null): string {
  if (!session) return "";
  return [session.id, session.status, session.cdpTargetId ?? "", session.lastError ?? ""].join("\u0000");
}

function newSubscriptionId(): string {
  const random = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `web-app-control-${random}`;
}

function rejectWatchOnly(): Promise<never> {
  return Promise.reject(new Error(WATCH_ONLY_MESSAGE));
}

export function createAppControlNamespace(infra: AdapterInfra): AppControlWebApi {
  const { client, commands } = infra;
  const listeners = new Set<(event: AppControlEventPayload) => void>();

  /** The lane the panel is looking at: the last lane a status read named. */
  let watchedLaneId: string | null = null;
  /** Each lane's last-seen session, so one lane's change is never told as another's. */
  const lastSessions = new Map<string, AppControlSession | null>();
  /**
   * One frame subscription per held lane. `pending` while the subscribe is
   * out: a drop then only forgets it, and the settle releases it on the host.
   */
  const subscriptions = new Map<string, { id: string; pending: boolean }>();
  /** A lane's re-subscribe after the host ended its stream. */
  const resubscribeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let detachTransport: (() => void) | null = null;
  /**
   * Mounted views that show frames, by the lane they hold. Only they keep a
   * subscription. A hold with no lane (`""`) follows the watched lane.
   */
  const frameHolds = new Map<string, number>();
  // A subscription is a write on the host: the host's answer, or a rejection.
  const mutation = { idempotent: false } as const;
  /**
   * The newest frame each lane's subscription delivered, kept after it ends. A
   * view that mounts again paints this at once through `getLatestFrame`,
   * before the new subscription's replay arrives. Cleared when the session changes.
   * Ordered by last use, at most `LATEST_FRAME_LANES`.
   */
  const latestFrames = new Map<string, AppControlScreencastFrame>();

  const keepLatestFrame = (laneId: string, frame: AppControlScreencastFrame): void => {
    latestFrames.delete(laneId);
    latestFrames.set(laneId, frame);
    if (latestFrames.size <= LATEST_FRAME_LANES) return;
    const [oldest] = latestFrames.keys();
    if (oldest !== undefined) latestFrames.delete(oldest);
  };

  const readStatus = async (
    laneId: string | null,
    chatSessionId: string | null = null,
  ): Promise<SyncAppControlStatus | null> =>
    await commands.call(
      "appControl.status",
      {
        ...(laneId ? { laneId } : {}),
        ...(!laneId && chatSessionId ? { chatSessionId } : {}),
      },
      { fallback: null as SyncAppControlStatus | null },
    );

  const emit = (event: AppControlEventPayload): void => {
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        // One listener must not stop the others.
      }
    }
  };

  /** Tells listeners about a session change the poll found. Returns whether the session changed. */
  const noteStatus = (status: AppControlStatus): boolean => {
    const next = status.activeSession;
    const laneId = status.laneId ?? next?.laneId ?? null;
    if (!laneId) return false;
    const previous = lastSessions.get(laneId) ?? null;
    if (sessionKey(next) === sessionKey(previous)) return false;
    lastSessions.set(laneId, next);
    // The cached picture belongs to the app that was there before.
    const cached = latestFrames.get(laneId);
    if (cached && cached.sessionId !== next?.id) latestFrames.delete(laneId);
    if (listeners.size === 0) return true;
    if (!next) {
      emit({ type: "session-stopped", laneId: laneId ?? null, previousSession: previous } as AppControlEventPayload);
      return true;
    }
    emit({
      type: previous?.id === next.id ? "session-updated" : "session-started",
      laneId: laneId ?? null,
      session: next,
    } as AppControlEventPayload);
    return true;
  };

  const unsubscribeOnHost = (subscriptionId: string): void => {
    void commands.call(
      "appControl.streamUnsubscribe",
      { subscriptionId },
      mutation,
    ).catch(() => {});
  };

  const dropSubscription = (laneId: string): void => {
    const current = subscriptions.get(laneId);
    subscriptions.delete(laneId);
    // A pending one is released by its own settle, once the host has it.
    if (current && !current.pending) unsubscribeOnHost(current.id);
  };

  /**
   * The lanes frames are wanted for: each lane a view holds, and the watched
   * lane for a hold that names none. Frames reach views through `onEvent`, so
   * a hold needs a listener too.
   */
  const wantedLanes = (): Set<string> => {
    const lanes = new Set<string>();
    if (listeners.size === 0) return lanes;
    for (const laneId of frameHolds.keys()) {
      if (laneId) lanes.add(laneId);
      else if (watchedLaneId) lanes.add(watchedLaneId);
    }
    return lanes;
  };

  const subscribeLane = async (laneId: string): Promise<void> => {
    const id = newSubscriptionId();
    subscriptions.set(laneId, { id, pending: true });
    let registered = false;
    try {
      const result = await commands.call(
        "appControl.streamSubscribe",
        { laneId, subscriptionId: id, viewerLabel: "Web viewer" },
        mutation,
      );
      registered = Boolean(result);
    } catch {
      registered = false;
    }
    const current = subscriptions.get(laneId);
    if (current?.id !== id) {
      // Dropped while in flight (the panel closed, the hold moved, the socket
      // dropped). The host had no such subscription when it was dropped, so
      // release it now, or it streams to nobody and counts against the cap.
      if (registered) unsubscribeOnHost(id);
      ensureSubscriptions();
      return;
    }
    if (!registered) {
      subscriptions.delete(laneId);
      return;
    }
    current.pending = false;
    // The holds changed while the call was in flight.
    if (!wantedLanes().has(laneId)) ensureSubscriptions();
  };

  /** One subscription for each lane a view shows frames of, and none for any other. */
  const ensureSubscriptions = (): void => {
    const wanted = client.supportsAppControlStream() ? wantedLanes() : new Set<string>();
    for (const laneId of [...subscriptions.keys()]) {
      if (!wanted.has(laneId)) dropSubscription(laneId);
    }
    for (const [laneId, timer] of [...resubscribeTimers]) {
      if (wanted.has(laneId)) continue;
      clearTimeout(timer);
      resubscribeTimers.delete(laneId);
    }
    for (const laneId of wanted) {
      // A lane waiting out its re-subscribe delay keeps waiting.
      if (subscriptions.has(laneId) || resubscribeTimers.has(laneId)) continue;
      void subscribeLane(laneId);
    }
  };

  const getLatestFrame = async (args?: unknown): Promise<AppControlScreencastFrame | null> => {
    // Only the lane the caller names: no lane, no picture.
    const laneId = stringArg(args, "laneId");
    if (!laneId) return null;
    const cached = latestFrames.get(laneId);
    if (cached) {
      keepLatestFrame(laneId, cached);
      return cached;
    }
    // Subscribed but no picture yet (a still app): a fresh subscription makes
    // the host replay its newest frame or capture one.
    const current = subscriptions.get(laneId);
    if (current && !current.pending) {
      dropSubscription(laneId);
      ensureSubscriptions();
    }
    return null;
  };

  /** One status read. `changed` says whether the lane's session moved since the last read. */
  const refreshStatus = async (argsOrPin?: unknown): Promise<{ status: AppControlStatus; changed: boolean }> => {
    const requestedLane = stringArg(argsOrPin, "laneId");
    const requestedChat = stringArg(argsOrPin, "chatSessionId");
    const status = toAppControlStatus(
      await readStatus(requestedLane, requestedChat),
    );
    const laneId = requestedLane ?? status.laneId ?? status.activeSession?.laneId ?? null;
    if (laneId && laneId !== watchedLaneId) {
      watchedLaneId = laneId;
      // Only a hold that names no lane follows the watched lane.
      ensureSubscriptions();
    }
    return { status, changed: noteStatus(status) };
  };

  const statusPoller = createBackoffPoller({
    baseMs: STATUS_POLL_MS,
    maxMs: STATUS_POLL_MAX_MS,
    isActive: () => listeners.size > 0,
    read: async () => (await refreshStatus(watchedLaneId ? { laneId: watchedLaneId } : undefined)).changed,
  });

  const getStatus = async (argsOrPin?: unknown): Promise<AppControlStatus> => {
    // The panel's own read is a user action: the poll restarts at its base cadence, and a pending timer moves with it.
    statusPoller.resetBackoff();
    return (await refreshStatus(argsOrPin)).status;
  };

  const handleFrame = (frame: SyncAppControlStreamFramePayload): void => {
    if (listeners.size === 0) return;
    const current = subscriptions.get(frame.laneId);
    // Frames can land before the subscribe's own answer: the id is ours either way.
    if (!current || frame.subscriptionId !== current.id) return;
    const { subscriptionId: _subscriptionId, seq: _seq, laneId, ...screencastFrame } = frame;
    const next = { ...screencastFrame, laneId } as AppControlScreencastFrame;
    keepLatestFrame(laneId, next);
    emit({ type: "frame", laneId, frame: next } as AppControlEventPayload);
  };

  const handleEnded = (ended: SyncAppControlStreamEndedPayload): void => {
    const laneId = [...subscriptions].find(([, current]) => current.id === ended.subscriptionId)?.[0];
    if (!laneId) return;
    subscriptions.delete(laneId);
    latestFrames.delete(laneId);
    if (ended.reason === "unsubscribed" || !wantedLanes().has(laneId)) return;
    if (resubscribeTimers.has(laneId)) return;
    resubscribeTimers.set(laneId, setTimeout(() => {
      resubscribeTimers.delete(laneId);
      ensureSubscriptions();
    }, RESUBSCRIBE_DELAY_MS));
  };

  const clearResubscribeTimers = (): void => {
    for (const timer of resubscribeTimers.values()) clearTimeout(timer);
    resubscribeTimers.clear();
  };

  const startWatching = (): void => {
    statusPoller.start();
    if (!detachTransport) {
      const detachStatus = client.subscribe((status) => {
        const ready = status.state === "connected" && status.readiness === "ready";
        // The host released every subscription of the old socket.
        if (!ready) {
          subscriptions.clear();
          latestFrames.clear();
          clearResubscribeTimers();
        } else ensureSubscriptions();
      });
      const detachFrames = client.onAppControlStreamFrame(handleFrame);
      const detachEnded = client.onAppControlStreamEnded(handleEnded);
      detachTransport = () => {
        detachStatus();
        detachFrames();
        detachEnded();
      };
    }
    ensureSubscriptions();
  };

  const stopWatching = (): void => {
    statusPoller.stop();
    clearResubscribeTimers();
    detachTransport?.();
    detachTransport = null;
    for (const laneId of [...subscriptions.keys()]) dropSubscription(laneId);
  };

  infra.addDispose(() => {
    listeners.clear();
    stopWatching();
  });

  return {
    getStatus,
    onEvent: (listener) => {
      listeners.add(listener);
      startWatching();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stopWatching();
      };
    },
    holdFrames: (laneId?: string | null) => {
      const key = typeof laneId === "string" ? laneId.trim() : "";
      frameHolds.set(key, (frameHolds.get(key) ?? 0) + 1);
      ensureSubscriptions();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const remaining = (frameHolds.get(key) ?? 1) - 1;
        if (remaining > 0) frameHolds.set(key, remaining);
        else frameHolds.delete(key);
        ensureSubscriptions();
      };
    },
    supportsLiveStream: () => client.supportsAppControlStream(),
    streamSubscribe: (args) =>
      commands.call(
        "appControl.streamSubscribe",
        {
          laneId: args.laneId,
          subscriptionId: args.subscriptionId,
          ...(args.viewerLabel ? { viewerLabel: args.viewerLabel } : {}),
          ...(typeof args.maxFps === "number" ? { maxFps: args.maxFps } : {}),
        },
        mutation,
      ),
    streamUnsubscribe: (args) =>
      commands.call(
        "appControl.streamUnsubscribe",
        { subscriptionId: args.subscriptionId },
        mutation,
      ),
    onStreamFrame: (listener) => client.onAppControlStreamFrame(listener),
    onStreamEnded: (listener) => client.onAppControlStreamEnded(listener),
    // Reads the desktop panel makes while a session is connected. The web
    // client has no CDP socket, so they answer empty instead of null.
    listTargets: async () => [],
    getTrace: async (args?: unknown) => {
      const laneId = stringArg(args, "laneId");
      return { sessionId: laneId ? lastSessions.get(laneId)?.id ?? null : null, entries: [] };
    },
    // A new subscription gets the host's replay; a panel that mounts under a
    // subscription that is already live gets the newest frame it delivered.
    getLatestFrame,
    listArtifacts: async () => [],
    listDevices: async () => [],
    // Everything below needs the app's CDP socket on the host.
    getSnapshot: rejectWatchOnly,
    listDrivers: rejectWatchOnly,
    observe: rejectWatchOnly,
    screenshot: rejectWatchOnly,
    inspectPoint: rejectWatchOnly,
    selectPoint: rejectWatchOnly,
    launch: rejectWatchOnly,
    launchInTerminal: rejectWatchOnly,
    connect: rejectWatchOnly,
    stop: rejectWatchOnly,
    focusWindow: rejectWatchOnly,
    minimizeWindow: rejectWatchOnly,
    click: rejectWatchOnly,
    typeText: rejectWatchOnly,
    scroll: rejectWatchOnly,
    dispatchKey: rejectWatchOnly,
    attachToTarget: rejectWatchOnly,
    windows: rejectWatchOnly,
    switchWindow: rejectWatchOnly,
  };
}
