import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { PARKED_PAGE_FRESH_MS } from "../app/projectPageShown";

/**
 * When the Lanes page's reads run again after it was parked (kept mounted with
 * `active` false behind another project, `projectPageShown.ts`).
 *
 * The rule is the shared one (`PARKED_PAGE_FRESH_MS`): shown again inside the
 * fresh window, the page repeats no read, because nothing it holds has had time
 * to change; parked longer, `epoch` moves and the reads run again behind the
 * view on screen. A read that was due while the page was parked (one of its
 * inputs changed, so its effect ran and stood down) runs on the next show
 * whatever the time: `noteSkipped` records that.
 *
 * Read effects key on `epoch` instead of `active` and check `activeRef` inside:
 * parked, they call `noteSkipped` and read nothing. Subscriptions and listeners
 * still key on `active`: they are dropped while parked and come back on show,
 * which reads nothing.
 */
export type LanesReadGate = {
  /** Moves when the page is shown after more than the fresh window, or after a skipped read. */
  epoch: number;
  /** The page's `active`, current at the time an effect runs. */
  activeRef: { readonly current: boolean };
  /** A read effect stood down because the page was parked. */
  noteSkipped: () => void;
};

const ALWAYS_ACTIVE: { readonly current: boolean } = { current: true };
const NO_GATE: LanesReadGate = { epoch: 0, activeRef: ALWAYS_ACTIVE, noteSkipped: () => {} };

/** The gate of the Lanes page around a component; outside one, reads behave as before. */
export const LanesReadGateContext = createContext<LanesReadGate>(NO_GATE);

/**
 * What a read effect keys on, for a component that takes its own `active`.
 * Inside the Lanes page: the page's `epoch` (reads run again only as the
 * fresh-window rule says). Anywhere else (the Git pane in the Work tools
 * pane): `active` itself, so showing it again reads as before.
 */
export function useLanesReadEpoch(active: boolean): LanesReadGate {
  const gate = useContext(LanesReadGateContext);
  const activeRef = useRef(active);
  activeRef.current = active;
  const inPage = gate !== NO_GATE;
  const epoch = inPage ? gate.epoch : active ? -1 : -2;
  return useMemo(
    () => ({ epoch, activeRef, noteSkipped: gate.noteSkipped }),
    [epoch, gate.noteSkipped],
  );
}

export function useLanesReadGate(active: boolean): LanesReadGate {
  const activeRef = useRef(active);
  activeRef.current = active;
  // Mounted parked: it has read nothing yet, so its first show reads.
  const parkedAtRef = useRef<number | null>(active ? null : Date.now());
  const skippedRef = useRef(false);
  const [epoch, setEpoch] = useState(0);

  useEffect(() => {
    if (!active) {
      if (parkedAtRef.current == null) parkedAtRef.current = Date.now();
      return;
    }
    const parkedAt = parkedAtRef.current;
    parkedAtRef.current = null;
    if (parkedAt == null) return;
    if (skippedRef.current || Date.now() - parkedAt >= PARKED_PAGE_FRESH_MS) {
      skippedRef.current = false;
      setEpoch((value) => value + 1);
    }
  }, [active]);

  const noteSkipped = useCallback(() => {
    skippedRef.current = true;
  }, []);

  return useMemo(() => ({ epoch, activeRef, noteSkipped }), [epoch, noteSkipped]);
}
