import type { WebContents } from "electron";

export type RuntimeEventWindowSubscription = {
  sender: WebContents;
  bindingKey: string;
  requestKey: string;
  /** Owned by the registry: attached only via `attachRuntimeEventSubscriptionCleanup`. */
  readonly cleanup: (() => void) | null;
  lastRequestedAtMs: number;
  /**
   * The runtime's event epoch, from the subscribe answer and then from each
   * pushed event. Pumps that share this subscription read it on every poll,
   * so each one sees a restarted runtime, not only the one that subscribed.
   */
  eventEpoch: string | null;
};

type RuntimeEventWindowSubscriptionInput = Omit<
  RuntimeEventWindowSubscription,
  "lastRequestedAtMs" | "eventEpoch"
>;

// A renderer runs several independent event pumps at once (the active binding
// pump, one pinned PTY pump per foreign lane, one pinned chat pump), each with
// its own category/replay shape. They must each hold their own subscription, so
// subscriptions are keyed by (sender, requestKey) rather than by sender alone.
//
// Keying by sender alone used to double as garbage collection: a pump with a
// different requestKey tore the previous one down. Independent subscriptions
// remove that, so a stale (sender, requestKey) is reclaimed by idle expiry.
// Every live pump refreshes its subscription on each poll (750ms..5s normally,
// 30s at the slowest failure backoff).
//
// The bound is set by the slowest *real* refresh, not by the fastest. A
// background window's `setTimeout` pump is throttled by Chromium to roughly one
// wake per minute, so a 60s expiry raced its own renewal: the window lost its
// event feed — the usage meter among them — and only got it back when it came
// to the foreground. Three minutes clears a once-a-minute pump with room for a
// missed wake, and still reclaims a dead (sender, requestKey) promptly.
const RUNTIME_EVENT_SUBSCRIPTION_IDLE_MS = 180_000;
const RUNTIME_EVENT_SUBSCRIPTION_SWEEP_MS = 60_000;

export function createRuntimeEventSubscriptionRegistry() {
  const subscriptions = new Map<
    number,
    Map<string, RuntimeEventWindowSubscription>
  >();
  const watchedSenders = new Set<number>();
  let sweepTimer: ReturnType<typeof setInterval> | null = null;

  function getRuntimeEventSubscription(
    senderId: number,
    requestKey: string,
  ): RuntimeEventWindowSubscription | null {
    return subscriptions.get(senderId)?.get(requestKey) ?? null;
  }

  function disposeRuntimeEventSubscription(
    subscription: RuntimeEventWindowSubscription,
  ): void {
    try {
      subscription.cleanup?.();
    } catch {
      // Best-effort subscription cleanup.
    }
  }

  function stopRuntimeEventSubscriptionSweeper(): void {
    if (!sweepTimer) return;
    clearInterval(sweepTimer);
    sweepTimer = null;
  }

  // The one way a subscription leaves the registry. Every caller — renderer
  // release, ended callback, remote disconnect, sender death, and idle sweep —
  // goes through it so disposal and registry pruning cannot drift apart.
  function removeRuntimeEventSubscription(
    senderId: number,
    requestKey: string,
    expected?: RuntimeEventWindowSubscription,
  ): boolean {
    const bySender = subscriptions.get(senderId);
    const subscription = bySender?.get(requestKey);
    if (!bySender || !subscription) return false;
    if (expected && subscription !== expected) return false;
    bySender.delete(requestKey);
    if (bySender.size === 0) subscriptions.delete(senderId);
    if (subscriptions.size === 0) stopRuntimeEventSubscriptionSweeper();
    disposeRuntimeEventSubscription(subscription);
    return true;
  }

  function cleanupRuntimeEventSubscriptions(
    senderId: number,
    predicate?: (subscription: RuntimeEventWindowSubscription) => boolean,
  ): number {
    const bySender = subscriptions.get(senderId);
    if (!bySender) return 0;
    let released = 0;
    for (const [requestKey, subscription] of [...bySender]) {
      if (predicate && !predicate(subscription)) continue;
      if (removeRuntimeEventSubscription(senderId, requestKey, subscription)) {
        released += 1;
      }
    }
    return released;
  }

  function sweepRuntimeEventSubscriptions(): void {
    const now = Date.now();
    for (const [senderId, bySender] of [...subscriptions]) {
      for (const [requestKey, subscription] of [...bySender]) {
        const expired =
          subscription.sender.isDestroyed() ||
          now - subscription.lastRequestedAtMs >=
            RUNTIME_EVENT_SUBSCRIPTION_IDLE_MS;
        if (expired) {
          removeRuntimeEventSubscription(senderId, requestKey, subscription);
        }
      }
    }
  }

  function startRuntimeEventSubscriptionSweeper(): void {
    if (sweepTimer) return;
    sweepTimer = setInterval(
      sweepRuntimeEventSubscriptions,
      RUNTIME_EVENT_SUBSCRIPTION_SWEEP_MS,
    );
    sweepTimer.unref?.();
  }

  function watchRuntimeEventSender(sender: WebContents): void {
    // Read the id now: on "destroyed" the WebContents is gone, and reading
    // `sender.id` there throws "Object has been destroyed" in the main process.
    const senderId = sender.id;
    if (watchedSenders.has(senderId)) return;
    watchedSenders.add(senderId);
    sender.once("destroyed", () => {
      watchedSenders.delete(senderId);
      cleanupRuntimeEventSubscriptions(senderId);
    });
  }

  function addRuntimeEventSubscription(
    input: RuntimeEventWindowSubscriptionInput,
  ): RuntimeEventWindowSubscription {
    watchRuntimeEventSender(input.sender);
    const subscription: RuntimeEventWindowSubscription = {
      ...input,
      lastRequestedAtMs: Date.now(),
      eventEpoch: null,
    };
    const bySender = subscriptions.get(input.sender.id) ??
      new Map<string, RuntimeEventWindowSubscription>();
    bySender.set(input.requestKey, subscription);
    subscriptions.set(input.sender.id, bySender);
    startRuntimeEventSubscriptionSweeper();
    return subscription;
  }

  function refreshRuntimeEventSubscription(
    senderId: number,
    requestKey: string,
  ): RuntimeEventWindowSubscription | null {
    const subscription = getRuntimeEventSubscription(senderId, requestKey);
    if (!subscription) return null;
    subscription.lastRequestedAtMs = Date.now();
    return subscription;
  }

  // Cleanup ownership stays inside the registry. The subscribe flow attaches
  // its disposer through this atomic check, so a subscription that was
  // replaced mid-flight or whose sender died never adopts a cleanup the
  // registry would then be unable to run; the caller keeps responsibility for
  // disposing the orphaned cleanup when this returns false.
  function attachRuntimeEventSubscriptionCleanup(
    senderId: number,
    requestKey: string,
    expected: RuntimeEventWindowSubscription,
    cleanup: () => void,
  ): boolean {
    const current = getRuntimeEventSubscription(senderId, requestKey);
    if (current !== expected || expected.sender.isDestroyed()) return false;
    (expected as { cleanup: (() => void) | null }).cleanup = cleanup;
    return true;
  }

  return {
    getRuntimeEventSubscription,
    addRuntimeEventSubscription,
    attachRuntimeEventSubscriptionCleanup,
    refreshRuntimeEventSubscription,
    removeRuntimeEventSubscription,
    cleanupRuntimeEventSubscriptions,
  };
}
