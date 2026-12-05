import type { WebContents } from "electron";

const subscriptionsByWebContentsId = new Map<number, Set<string>>();
const cleanupRegistered = new Set<number>();

export function normalizePtyDataSubscriptions(value: unknown): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(value)) return ids;
  for (const item of value) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (id) ids.add(id);
  }
  return ids;
}

function ensureWebContentsCleanup(sender: WebContents, webContentsId: number): void {
  if (cleanupRegistered.has(webContentsId)) return;
  if (typeof sender.once !== "function") return;
  cleanupRegistered.add(webContentsId);
  sender.once("destroyed", () => {
    cleanupRegistered.delete(webContentsId);
    subscriptionsByWebContentsId.delete(webContentsId);
    remoteFiltersByWebContentsId.delete(webContentsId);
  });
}

export function setPtyDataSubscriptionsForSender(
  sender: WebContents,
  ptyIds: Set<string>,
): void {
  const webContentsId = sender.id;
  subscriptionsByWebContentsId.set(webContentsId, ptyIds);
  ensureWebContentsCleanup(sender, webContentsId);
}

export function shouldSendPtyDataToWebContents(
  sender: WebContents,
  ptyId: string,
): boolean {
  const subscriptions = subscriptionsByWebContentsId.get(sender.id);
  if (!subscriptions) return true;
  return Boolean(subscriptions?.has(ptyId));
}

function ptyDataIdsForWebContentsId(webContentsId: number): string[] | null {
  const subscriptions = subscriptionsByWebContentsId.get(webContentsId);
  return subscriptions ? [...subscriptions].sort() : null;
}

/**
 * The terminals a window shows, as the list a brain takes (`ptyDataIds`), or
 * null while the window has not said (it gets every terminal's output).
 */
export function ptyDataIdsForSender(sender: WebContents): string[] | null {
  return ptyDataIdsForWebContentsId(sender.id);
}

function ptyDataIdsSignature(ptyIds: string[] | null): string | null {
  return ptyIds ? ptyIds.join("\0") : null;
}

const UNKNOWN_PTY_DATA_SIGNATURE = Symbol("unknown");

/**
 * Wires `filter.onChange` for an established `runtimeEvents.subscribe` stream
 * and flushes any list change that arrived while the subscribe was in flight,
 * deduplicating identical signatures and invalidating the known server state
 * on RPC error (including timeouts where the brain may still have applied it).
 */
export function attachRemotePtyDataFilter(
  filter: RemotePtyDataFilter,
  options: {
    initialPtyDataIds: string[] | null;
    isClosed: () => boolean;
    apply: (ptyIds: string[] | null) => Promise<void>;
  },
): void {
  let sent: string | null | typeof UNKNOWN_PTY_DATA_SIGNATURE = ptyDataIdsSignature(options.initialPtyDataIds);
  // Calls still out, by list. An identical list waits for its own call even
  // after a later list replaced `sent` and failed back to unknown.
  const inFlight = new Map<string | null, Promise<void>>();
  filter.onChange = (ptyIds) => {
    const signature = ptyDataIdsSignature(ptyIds);
    if (options.isClosed()) return Promise.resolve();
    if (signature === sent) return inFlight.get(signature) ?? Promise.resolve();
    sent = signature;
    const call: Promise<void> = options.apply(ptyIds).then(
      () => undefined,
      (error: unknown) => {
        if (sent === signature) sent = UNKNOWN_PTY_DATA_SIGNATURE;
        throw error;
      },
    );
    inFlight.set(signature, call);
    const settleInFlight = () => {
      if (inFlight.get(signature) === call) inFlight.delete(signature);
    };
    void call.then(settleInFlight, settleInFlight);
    return call;
  };
  void filter.onChange(filter.current())
    .catch(() => undefined)
    .finally(() => filter.markReady());
}

/** Detaches a filter's sender hook and unblocks any pending `ready` waiter. */
export function detachRemotePtyDataFilter(filter: RemotePtyDataFilter | undefined): void {
  if (!filter) return;
  filter.onChange = null;
  filter.markReady();
}

/**
 * The terminal-output filter of one push subscription on another machine.
 * The window drops the output of a terminal it does not show, so the brain
 * need not send it: on a slow link it competes with what the person looks at.
 * A terminal that comes back reads its screen again (`TerminalView`).
 */
export type RemotePtyDataFilter = {
  /** The list to subscribe with: the window's list now. */
  current(): string[] | null;
  /**
   * Set by the connection pool once the brain took the subscription, when the
   * brain takes a list (`ptyDataFilter`). Resolves once the brain applied it.
   */
  onChange: ((ptyIds: string[] | null) => Promise<void>) | null;
  /**
   * Resolves once the subscription exists and the list it opened with is on
   * the brain (or nothing will be sent: the subscribe failed, the brain takes
   * no list, or the subscription closed). A window's list change waits on it
   * while the subscription is still opening, so a terminal it just showed is
   * not filtered out between the push and the subscribe answer.
   */
  ready: Promise<void>;
  /** The pool's: the subscription is up with its list, or it will not be. Safe to call twice. */
  markReady: () => void;
};

type RemoteFilterEntry = { bindingKey: string; filter: RemotePtyDataFilter };

const remoteFiltersByWebContentsId = new Map<number, Set<RemoteFilterEntry>>();

/** A filter for one push subscription the window opens; `release` when it closes. */
export function openRemotePtyDataFilter(
  sender: WebContents,
  bindingKey: string,
): { filter: RemotePtyDataFilter; release: () => void } {
  // Capture id up front: Electron throws "Object has been destroyed" when
  // reading `sender.id` inside a `destroyed` handler or after window close.
  const webContentsId = sender.id;
  ensureWebContentsCleanup(sender, webContentsId);
  let resolveReady: (() => void) | null = null;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  const markReady = () => {
    resolveReady?.();
  };
  const entry: RemoteFilterEntry = {
    bindingKey,
    filter: {
      current: () => ptyDataIdsForWebContentsId(webContentsId),
      onChange: null,
      ready,
      markReady,
    },
  };
  let entries = remoteFiltersByWebContentsId.get(webContentsId);
  if (!entries) {
    entries = new Set();
    remoteFiltersByWebContentsId.set(webContentsId, entries);
  }
  entries.add(entry);
  return {
    filter: entry.filter,
    release: () => {
      detachRemotePtyDataFilter(entry.filter);
      const current = remoteFiltersByWebContentsId.get(webContentsId);
      current?.delete(entry);
      if (current?.size === 0) remoteFiltersByWebContentsId.delete(webContentsId);
    },
  };
}

/** How long a terminal that comes back waits for its machine to take the new list. */
const REMOTE_PTY_DATA_FILTER_SETTLE_MS = 5_000;

/**
 * Sends the window's list to each of its push subscriptions on other machines.
 * Resolves once the subscriptions of `settleBindingKey` applied it (or after
 * 5 s), so a terminal on that machine reads its screen only after the brain
 * sends its output: nothing printed between the two is lost. A subscription
 * still opening has no sender yet; the wait covers the list it opens with.
 */
export async function pushRemotePtyDataFilters(
  sender: WebContents,
  settleBindingKey: string | null,
): Promise<void> {
  const entries = remoteFiltersByWebContentsId.get(sender.id);
  if (!entries?.size) return;
  const ptyIds = ptyDataIdsForSender(sender);
  const settling: Promise<void>[] = [];
  for (const entry of [...entries]) {
    const applied = entry.filter.onChange?.(ptyIds)?.catch(() => {});
    const shouldSettle = settleBindingKey !== null
      ? entry.bindingKey === settleBindingKey
      : entry.bindingKey.startsWith("local:");
    if (!shouldSettle) continue;
    settling.push(applied ?? entry.filter.ready);
  }
  if (!settling.length) return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  await Promise.race([
    Promise.all(settling),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, REMOTE_PTY_DATA_FILTER_SETTLE_MS);
    }),
  ]);
  if (timer) clearTimeout(timer);
}
