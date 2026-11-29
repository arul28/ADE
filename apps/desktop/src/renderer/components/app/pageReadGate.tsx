import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type DependencyList } from "react";
import { isFreshSince } from "../../lib/parkedFreshness";
import { ProjectPageShownContext } from "../../lib/projectPageShown";

/**
 * When a kept page's reads run again after it was parked (kept mounted behind
 * another project, `keepPage` in `App.tsx`).
 *
 * One owner for every kept page, provided by the kept-page wrapper
 * (`ProjectPageScope`): it records when the page was parked and moves `epoch`
 * when a show needs its reads to run again. The rules:
 *
 * - shown again inside the fresh window (`PARKED_FRESH_MS`): no read, because
 *   nothing the page holds has had time to change;
 * - shown again later: the reads run once more, behind the view on screen;
 * - a read that was due while the page was parked (an input changed, so its
 *   effect ran and stood down) runs on the next show whatever the time;
 * - mounted parked: nothing was read yet, so the first show reads.
 *
 * A read writes itself once with `useGatedReadEffect`. A read of several
 * steps (batches, one call per row) asks `stillShown()` between steps: parked,
 * it stops there, and the page's next show runs that read again (only it,
 * whatever the time), so it can carry on from where it stopped. Subscriptions
 * and listeners key on the page's shown state as before: dropped while
 * parked, back on show, which reads nothing.
 */
export type PageReadGate = {
  /** Moves when the page is shown after the fresh window, or after a read stood down while it was parked. */
  readonly epoch: number;
  /** Whether the page is on screen, current at the time an effect runs. */
  readonly shownRef: { readonly current: boolean };
  /** A read effect stood down because the page was parked: the next show runs it. */
  readonly noteSkipped: () => void;
  /** Hears every show of the page; answers the unsubscribe. */
  readonly onShown: (listener: () => void) => () => void;
};

/** What a gated read is handed: whether its page is still on screen, for a read of several steps. */
export type GatedRead = {
  /**
   * Whether the page is on screen now. A read of several steps asks this
   * between steps and stops when it says false: the read then counts as
   * stood down, and the page's next show runs it again.
   */
  readonly stillShown: () => boolean;
};

/** Null outside a kept page (the Git pane in Work's tools pane, a test). */
const PageReadGateContext = createContext<PageReadGate | null>(null);

/** The gate a kept page's wrapper owns; `shown` is whether that page is on screen. */
export function usePageReadGateOwner(shown: boolean): PageReadGate {
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const parkedAtRef = useRef<number | null>(shown ? null : Date.now());
  // Mounted parked: it has read nothing yet, so its first show reads whatever
  // the time, for every reader of the gate (an effect keyed on `epoch` needs
  // no `noteSkipped` call of its own for that).
  const skippedRef = useRef(!shown);
  const [epoch, setEpoch] = useState(0);
  const shownListenersRef = useRef(new Set<() => void>());

  useEffect(() => {
    if (!shown) {
      if (parkedAtRef.current == null) parkedAtRef.current = Date.now();
      return;
    }
    // Reads that stood down part way run again on this show, fresh or not.
    for (const listener of [...shownListenersRef.current]) listener();
    const parkedAt = parkedAtRef.current;
    parkedAtRef.current = null;
    // Shown with no park before it: the page's first show, whose reads run on mount.
    if (parkedAt == null) return;
    if (skippedRef.current || !isFreshSince(parkedAt)) {
      skippedRef.current = false;
      setEpoch((value) => value + 1);
    }
  }, [shown]);

  const noteSkipped = useCallback(() => {
    skippedRef.current = true;
  }, []);

  const onShown = useCallback((listener: () => void) => {
    shownListenersRef.current.add(listener);
    return () => {
      shownListenersRef.current.delete(listener);
    };
  }, []);

  return useMemo(() => ({ epoch, shownRef, noteSkipped, onShown }), [epoch, noteSkipped, onShown]);
}

/**
 * The wrapper of one kept page: whether it is on screen
 * (`ProjectPageShownContext`, which also gates its dialogs and key handlers)
 * and its read gate.
 */
export function ProjectPageScope({ shown, children }: { shown: boolean; children: React.ReactNode }) {
  const gate = usePageReadGateOwner(shown);
  return (
    <ProjectPageShownContext.Provider value={shown}>
      <PageReadGateContext.Provider value={gate}>{children}</PageReadGateContext.Provider>
    </ProjectPageShownContext.Provider>
  );
}

/** The read gate of the kept page around a component, or null outside one. */
export function usePageReadGate(): PageReadGate | null {
  return useContext(PageReadGateContext);
}

/**
 * A read that follows the kept-page rules. `effect` runs (and may return a
 * cleanup) when `deps` change or the page's gate says its reads run again,
 * and only while the page is shown; parked, it stands down and runs on the
 * next show. `deps` are what the read reads, as for `useEffect`; the latest
 * `effect` is the one called, so it may close over anything else.
 *
 * Outside a kept page there is no gate: `active` (the component's own) decides
 * instead, so the effect runs when `active` turns true and while it is.
 * Inside a page, `active` is the page's shown state and is not needed.
 *
 * `when`: false while there is nothing to read (no lane, no pin). Then the
 * effect neither runs nor counts as a read that stood down, so a quick return
 * to the page does not read once more for it. It runs when `when` turns true.
 *
 * Parking does not stop a read already running: one call in flight lands, and
 * its answer is kept. A read of several steps asks `read.stillShown()` between
 * steps and stops when parked; the next show runs this effect again (only
 * this one), and the read can skip the steps it already finished.
 */
export function useGatedReadEffect(
  effect: (read: GatedRead) => void | (() => void),
  deps: DependencyList,
  active: boolean = true,
  when: boolean = true,
): void {
  const gate = useContext(PageReadGateContext);
  const effectRef = useRef(effect);
  effectRef.current = effect;
  const activeRef = useRef(active);
  activeRef.current = active;
  // Inside a page the gate's epoch is the trigger; outside, the component's `active`.
  const pageEpoch = gate ? gate.epoch : null;
  const fallbackActive = gate ? null : active;
  // A read that stopped part way because the page was parked runs again on
  // the next show; nothing else of the page reads for it.
  const stoodDownRef = useRef(false);
  const [resumeTick, setResumeTick] = useState(0);
  const onShown = gate?.onShown ?? null;
  useEffect(() => {
    if (!onShown) return undefined;
    return onShown(() => {
      if (!stoodDownRef.current) return;
      stoodDownRef.current = false;
      setResumeTick((value) => value + 1);
    });
  }, [onShown]);
  useEffect(() => {
    // Nothing to read: no read ran, and none stood down.
    if (!when) return undefined;
    const isShown = () => (gate ? gate.shownRef.current && activeRef.current : activeRef.current);
    if (!isShown()) {
      gate?.noteSkipped();
      return undefined;
    }
    stoodDownRef.current = false;
    return effectRef.current({
      stillShown: () => {
        const shownNow = isShown();
        if (!shownNow && gate) stoodDownRef.current = true;
        return shownNow;
      },
    });
    // The caller's `deps` decide when the read runs; `effect` is read from its ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, pageEpoch, fallbackActive, gate, when, resumeTick]);
}
