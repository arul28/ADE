import { IPC } from "../shared/ipc";
import { isAdeCloudTargetId } from "../shared/adeCloud/binding";
import type { FailedFrontSummary, OpenProjectBinding, ProjectInfo } from "../shared/types";

/**
 * Which tab this window has in front, as the preload is the one owner of it.
 *
 * The window's binding changes (a tab switch to a folder here, an open of a
 * copy on another machine) run in the order the user asked for them. A tab
 * that is already open comes to the front at once, from its warm view, and
 * its binding change runs behind it. Main binds one window to one copy with
 * the last bind winning, and settles remote opens among themselves (only the
 * newest binds), but a folder switch and a remote open do not know of each
 * other there. So a folder switch starts after the folder switches before it,
 * a remote open after the folder switches before it, and every press (a
 * folder or another remote tab) abandons the remote opens still on their way
 * instead of waiting for them.
 *
 * Until the last change settles, main's pushes for an earlier request are not
 * this window's binding (`isSupersededBindingPush`), and a superseded
 * request's own answer is not adopted either. After any failed change the
 * window's binding is exactly what main holds, or, when the tab in front is a
 * warm tab whose own open failed, that tab (the failed front).
 */
export type WindowBindingChangesDeps = {
  invoke: (channel: string, payload?: unknown) => Promise<unknown>;
  currentBinding: () => OpenProjectBinding | null;
  /** The binding the renderer was last told about: the tab it shows. */
  shownBinding: () => OpenProjectBinding | null;
  rememberBinding: (binding: OpenProjectBinding | null) => void;
  localBindingForRoot: (rootPath: string) => OpenProjectBinding;
};

/** The tab in front whose own open failed, and why (for its "Can't reach" banner). */
export type FailedFront = { binding: OpenProjectBinding; message: string };

export function createWindowBindingChanges(deps: WindowBindingChangesDeps) {
  let localTail: Promise<void> = Promise.resolve();
  let remoteTail: Promise<void> = Promise.resolve();
  let inFlight = 0;
  let requestSeq = 0;
  let latestRequest: ((binding: OpenProjectBinding) => boolean) | null = null;

  /**
   * The failed front: the window shows that tab, from its cached view with
   * the "Can't reach" banner, while main is still bound to the copy before it.
   * Until the next binding change or a close it is this window's binding:
   * unpinned calls go to its machine, which refuses them while it is down
   * exactly as it refuses a pinned call, and never to the copy main still
   * has; main's pushes, which are that other copy's, are not this window's.
   */
  let failedFront: FailedFront | null = null;
  const failedFrontListeners = new Set<(front: FailedFrontSummary | null) => void>();

  /** The warm tab in front whose own open has not landed yet. */
  let pendingFront: OpenProjectBinding | null = null;

  /**
   * Remote opens by generation: each open takes the next one, and the latest
   * press's open is the active one until it settles or a folder press or a
   * close replaces it (`supersedePendingRemoteOpen`). Only the latest open's
   * answer is the window's.
   */
  let openGeneration = 0;
  let activeOpenGeneration: number | null = null;
  let activeOpenPromise: Promise<OpenProjectBinding> | null = null;

  /** The in-flight count releases of remote opens not settled yet. */
  const releasableRemoteChanges = new Set<() => void>();
  /** The remote opens on their way, by target and project. */
  const pendingRemoteOpenKeys = new Set<string>();
  /**
   * Remote opens abandoned by a later press or a close that have not settled,
   * and abandoned ones that main bound anyway until the window is taken back
   * from them: a push for one is not this window's, and main's binding of one
   * is never adopted.
   */
  const abandonedRemoteOpens = new Set<string>();
  /** The transition ends of remote opens still on their way. */
  const openTransitionEnds = new Set<() => void>();
  /**
   * Abandoned opens that answered while a newer open was on its way: main may
   * hold one of them (it bound it before the newer request reached it), and
   * if the newer open then fails main keeps it. They stay abandoned until the
   * active open settles, and the window is taken back from them then.
   */
  const takeBackAfterActive = new Set<string>();

  const remoteOpenKey = (targetId: string, projectId: string): string => `${targetId}\u0000${projectId}`;
  const keyOfBinding = (binding: OpenProjectBinding | null | undefined): string | null =>
    binding?.kind === "remote" ? remoteOpenKey(binding.targetId, binding.projectId) : null;

  /** The renderer's view of the failed front: one object per failed front (a stable snapshot). */
  let failedFrontView: FailedFrontSummary | null = null;
  const summary = (): FailedFrontSummary | null => failedFrontView;

  const setFailedFront = (next: FailedFront | null): void => {
    if (failedFront === next) return;
    if (failedFront && next && failedFront.binding.key === next.binding.key && failedFront.message === next.message) return;
    failedFront = next;
    failedFrontView = next ? { bindingKey: next.binding.key, message: next.message } : null;
    // A failed front is no longer an open on its way.
    if (next) pendingFront = null;
    const shown = summary();
    for (const listener of [...failedFrontListeners]) {
      try {
        listener(shown);
      } catch (error) {
        console.warn("[preload] failed-front listener failed", error instanceof Error ? error.message : String(error));
      }
    }
  };

  function queue<T>(
    kind: OpenProjectBinding["kind"],
    matches: (binding: OpenProjectBinding) => boolean,
    run: (isLatest: () => boolean) => Promise<T>,
  ): Promise<T> {
    const seq = ++requestSeq;
    latestRequest = matches;
    // A new request decides the front now; a failed open's front ends here.
    setFailedFront(null);
    const isLatest = () => seq === requestSeq;
    inFlight += 1;
    // Counted as in flight until it settles, or until a folder press abandons
    // it (`abandonPendingRemoteChanges`), whichever comes first.
    let counted = true;
    const release = () => {
      if (!counted) return;
      counted = false;
      releasableRemoteChanges.delete(release);
      inFlight = Math.max(0, inFlight - 1);
      if (inFlight === 0) latestRequest = null;
    };
    if (kind === "remote") releasableRemoteChanges.add(release);
    const previous = kind === "local" ? Promise.all([localTail, remoteTail]) : localTail;
    const result = previous.then(() => run(isLatest));
    const settled = result.then(() => undefined, () => undefined);
    // Folder switches run one after another, so the last one stands for all
    // of them; remote opens run side by side, so a folder switch waits for
    // each one it has not abandoned.
    if (kind === "local") localTail = settled;
    else remoteTail = Promise.all([remoteTail, settled]).then(() => undefined);
    return result.finally(release);
  }

  /**
   * After a failed change: the window's binding is exactly the binding main
   * holds, never an optimistic one nobody confirmed (the failed front is the
   * one exception). `isStillLatest` guards against a newer change made while
   * main answered; `fallback` stands in when main does not answer.
   */
  async function adoptMainBinding(isStillLatest: () => boolean, fallback: OpenProjectBinding | null): Promise<void> {
    let binding: OpenProjectBinding | null;
    try {
      const session = await deps.invoke(IPC.appGetWindowSession) as { binding?: OpenProjectBinding | null } | null;
      binding = session?.binding ?? null;
    } catch {
      binding = fallback;
    }
    if (!isStillLatest() || failedFront) return;
    // An abandoned open main bound anyway is not this window's: it is being taken back.
    if (binding && abandonedRemoteOpens.has(keyOfBinding(binding) ?? "")) return;
    deps.rememberBinding(binding);
  }

  /**
   * An abandoned remote open that main bound anyway: the window goes back to
   * what is in front, as one more change in order (it waits for any change
   * still on its way). Main is asked first, so an open that answered but did
   * not bind (a newer remote open bound instead) changes nothing. A folder in
   * front is switched to again, a remote tab opened again, and nothing in
   * front (a close) is closed again. While a newer open is on its way this
   * waits for it to settle (`takeBackAfterActive`); then the front is the tab
   * the renderer shows when that open left none. A tab the window has in
   * front again (pressed again, and its newer open landed) needs nothing.
   * The open stays abandoned (its pushes and main's binding of it are not
   * adopted) until this settles; a remote front's reopen counts
   * (`reopenRemoteFront`).
   */
  function takeWindowBackFrom(openKey: string, afterActive = false): void {
    if (failedFront) {
      abandonedRemoteOpens.delete(openKey);
      return;
    }
    if (activeOpenGeneration !== null) {
      takeBackAfterActive.add(openKey);
      return;
    }
    const front = deps.currentBinding() ?? (afterActive ? deps.shownBinding() : null);
    const done = () => abandonedRemoteOpens.delete(openKey);
    if (keyOfBinding(front) === openKey) {
      done();
      return;
    }
    let handedToReopen = false;
    void queue(
      "local",
      (binding) => (front ? binding.key === front.key : false),
      async (isLatest) => {
        const session = await deps.invoke(IPC.appGetWindowSession) as { binding?: OpenProjectBinding | null } | null;
        if (keyOfBinding(session?.binding) !== openKey || !isLatest()) return;
        try {
          if (!front) {
            await deps.invoke(IPC.projectCloseCurrent);
            return;
          }
          if (front.kind === "remote") {
            // Started, not awaited: this entry must not hold the queue for an
            // open that can hang (the tab's machine may be the stalled one).
            handedToReopen = true;
            reopenRemoteFront(front, openKey);
            return;
          }
          const rootPath = front.rootPath;
          const project = await deps.invoke(IPC.projectSwitchToPath, { rootPath }) as ProjectInfo | null;
          if (isLatest()) {
            deps.rememberBinding(project?.rootPath && project.rootPath !== rootPath ? deps.localBindingForRoot(project.rootPath) : front);
          }
        } catch {
          if (isLatest()) await adoptMainBinding(isLatest, front);
        }
      },
    ).catch(() => undefined).finally(() => {
      if (!handedToReopen) done();
    });
  }

  /**
   * The take-back's reopen of the remote tab in front, after main bound the
   * abandoned open `fromKey`: a remote open like a press's
   * (`beginRemoteOpen`), so a later press supersedes it at once instead of
   * waiting behind it, and its answer is handled as any open's; when it
   * fails, the tab in front is the failed front. `fromKey`
   * stays abandoned until it settles; when a newer open is then on its way,
   * the take-back from `fromKey` waits for that one (main may still hold
   * `fromKey` if the newer open fails).
   */
  function reopenRemoteFront(front: Extract<OpenProjectBinding, { kind: "remote" }>, fromKey: string): void {
    const record = beginRemoteOpen(front.targetId, front.projectId, () => {}, null);
    const promise = queue(
      "remote",
      (binding) => binding.key === front.key,
      async () => {
        // Superseded before it reached main: nothing to dial.
        if (!record.isLatestOpen()) throw new Error("Superseded before it started.");
        return (await (isAdeCloudTargetId(front.targetId)
          ? deps.invoke(IPC.adeCloudOpenProject, { binding: front })
          : deps.invoke(IPC.remoteRuntimeOpenProject, { id: front.targetId, projectId: front.projectId }))) as OpenProjectBinding;
      },
    );
    record.setPromise(promise);
    void promise.then(
      () => {
        const latest = record.isLatestOpen();
        if (latest) {
          deps.rememberBinding(front);
          record.endActive();
        }
        record.settledWithBinding(latest);
      },
      (error: unknown) => {
        if (!record.isLatestOpen()) return;
        record.endActive();
        // As a warm tab's failed open: the tab in front stays the window's
        // binding, as the failed front with its "Can't reach" banner, and
        // main's pushes for the copy it still holds are not this window's.
        deps.rememberBinding(front);
        setFailedFront({ binding: front, message: error instanceof Error ? error.message : String(error) });
      },
    ).catch(() => undefined).finally(() => {
      if (activeOpenGeneration !== null) takeBackAfterActive.add(fromKey);
      else abandonedRemoteOpens.delete(fromKey);
      record.settle();
    });
  }

  /**
   * A remote open starts: it becomes the latest and active open, and the
   * record of it answers for its end and for an abandon.
   */
  function beginRemoteOpen(targetId: string, projectId: string, endTransition: () => void, front: OpenProjectBinding | null): {
    generation: number;
    /** No newer open, folder press or close has replaced this one. */
    isLatestOpen: () => boolean;
    /** The open's own promise, which reads on their way wait for. */
    setPromise: (promise: Promise<OpenProjectBinding>) => void;
    /** The latest open answered: it is not on its way any more. */
    endActive: () => void;
    /** Main answered with a binding: true when the open was abandoned and the window is taken back from it. */
    settledWithBinding: (isLatestOpen: boolean) => boolean;
    settle: () => void;
  } {
    const generation = ++openGeneration;
    activeOpenGeneration = generation;
    const isLatestOpen = () => generation === openGeneration;
    const openKey = remoteOpenKey(targetId, projectId);
    // Opening this tab again is a new intent: an earlier abandoned open of it no longer is.
    abandonedRemoteOpens.delete(openKey);
    pendingRemoteOpenKeys.add(openKey);
    openTransitionEnds.add(endTransition);
    if (front) pendingFront = front;
    let handedBack = false;
    return {
      generation,
      isLatestOpen,
      setPromise(promise) {
        activeOpenPromise = promise;
      },
      endActive() {
        if (isLatestOpen()) activeOpenGeneration = null;
      },
      settledWithBinding(isLatestOpen) {
        // The latest open landed: main holds the tab in front, nothing is unconfirmed.
        if (isLatestOpen) {
          pendingFront = null;
          return false;
        }
        if (!abandonedRemoteOpens.has(openKey)) return false;
        handedBack = true;
        takeWindowBackFrom(openKey);
        return true;
      },
      settle() {
        if (isLatestOpen()) activeOpenPromise = null;
        pendingRemoteOpenKeys.delete(openKey);
        openTransitionEnds.delete(endTransition);
        if (!handedBack) abandonedRemoteOpens.delete(openKey);
        // After this open's own failure handling (`adoptMainBinding` included).
        takeBackAfterActiveOpen();
      },
    };
  }

  /** The active open settled or was replaced: take the window back from the opens that waited for it. */
  function takeBackAfterActiveOpen(): void {
    if (activeOpenGeneration !== null || takeBackAfterActive.size === 0) return;
    const keys = [...takeBackAfterActive];
    takeBackAfterActive.clear();
    for (const key of keys) takeWindowBackFrom(key, true);
  }

  return {
    queue,
    adoptMainBinding,

    /** Changes still counted as on their way, and a stamp that moves with every request. */
    changesInFlight: (): number => inFlight,
    requestSeq: (): number => requestSeq,

    /**
     * Main's binding push that is not this window's front: one for a change
     * the user has since replaced with another, one for an abandoned open, or,
     * while a failed front holds, any push but that tab's.
     */
    isSupersededBindingPush(binding: OpenProjectBinding | null): boolean {
      if (failedFront) return binding?.key !== failedFront.binding.key;
      const key = keyOfBinding(binding);
      if (key && abandonedRemoteOpens.has(key)) return true;
      if (!binding || inFlight === 0 || !latestRequest) return false;
      return !latestRequest(binding);
    },

    /**
     * Main's project report that is not this window's front: the same rule
     * for a project (a report names a folder). While a change is on its way
     * only the latest request's folder is the front's (a remote open's own
     * project arrives with its binding, so no report counts then), none while
     * a failed front holds, and while an abandoned open may still report,
     * only the folder in front.
     */
    isSupersededProjectPush(project: ProjectInfo | null): boolean {
      if (failedFront) return true;
      const rootPath = project?.rootPath?.trim();
      if (abandonedRemoteOpens.size > 0 && inFlight === 0) {
        const current = deps.currentBinding();
        return !rootPath || current?.kind !== "local" || current.rootPath !== rootPath;
      }
      if (inFlight === 0 || !latestRequest) return false;
      return !rootPath || !latestRequest(deps.localBindingForRoot(rootPath));
    },

    /** The binding main holds that is an abandoned open's: never adopted. */
    isAbandonedBinding(binding: OpenProjectBinding | null): boolean {
      const key = keyOfBinding(binding);
      return key != null && abandonedRemoteOpens.has(key);
    },

    /**
     * A press (a folder, another remote tab) or a close replaces every remote
     * open on its way: the folder switch starts at once instead of waiting for
     * them (an open can hang for minutes), their transitions end, they stop
     * counting as changes in flight, and a warm front still opening is no
     * longer pending.
     */
    abandonPendingRemoteChanges(): void {
      for (const end of [...openTransitionEnds]) end();
      for (const release of [...releasableRemoteChanges]) release();
      remoteTail = Promise.resolve();
      for (const key of pendingRemoteOpenKeys) abandonedRemoteOpens.add(key);
      pendingFront = null;
    },

    /**
     * A folder press or a close replaces the remote open still on its way:
     * its answer is not adopted, and calls stop waiting for it.
     */
    supersedePendingRemoteOpen(): void {
      if (activeOpenGeneration === null) return;
      openGeneration += 1;
      activeOpenGeneration = null;
      activeOpenPromise = null;
    },

    /** The latest press's remote open on its way, for a read that waits for it; null when none. */
    activeRemoteOpen(): { generation: number; promise: Promise<OpenProjectBinding> | null } | null {
      return activeOpenGeneration === null ? null : { generation: activeOpenGeneration, promise: activeOpenPromise };
    },

    /** Whether the open `generation` names is still the active one. */
    isActiveRemoteOpen: (generation: number): boolean => activeOpenGeneration === generation,

    beginRemoteOpen,

    /**
     * The tab on screen whose binding main has not confirmed, for an open that
     * replaces it without coming to the front first (a first open): a warm
     * tab whose own open is still on its way, or the failed front.
     */
    unconfirmedFront(): { binding: OpenProjectBinding; failed: FailedFront | null } | null {
      if (failedFront) return { binding: failedFront.binding, failed: failedFront };
      if (pendingFront) return { binding: pendingFront, failed: null };
      return null;
    },

    setFailedFront,
    clearFailedFront: (): void => setFailedFront(null),
    failedFrontKey: (): string | null => failedFront?.binding.key ?? null,
    failedFrontSummary: summary,
    onFailedFrontChanged(listener: (front: FailedFrontSummary | null) => void): () => void {
      failedFrontListeners.add(listener);
      return () => failedFrontListeners.delete(listener);
    },
  };
}

export type WindowBindingChanges = ReturnType<typeof createWindowBindingChanges>;
