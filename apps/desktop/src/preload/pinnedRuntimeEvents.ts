import { IPC } from "../shared/ipc";
import type { OpenProjectBinding } from "../shared/types/core";
import type { PtyDataEvent, PtyExitEvent } from "../shared/types/sessions";
import type {
  RemoteRuntimeBufferedEvent,
  RemoteRuntimeEventCategory,
  RemoteRuntimeStreamEventsRequest,
  RemoteRuntimeStreamEventsResult,
  RuntimeEventsReleaseRequest,
  RuntimeEventsReleaseResult,
} from "../shared/types/remoteRuntime";

type IpcRendererLike = {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
};

export const REMOTE_RUNTIME_EVENT_ACTIVE_POLL_MS = 750;
export const REMOTE_RUNTIME_EVENT_IDLE_POLL_MS = 5_000;
export const REMOTE_RUNTIME_EVENT_CATCH_UP_POLL_MS = 50;
/**
 * Idle backstop for a remote pump whose listeners are all passive keepalives
 * (such as background `remoteBrowserCallHost` machines waiting for a pushed
 * `built_in_browser_remote_call`). Events still arrive immediately via main's
 * push subscription; polling only renews the 180 s subscription and catches
 * dropped pushes (9x fewer Relay RPCs than the 5 s active idle poll). Joining
 * a non-passive listener on the same pump immediately polls at the active pace.
 */
export const REMOTE_RUNTIME_EVENT_PASSIVE_KEEPALIVE_POLL_MS = 45_000;
/**
 * How often a pump on this computer's runtime polls. Its events come by push
 * (main answers a local poll with no events), so a poll only renews main's
 * subscription, whose idle expiry is 180 s, and reads the runtime's epoch.
 * When the stream ends, main says so (`IPC.runtimeEventStreamEnded`) and the
 * pump polls at once; a failed poll retries on the failure backoff. 45 s stays
 * inside the expiry even when Chromium throttles a hidden window's timers to
 * one wake a minute. At 750 ms the bound window alone made about 80 IPC calls
 * a minute at idle, each reading the window session.
 */
export const LOCAL_RUNTIME_EVENT_KEEPALIVE_POLL_MS = 45_000;
/**
 * A remote pump's idle backstop while the window is hidden. Events still come
 * at once by push (main's subscription), so a chat that finishes on another
 * machine still notifies; the poll only finds what a push lost, and renews
 * main's subscription (idle expiry 180 s). Each remote poll is a round trip to
 * that machine (through ADE Relay, a paid frame), and the 5 s idle poll ran
 * on in a hidden window until Chromium's own throttling (about one a minute
 * after five hidden minutes). Showing the window polls at once.
 */
const REMOTE_RUNTIME_EVENT_HIDDEN_IDLE_POLL_MS = 30_000;
const PINNED_RUNTIME_EVENT_FAILURE_BASE_POLL_MS = 2_000;
const PINNED_RUNTIME_EVENT_FAILURE_MAX_POLL_MS = 30_000;

export function normalizePinnedRuntimeEventEpoch(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function windowHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

function pinnedRuntimeBatchDelayMs(
  pin: OpenProjectBinding,
  batch: RemoteRuntimeStreamEventsResult,
  passiveKeepalive = false,
): number {
  if (batch.hasMore) return REMOTE_RUNTIME_EVENT_CATCH_UP_POLL_MS;
  // A remote poll can return events the push lost on the way; a local one never does.
  if (pin.kind === "local") return LOCAL_RUNTIME_EVENT_KEEPALIVE_POLL_MS;
  if (batch.events?.length) return REMOTE_RUNTIME_EVENT_ACTIVE_POLL_MS;
  if (passiveKeepalive) return REMOTE_RUNTIME_EVENT_PASSIVE_KEEPALIVE_POLL_MS;
  return windowHidden() ? REMOTE_RUNTIME_EVENT_HIDDEN_IDLE_POLL_MS : REMOTE_RUNTIME_EVENT_IDLE_POLL_MS;
}

function pinnedRuntimeFailureDelayMs(consecutiveFailures: number): number {
  return Math.min(
    PINNED_RUNTIME_EVENT_FAILURE_BASE_POLL_MS * 2 ** (consecutiveFailures - 1),
    PINNED_RUNTIME_EVENT_FAILURE_MAX_POLL_MS,
  );
}

// A pinned pump that starts mid-stream must not replay history the view has
// already rendered locally; drop anything stamped before the pump existed.
export function isPinnedRuntimeEventStale(
  startedAtMs: number,
  timestamp: string,
): boolean {
  if (startedAtMs <= 0) return false;
  const eventTime = Date.parse(timestamp);
  return Number.isFinite(eventTime) && eventTime < startedAtMs - 1_000;
}

// Returns false when the id was already delivered. The ring is capped so a
// long-lived pump cannot grow the set without bound.
export function rememberPinnedRuntimeEventId(
  seenEventIds: Set<number>,
  id: number,
): boolean {
  if (seenEventIds.has(id)) return false;
  seenEventIds.add(id);
  while (seenEventIds.size > 1_000) {
    const oldest = seenEventIds.values().next().value;
    if (typeof oldest !== "number") break;
    seenEventIds.delete(oldest);
  }
  return true;
}

type PinnedPtyEventState = {
  pin: OpenProjectBinding;
  dataCallbacks: Set<(payload: PtyDataEvent) => void>;
  exitCallbacks: Set<(payload: PtyExitEvent) => void>;
  dataSubscriptionsConfigured: boolean;
  subscribedPtyDataIds: Set<string>;
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: boolean;
  cursor: number;
  eventEpoch: string | null;
  replaySuppressed: boolean;
  startedAtMs: number;
  consecutiveFailures: number;
  seenEventIds: Set<number>;
  // Bumped every time an epoch change rewinds the cursor. A poll that was in
  // flight across the rewind must discard its result instead of restoring the
  // pre-rewind cursor, which would silently cancel the replay-from-zero.
  epochGeneration: number;
  /** A stream-ended notice came while a poll was in flight: poll again when it is done. */
  repollWhenDone: boolean;
  /** The machine is offline: no poll runs until it is back (see `resumePinnedRuntimeEventPumps`). */
  parked: boolean;
  cancelled: boolean;
};

type PinnedRuntimeEventPumpOptions = {
  pin: OpenProjectBinding;
  /** Used only in the polling-failure warning. */
  label: string;
  /**
   * Initial value, and the value restored when an epoch change rewinds.
   * Listeners share a pump only when they agree on it: `false` replays a
   * restarted buffer from cursor 0, `true` re-anchors to the live head.
   */
  suppressReplay: boolean;
  dispatch: (event: RemoteRuntimeBufferedEvent) => void;
  /** The stream may have dropped events: a gap, an epoch change, or the first good poll after a failure or a park. */
  onResync?: () => void;
  /**
   * Background listener waiting on push-delivered events (for example
   * `remoteBrowserCallHost`). When every listener on a remote pump is passive,
   * the idle poll backstop slows to `REMOTE_RUNTIME_EVENT_PASSIVE_KEEPALIVE_POLL_MS`.
   */
  passiveKeepalive?: boolean;
};

type PinnedRuntimeEventListener = Pick<
  PinnedRuntimeEventPumpOptions,
  "label" | "dispatch" | "onResync" | "passiveKeepalive"
>;

/**
 * One generic pump: one cursor, one main-side subscription and one push
 * handler for every listener of one (copy, replay mode). Generic listeners
 * read every category, so the subscription is the copy's uncategorized one.
 */
type PinnedRuntimeEventPumpState = {
  key: string;
  pin: OpenProjectBinding;
  suppressReplay: boolean;
  listeners: Set<PinnedRuntimeEventListener>;
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: boolean;
  repollWhenDone: boolean;
  cursor: number;
  eventEpoch: string | null;
  replaySuppressed: boolean;
  consecutiveFailures: number;
  /** Set by a park; the first good poll after it tells the listeners to resync. */
  resyncOnNextPoll: boolean;
  // An event can arrive twice: pushed, then again in the next poll's batch.
  seenEventIds: Set<number>;
  parked: boolean;
  cancelled: boolean;
  onPush: (eventEpoch: unknown, event: RemoteRuntimeBufferedEvent) => void;
};

type PinnedRuntimeEventsDeps = {
  ipcRenderer: IpcRendererLike;
  /** Unwraps a `{ type, event }` runtime payload; shared with the active pump. */
  toWrappedEvent: <T>(payload: unknown, type: string) => T | null;
  /**
   * Pushes the union of the active binding's PTY id filter and every pinned
   * pump's filter to main. Preload owns the active half, so it owns the call.
   * With a key, it resolves once that machine sends the output of the
   * terminals in the list.
   */
  syncPtyDataSubscriptions: (settleBindingKey?: string | null) => Promise<void>;
  /** True once the active path opted into main-side PTY id filtering. */
  isPtyDataFilteringConfigured: () => boolean;
  /**
   * True while the remote machine cannot answer: the person disconnected it,
   * or its link dropped and ADE waits for it to come back. A pump on such a
   * machine parks instead of polling. Preload calls
   * `resumePinnedRuntimeEventPumps` when the machine is back.
   */
  isRemoteTargetOffline: (targetId: string) => Promise<boolean>;
  /**
   * True while the window's active pump still reads `pin`'s uncategorized
   * stream. Main keys that subscription by binding and category alone, so the
   * active pump and a pinned pump on the bound copy share it, and only the
   * pinned side holds a ref here. Releasing it under a live active pump cut
   * off the window's pushes until the active pump polled again (45 s on this
   * computer): a new chat's first words came about 20 s late.
   */
  activePumpKeepsSubscription: (pin: OpenProjectBinding) => boolean;
};

/**
 * The pinned runtime event subsystem: every event pump that reads a binding the
 * window is *not* bound to. Two pumps live here, each shared by all listeners
 * of one copy: the PTY pump, and the generic pump (one per copy and replay
 * mode). The helpers they share with the active-binding pump in
 * preload.ts live here too.
 */
export function createPinnedRuntimeEvents(deps: PinnedRuntimeEventsDeps) {
  const { ipcRenderer, toWrappedEvent } = deps;

  // The active-binding event pump intentionally has one mutable cursor. Foreign
  // PTYs cannot share it: switching the window binding would reset their cursor,
  // while polling two machines through it would cross-contaminate epoch/dedup
  // state. Each explicit binding therefore owns one lazy, shared PTY pump.
  const pinnedPtyEventStates = new Map<string, PinnedPtyEventState>();

  // Main pushes every event of a binding a pump subscribed to as it happens;
  // polling alone would leave an idle pinned view up to 5s behind.
  const pinnedPumpPushHandlers = new Map<
    string,
    Set<(eventEpoch: unknown, event: RemoteRuntimeBufferedEvent) => void>
  >();

  // Main keys one subscription per (sender, binding, category), so several pumps
  // on the same binding and category share one. Release it only when the last of
  // them goes away, otherwise one teardown would silence its siblings.
  const pinnedSubscriptionRefs = new Map<string, number>();

  const subscriptionRefKey = (
    pin: OpenProjectBinding,
    category?: RemoteRuntimeEventCategory,
  ): string => `${pin.key}:${category ?? "*"}`;

  // Main derives the same request key from this descriptor that it derived when
  // the pump subscribed, so the renderer never has to guess the key itself.
  const sendRuntimeEventRelease = (
    pin: OpenProjectBinding,
    category?: RemoteRuntimeEventCategory,
  ): void => {
    const request: RuntimeEventsReleaseRequest = pin.kind === "remote"
      ? { id: pin.targetId, projectId: pin.projectId, ...(category ? { category } : {}) }
      : { rootPath: pin.rootPath, ...(category ? { category } : {}) };
    const release = ipcRenderer.invoke(
      IPC.runtimeEventsRelease,
      request,
    ) as Promise<RuntimeEventsReleaseResult>;
    void release.catch(() => {
      // Idle expiry is the backstop when the release cannot be delivered.
    });
  };

  const retainRuntimeEventSubscription = (
    pin: OpenProjectBinding,
    category?: RemoteRuntimeEventCategory,
  ): void => {
    const key = subscriptionRefKey(pin, category);
    pinnedSubscriptionRefs.set(key, (pinnedSubscriptionRefs.get(key) ?? 0) + 1);
  };

  const releaseRuntimeEventSubscription = (
    pin: OpenProjectBinding,
    category?: RemoteRuntimeEventCategory,
  ): void => {
    const key = subscriptionRefKey(pin, category);
    const remaining = (pinnedSubscriptionRefs.get(key) ?? 0) - 1;
    if (remaining > 0) {
      pinnedSubscriptionRefs.set(key, remaining);
      return;
    }
    pinnedSubscriptionRefs.delete(key);
    if (!category && deps.activePumpKeepsSubscription(pin)) return;
    sendRuntimeEventRelease(pin, category);
  };

  // The active pump never retains a subscription, so it must not release one a
  // pinned pump on the same binding is still reading.
  const releaseRuntimeEventSubscriptionIfUnpinned = (
    binding: OpenProjectBinding,
    category?: RemoteRuntimeEventCategory,
  ): void => {
    if (pinnedSubscriptionRefs.has(subscriptionRefKey(binding, category))) return;
    sendRuntimeEventRelease(binding, category);
  };

  // Every pinned pump reaches its runtime the same way: the channel and argument
  // shape follow from the binding kind alone, never from what is being polled.
  const invokePinnedRuntimeStreamEvents = (
    pin: OpenProjectBinding,
    request: RemoteRuntimeStreamEventsRequest,
  ): Promise<RemoteRuntimeStreamEventsResult> =>
    ipcRenderer.invoke(
      pin.kind === "remote"
        ? IPC.remoteRuntimeStreamEvents
        : IPC.localRuntimeStreamEvents,
      pin.kind === "remote"
        ? { id: pin.targetId, projectId: pin.projectId, projectRootPath: pin.rootPath || null, request }
        : { rootPath: pin.rootPath, request },
    ) as Promise<RemoteRuntimeStreamEventsResult>;

  // One generic pump per (copy, replay mode). Each used to be per
  // listener: a Work page with a chat on another machine ran about 25 pumps on
  // that machine, each with its own poll, so the idle backstop alone cost
  // about 300 IPC calls a minute. Now every listener of one key shares one
  // cursor, one poll loop, one push handler and one main-side subscription.
  const pinnedRuntimeEventPumps = new Map<string, PinnedRuntimeEventPumpState>();

  const pinnedRuntimeEventPumpKey = (
    pin: OpenProjectBinding,
    suppressReplay: boolean,
  ): string => `${subscriptionRefKey(pin)}:${suppressReplay ? "live" : "replay"}`;

  const deliverPinnedRuntimeEvent = (
    state: PinnedRuntimeEventPumpState,
    event: RemoteRuntimeBufferedEvent,
  ): void => {
    if (!rememberPinnedRuntimeEventId(state.seenEventIds, event.id)) return;
    for (const listener of [...state.listeners]) {
      try {
        listener.dispatch(event);
      } catch (error) {
        console.error(`preload pinned ${listener.label} listener failed`, error);
      }
    }
  };

  const resyncPinnedRuntimeEventListeners = (state: PinnedRuntimeEventPumpState): void => {
    for (const listener of [...state.listeners]) {
      try {
        listener.onResync?.();
      } catch (error) {
        console.error(`preload pinned ${listener.label} resync failed`, error);
      }
    }
  };

  const isPassiveKeepalivePump = (state: PinnedRuntimeEventPumpState): boolean => {
    if (state.listeners.size === 0) return false;
    for (const listener of state.listeners) {
      if (!listener.passiveKeepalive) return false;
    }
    return true;
  };

  const pollPinnedRuntimeEventsNow = (state: PinnedRuntimeEventPumpState): void => {
    if (state.cancelled || state.parked) return;
    if (state.inFlight) {
      state.repollWhenDone = true;
      return;
    }
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
    void pollPinnedRuntimeEvents(state);
  };

  // Cursor/epoch/replay/backoff state machine of one shared generic pump.
  async function pollPinnedRuntimeEvents(state: PinnedRuntimeEventPumpState): Promise<void> {
    state.inFlight = true;
    let delay: number | null = REMOTE_RUNTIME_EVENT_IDLE_POLL_MS;
    try {
      const { pin } = state;
      if (pin.kind === "remote" && await deps.isRemoteTargetOffline(pin.targetId)) {
        // Parked, not failed: no poll can reach the machine. The resume when
        // it is back polls at once and tells the listeners to resync.
        if (!state.cancelled) {
          state.parked = true;
          state.resyncOnNextPoll = true;
        }
        delay = null;
        return;
      }
      if (state.cancelled) return;
      const request = {
        cursor: state.cursor,
        limit: 200,
        ...(state.replaySuppressed && state.cursor === 0 ? { replay: false } : {}),
      } satisfies RemoteRuntimeStreamEventsRequest;
      const batch = await invokePinnedRuntimeStreamEvents(pin, request);
      if (state.cancelled) return;
      const recovered = state.consecutiveFailures > 0 || state.resyncOnNextPoll;
      state.consecutiveFailures = 0;
      state.resyncOnNextPoll = false;
      const batchEpoch = normalizePinnedRuntimeEventEpoch(batch.eventEpoch);
      const epochChanged = batchEpoch
        ? state.eventEpoch
          ? batchEpoch !== state.eventEpoch
          : state.cursor > 0
        : false;
      if (batchEpoch) state.eventEpoch = batchEpoch;
      if (epochChanged) {
        // The runtime restarted its buffer. What happens next is driven by
        // the pump's `suppressReplay`, restored here: `false` (the chat pump
        // on a local pin) replays the new epoch from cursor 0; `true` (remote
        // chat pins, and the generic pump on every pin) sends
        // `{ cursor: 0, replay: false }`, which re-anchors to the live head
        // without replaying the pre-restart transcript.
        state.cursor = 0;
        state.replaySuppressed = state.suppressReplay;
        state.seenEventIds.clear();
        delay = 0;
      } else {
        state.cursor = Number.isFinite(batch.nextCursor)
          ? Math.max(0, Math.floor(batch.nextCursor))
          : state.cursor;
        if (request.replay === false) state.replaySuppressed = false;
        for (const event of batch.events ?? []) deliverPinnedRuntimeEvent(state, event);
        delay = pinnedRuntimeBatchDelayMs(pin, batch, isPassiveKeepalivePump(state));
      }
      if (epochChanged || batch.gap === true || recovered) resyncPinnedRuntimeEventListeners(state);
    } catch (error) {
      if (!state.cancelled) {
        const labels = [...new Set([...state.listeners].map((listener) => listener.label))].join(", ");
        console.warn(`ADE pinned ${labels} event polling failed`, error);
      }
      state.consecutiveFailures = Math.min(state.consecutiveFailures + 1, 5);
      delay = pinnedRuntimeFailureDelayMs(state.consecutiveFailures);
    } finally {
      state.inFlight = false;
      if (state.repollWhenDone) {
        state.repollWhenDone = false;
        if (delay != null) delay = 0;
      }
      if (!state.cancelled && delay != null) {
        state.timer = setTimeout(() => {
          state.timer = null;
          void pollPinnedRuntimeEvents(state);
        }, delay);
      }
    }
  }

  const createPinnedRuntimeEventPumpState = (
    key: string,
    pin: OpenProjectBinding,
    suppressReplay: boolean,
  ): PinnedRuntimeEventPumpState => {
    const state: PinnedRuntimeEventPumpState = {
      key,
      pin,
      suppressReplay,
      listeners: new Set(),
      timer: null,
      inFlight: false,
      repollWhenDone: false,
      cursor: 0,
      eventEpoch: null,
      replaySuppressed: suppressReplay,
      consecutiveFailures: 0,
      resyncOnNextPoll: false,
      seenEventIds: new Set(),
      parked: false,
      cancelled: false,
      // A push from a restarted runtime (new epoch) is not dispatched: the
      // poll re-anchors the cursor first, as it does for a polled epoch change.
      onPush: (pushEpoch, event) => {
        if (state.cancelled) return;
        const epoch = normalizePinnedRuntimeEventEpoch(pushEpoch);
        if (epoch && state.eventEpoch && epoch !== state.eventEpoch) {
          pollPinnedRuntimeEventsNow(state);
          return;
        }
        deliverPinnedRuntimeEvent(state, event);
      },
    };
    return state;
  };

  const stopPinnedRuntimeEventPump = (state: PinnedRuntimeEventPumpState): void => {
    state.cancelled = true;
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
    state.seenEventIds.clear();
    pinnedRuntimeEventPumps.delete(state.key);
    const pushHandlers = pinnedPumpPushHandlers.get(state.pin.key);
    pushHandlers?.delete(state.onPush);
    if (pushHandlers && pushHandlers.size === 0) pinnedPumpPushHandlers.delete(state.pin.key);
    // Kept while the active pump still reads the same binding: main's
    // subscription is shared (see `activePumpKeepsSubscription`).
    releaseRuntimeEventSubscription(state.pin);
  };

  /**
   * Adds one listener to the copy's shared generic pump, and starts the pump
   * for the first one. A listener that joins a running pump hears events from
   * the pump's cursor on, not the history before it joined. The returned
   * function removes the listener; the last one stops the pump and releases
   * main's subscription.
   */
  const startPinnedRuntimeEventPump = ({
    pin,
    label,
    suppressReplay,
    dispatch,
    onResync,
    passiveKeepalive,
  }: PinnedRuntimeEventPumpOptions): (() => void) => {
    const key = pinnedRuntimeEventPumpKey(pin, suppressReplay);
    let state = pinnedRuntimeEventPumps.get(key);
    const startsPump = !state;
    if (!state) {
      state = createPinnedRuntimeEventPumpState(key, pin, suppressReplay);
      pinnedRuntimeEventPumps.set(key, state);
      retainRuntimeEventSubscription(pin);
      const pushHandlers = pinnedPumpPushHandlers.get(pin.key) ?? new Set();
      pushHandlers.add(state.onPush);
      pinnedPumpPushHandlers.set(pin.key, pushHandlers);
    }
    const pump = state;
    const wasPassive = !startsPump && isPassiveKeepalivePump(pump);
    const listener: PinnedRuntimeEventListener = {
      label,
      dispatch,
      ...(onResync ? { onResync } : {}),
      ...(passiveKeepalive ? { passiveKeepalive: true } : {}),
    };
    pump.listeners.add(listener);
    if (startsPump) {
      void pollPinnedRuntimeEvents(pump);
    } else if (wasPassive && !listener.passiveKeepalive) {
      // An interactive listener joined a passive keepalive pump: poll at once
      // so it does not wait up to REMOTE_RUNTIME_EVENT_PASSIVE_KEEPALIVE_POLL_MS.
      pollPinnedRuntimeEventsNow(pump);
    }
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      pump.listeners.delete(listener);
      if (pump.listeners.size === 0 && !pump.cancelled) stopPinnedRuntimeEventPump(pump);
    };
  };

  const hasPinnedPtyEventListeners = (state: PinnedPtyEventState): boolean =>
    state.dataCallbacks.size > 0 || state.exitCallbacks.size > 0;

  const canPollPinnedPtyEvents = (state: PinnedPtyEventState): boolean =>
    !state.parked &&
    hasPinnedPtyEventListeners(state) &&
    (state.dataCallbacks.size === 0 ||
      state.dataSubscriptionsConfigured ||
      !deps.isPtyDataFilteringConfigured());

  const createPinnedPtyEventState = (
    pin: OpenProjectBinding,
  ): PinnedPtyEventState => ({
    pin,
    dataCallbacks: new Set(),
    exitCallbacks: new Set(),
    dataSubscriptionsConfigured: false,
    subscribedPtyDataIds: new Set(),
    timer: null,
    inFlight: false,
    cursor: 0,
    eventEpoch: null,
    replaySuppressed: pin.kind === "remote",
    startedAtMs: pin.kind === "local" ? Date.now() : 0,
    consecutiveFailures: 0,
    seenEventIds: new Set(),
    epochGeneration: 0,
    repollWhenDone: false,
    parked: false,
    cancelled: false,
  });

  const getOrCreatePinnedPtyEventState = (
    pin: OpenProjectBinding,
  ): PinnedPtyEventState => {
    const existing = pinnedPtyEventStates.get(pin.key);
    if (existing) return existing;
    const state = createPinnedPtyEventState(pin);
    pinnedPtyEventStates.set(pin.key, state);
    retainRuntimeEventSubscription(pin, "pty");
    return state;
  };

  const collectPinnedPtyDataSubscriptionIds = (): string[] => {
    const ids: string[] = [];
    for (const state of pinnedPtyEventStates.values()) {
      if (!state.dataSubscriptionsConfigured) continue;
      for (const ptyId of state.subscribedPtyDataIds) ids.push(ptyId);
    }
    return ids;
  };

  const setPinnedPtyDataSubscriptions = async (
    pin: OpenProjectBinding,
    ptyIds: Set<string>,
  ): Promise<void> => {
    const state = getOrCreatePinnedPtyEventState(pin);
    // Update before any await so a view that subscribes first cannot lose the
    // first live chunk to the previous filter while the IPC call is in flight.
    state.dataSubscriptionsConfigured = true;
    state.subscribedPtyDataIds = ptyIds;
    await deps.syncPtyDataSubscriptions(pin.kind === "remote" ? pin.key : null);
    ensurePinnedPtyEventPump(state);
    releasePinnedPtyEventStateIfUnused(state);
  };

  /** Changes the filter of a pump that is already open; never opens one. */
  const updateOpenPinnedPtyDataSubscriptions = (
    pin: OpenProjectBinding,
    ptyIds: Set<string>,
  ): void => {
    const state = pinnedPtyEventStates.get(pin.key);
    if (!state || state.cancelled) return;
    state.dataSubscriptionsConfigured = true;
    state.subscribedPtyDataIds = new Set(ptyIds);
  };

  const resetPinnedPtyEventDedup = (state: PinnedPtyEventState): void => {
    state.seenEventIds.clear();
  };

  const updatePinnedPtyEventEpoch = (
    state: PinnedPtyEventState,
    value: unknown,
  ): boolean => {
    const eventEpoch = normalizePinnedRuntimeEventEpoch(value);
    if (!eventEpoch) return false;
    const epochChanged = state.eventEpoch
      ? eventEpoch !== state.eventEpoch
      : state.cursor > 0 || state.seenEventIds.size > 0;
    state.eventEpoch = eventEpoch;
    if (!epochChanged) return false;
    state.cursor = 0;
    state.epochGeneration += 1;
    state.replaySuppressed = state.pin.kind === "remote";
    resetPinnedPtyEventDedup(state);
    return true;
  };

  const dispatchPinnedPtyRuntimeEvent = (
    state: PinnedPtyEventState,
    event: RemoteRuntimeBufferedEvent,
  ): void => {
    if (state.cancelled) return;
    const ptyDataEvent = toWrappedEvent<PtyDataEvent>(event.payload, "pty_data");
    const ptyExitEvent = toWrappedEvent<PtyExitEvent>(event.payload, "pty_exit");
    if (!ptyDataEvent && !ptyExitEvent) return;
    if (isPinnedRuntimeEventStale(state.startedAtMs, event.timestamp)) return;
    if (!rememberPinnedRuntimeEventId(state.seenEventIds, event.id)) return;
    state.cursor = Math.max(state.cursor, event.id);

    if (
      ptyDataEvent &&
      (!state.dataSubscriptionsConfigured ||
        state.subscribedPtyDataIds.has(ptyDataEvent.ptyId))
    ) {
      for (const cb of [...state.dataCallbacks]) {
        try {
          cb(ptyDataEvent);
        } catch (error) {
          console.error("preload pinned pty data listener failed", error);
        }
      }
    }

    if (ptyExitEvent) {
      for (const cb of [...state.exitCallbacks]) {
        try {
          cb(ptyExitEvent);
        } catch (error) {
          console.error("preload pinned pty exit listener failed", error);
        }
      }
    }
  };

  function ensurePinnedPtyEventPump(state: PinnedPtyEventState): void {
    if (state.cancelled || !canPollPinnedPtyEvents(state)) return;
    if (state.timer || state.inFlight) return;
    state.timer = setTimeout(() => {
      state.timer = null;
      void pollPinnedPtyEvents(state);
    }, 0);
  }

  function schedulePinnedPtyEventPoll(
    state: PinnedPtyEventState,
    delayMs: number,
  ): void {
    if (state.cancelled || !canPollPinnedPtyEvents(state)) return;
    if (state.timer || state.inFlight) return;
    state.timer = setTimeout(() => {
      state.timer = null;
      void pollPinnedPtyEvents(state);
    }, delayMs);
  }

  // Preempts whatever idle delay is pending. An in-flight poll needs no help: it
  // already re-polls at once when it notices the epoch generation moved.
  const repollPinnedPtyEventsNow = (state: PinnedPtyEventState): void => {
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    schedulePinnedPtyEventPoll(state, 0);
  };

  async function pollPinnedPtyEvents(state: PinnedPtyEventState): Promise<void> {
    if (
      state.cancelled ||
      state.inFlight ||
      !canPollPinnedPtyEvents(state)
    ) {
      return;
    }
    state.inFlight = true;
    let nextDelayMs: number | null = null;
    const pollEpochGeneration = state.epochGeneration;
    try {
      if (state.pin.kind === "remote" && await deps.isRemoteTargetOffline(state.pin.targetId)) {
        // Parked, as the generic pump parks; the resume polls from the cursor.
        if (!state.cancelled) state.parked = true;
        return;
      }
      if (state.cancelled) return;
      const request = {
        cursor: state.cursor,
        limit: 200,
        category: "pty",
        ...(state.replaySuppressed && state.cursor === 0
          ? { replay: false }
          : {}),
      } satisfies RemoteRuntimeStreamEventsRequest;
      const pin = state.pin;
      const batch = await invokePinnedRuntimeStreamEvents(pin, request);
      if (state.cancelled || pinnedPtyEventStates.get(pin.key) !== state) return;
      state.consecutiveFailures = 0;
      if (state.epochGeneration !== pollEpochGeneration) {
        // A push notification rewound the cursor while this poll was in flight.
        // The batch (and its epoch stamp) predates the rewind, so applying either
        // would restore the stale cursor and drop the replay. Re-poll from zero.
        nextDelayMs = 0;
        return;
      }
      const resetForEpochChange = updatePinnedPtyEventEpoch(
        state,
        batch.eventEpoch,
      );
      if (resetForEpochChange) {
        nextDelayMs = 0;
      } else {
        state.cursor = Number.isFinite(batch.nextCursor)
          ? Math.max(state.cursor, 0, Math.floor(batch.nextCursor))
          : state.cursor;
        if (request.replay === false) state.replaySuppressed = false;
        if (batch.gap === true) resetPinnedPtyEventDedup(state);
        for (const event of batch.events ?? []) {
          dispatchPinnedPtyRuntimeEvent(state, event);
        }
        nextDelayMs = pinnedRuntimeBatchDelayMs(pin, batch);
      }
    } catch (error) {
      if (!state.cancelled) {
        console.warn("ADE pinned PTY event polling failed", error);
        state.consecutiveFailures = Math.min(state.consecutiveFailures + 1, 5);
        nextDelayMs = pinnedRuntimeFailureDelayMs(state.consecutiveFailures);
      }
    } finally {
      state.inFlight = false;
      if (state.repollWhenDone) {
        state.repollWhenDone = false;
        if (nextDelayMs != null) nextDelayMs = 0;
      }
      if (nextDelayMs != null) {
        schedulePinnedPtyEventPoll(state, nextDelayMs);
      }
    }
  }

  const releasePinnedPtyEventStateIfUnused = (
    state: PinnedPtyEventState,
  ): void => {
    if (state.cancelled || hasPinnedPtyEventListeners(state)) return;
    state.cancelled = true;
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
    state.seenEventIds.clear();
    state.subscribedPtyDataIds.clear();
    pinnedPtyEventStates.delete(state.pin.key);
    // Main keeps streaming this binding until idle expiry otherwise, and the
    // events would only be discarded by a preload that no longer has listeners.
    releaseRuntimeEventSubscription(state.pin, "pty");
    if (state.dataSubscriptionsConfigured) {
      // Main owns one sender-wide PTY filter, so remove this pin's ids from the
      // union as soon as its final listener leaves. Teardown stays synchronous.
      void deps.syncPtyDataSubscriptions().catch((error) => {
        console.warn("ADE pinned PTY subscription cleanup failed", error);
      });
    }
  };

  const subscribePinnedPtyDataEvents = (
    pin: OpenProjectBinding,
    cb: (payload: PtyDataEvent) => void,
  ): (() => void) => {
    const state = getOrCreatePinnedPtyEventState(pin);
    if (!hasPinnedPtyEventListeners(state)) {
      state.startedAtMs = pin.kind === "local" ? Date.now() : 0;
    }
    state.dataCallbacks.add(cb);
    ensurePinnedPtyEventPump(state);
    return () => {
      state.dataCallbacks.delete(cb);
      releasePinnedPtyEventStateIfUnused(state);
    };
  };

  const subscribePinnedPtyExitEvents = (
    pin: OpenProjectBinding,
    cb: (payload: PtyExitEvent) => void,
  ): (() => void) => {
    const state = getOrCreatePinnedPtyEventState(pin);
    if (!hasPinnedPtyEventListeners(state)) {
      state.startedAtMs = pin.kind === "local" ? Date.now() : 0;
    }
    state.exitCallbacks.add(cb);
    ensurePinnedPtyEventPump(state);
    return () => {
      state.exitCallbacks.delete(cb);
      releasePinnedPtyEventStateIfUnused(state);
    };
  };

  /**
   * Push delivery for the shared PTY pump. A pushed event that carries a *new*
   * epoch must not be dispatched: `updatePinnedPtyEventEpoch` rewinds the cursor
   * to 0. Local pins then replay the restarted buffer; remote pins re-issue
   * `{ cursor: 0, replay: false }` so the server re-anchors them to the live head.
   * Dispatching the announcing push would advance the cursor before either path
   * can establish its intended post-restart position.
   */
  const handlePinnedPtyRuntimeEventNotification = (
    bindingKey: string,
    eventEpoch: unknown,
    event: RemoteRuntimeBufferedEvent,
  ): void => {
    const state = pinnedPtyEventStates.get(bindingKey);
    if (!state || !hasPinnedPtyEventListeners(state)) return;
    if (updatePinnedPtyEventEpoch(state, eventEpoch)) {
      repollPinnedPtyEventsNow(state);
      return;
    }
    dispatchPinnedPtyRuntimeEvent(state, event);
  };

  /**
   * The machine `targetId` can answer again: every parked pump on it polls at
   * once, from its cursor. The runtime's own epoch and gap checks then decide
   * between a catch-up and a re-anchor, as after any failed poll.
   */
  const resumePinnedRuntimeEventPumps = (targetId: string): void => {
    for (const state of [...pinnedRuntimeEventPumps.values()]) {
      if (!state.parked || state.pin.kind !== "remote" || state.pin.targetId !== targetId) continue;
      state.parked = false;
      pollPinnedRuntimeEventsNow(state);
    }
    for (const state of [...pinnedPtyEventStates.values()]) {
      if (!state.parked || state.pin.kind !== "remote" || state.pin.targetId !== targetId) continue;
      state.parked = false;
      repollPinnedPtyEventsNow(state);
    }
  };

  /** Push delivery for every shared generic pump on the binding. */
  const handlePinnedRuntimeEventNotification = (
    bindingKey: string,
    eventEpoch: unknown,
    event: RemoteRuntimeBufferedEvent,
  ): void => {
    const handlers = pinnedPumpPushHandlers.get(bindingKey);
    if (!handlers?.size) return;
    for (const handler of [...handlers]) {
      try {
        handler(eventEpoch, event);
      } catch (error) {
        console.error("preload pinned runtime event listener failed", error);
      }
    }
  };

  /**
   * Main says a stream of `bindingKey` ended by itself: every pump on that
   * copy polls now, which subscribes again. A local pump otherwise waits for
   * its keep-alive (`LOCAL_RUNTIME_EVENT_KEEPALIVE_POLL_MS`).
   */
  const handlePinnedRuntimeStreamEnded = (bindingKey: string): void => {
    for (const state of [...pinnedRuntimeEventPumps.values()]) {
      if (state.pin.key === bindingKey) pollPinnedRuntimeEventsNow(state);
    }
    const ptyState = pinnedPtyEventStates.get(bindingKey);
    if (!ptyState || ptyState.cancelled || ptyState.parked || !hasPinnedPtyEventListeners(ptyState)) return;
    if (ptyState.inFlight) {
      ptyState.repollWhenDone = true;
      return;
    }
    repollPinnedPtyEventsNow(ptyState);
  };

  // A remote pump idles at REMOTE_RUNTIME_EVENT_HIDDEN_IDLE_POLL_MS while the
  // window is hidden; shown again, each one polls at once instead of finishing
  // that wait. No timer of its own: one listener, called on a visibility change.
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      for (const state of [...pinnedRuntimeEventPumps.values()]) {
        if (state.pin.kind === "remote") pollPinnedRuntimeEventsNow(state);
      }
      for (const ptyState of [...pinnedPtyEventStates.values()]) {
        if (ptyState.pin.kind !== "remote" || ptyState.cancelled || ptyState.parked || !hasPinnedPtyEventListeners(ptyState)) continue;
        if (ptyState.inFlight) ptyState.repollWhenDone = true;
        else repollPinnedPtyEventsNow(ptyState);
      }
    });
  }

  return {
    startPinnedRuntimeEventPump,
    handlePinnedRuntimeEventNotification,
    handlePinnedRuntimeStreamEnded,
    collectPinnedPtyDataSubscriptionIds,
    setPinnedPtyDataSubscriptions,
    updateOpenPinnedPtyDataSubscriptions,
    subscribePinnedPtyDataEvents,
    subscribePinnedPtyExitEvents,
    handlePinnedPtyRuntimeEventNotification,
    releaseRuntimeEventSubscriptionIfUnpinned,
    resumePinnedRuntimeEventPumps,
  };
}
