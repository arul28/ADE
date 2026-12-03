import { useCallback, useEffect, useRef, useState } from "react";
import { ipcErrorMessage } from "../../lib/format";
import { useCtoHomeBridge, type CtoHomeBridge } from "./ctoHomeBridge";
import type {
  CtoMemorySnapshot,
  CtoRecallArchivedArgs,
  CtoUpdateNotesArgs,
  CtoUpdateOpenWorkArgs,
  OpenProjectBinding,
} from "../../../shared/types";

export type CtoMemoryState = {
  memory: CtoMemorySnapshot | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /**
   * Writes a whole notes file and answers the host's snapshot after the write.
   * Rejects (and keeps the old snapshot) when the host refuses it.
   */
  updateNotes: (args: CtoUpdateNotesArgs) => Promise<CtoMemorySnapshot>;
  /** Adds, completes, reopens or removes one open-work item. */
  updateOpenWork: (args: CtoUpdateOpenWorkArgs) => Promise<void>;
  /** Pins an archived note, fact or discovery as a note again. */
  recallArchived: (args: CtoRecallArchivedArgs) => Promise<void>;
};

function errorText(err: unknown, fallback: string): string {
  return ipcErrorMessage(err) || fallback;
}

/**
 * The CTO's notes and open work, read from and written to its home machine.
 *
 * `pin` is the CTO home's binding; null means the home is not reachable, so
 * nothing is read or written. Every write answers the whole new snapshot,
 * which replaces the local one: the host normalizes (scrubs secrets, trims
 * done items) and the page must show what it kept, not what was sent.
 */
export function useCtoMemory(pin: OpenProjectBinding | null): CtoMemoryState {
  const [memory, setMemory] = useState<CtoMemorySnapshot | null>(null);
  const [loading, setLoading] = useState(Boolean(pin));
  const [error, setError] = useState<string | null>(null);
  // Every read and write goes through the home's bridge (the project CTO's
  // pin, or a scout's home under a scout page).
  const bridge = useCtoHomeBridge(pin);
  const bridgeRef = useRef(bridge);
  bridgeRef.current = bridge;
  /** Drops a read that answers after the pin moved to another machine. */
  const generationRef = useRef(0);
  /** Drops a read that a newer read or a finished write overtook. */
  const readRef = useRef(0);

  const refresh = useCallback(async () => {
    const home = bridgeRef.current;
    if (!home) {
      setMemory(null);
      setLoading(false);
      return;
    }
    const generation = generationRef.current;
    const read = ++readRef.current;
    const current = () => generation === generationRef.current && read === readRef.current;
    setLoading(true);
    try {
      const next = await home.getMemory();
      if (!current()) return;
      setMemory(next);
      setError(null);
    } catch (err) {
      if (!current()) return;
      setError(errorText(err, "Couldn't read notes."));
    } finally {
      if (current()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    generationRef.current += 1;
    setMemory(null);
    setError(null);
    void refresh();
    // Keyed on the home's key: a rebuilt pin for the same machine reloads nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge?.key, refresh]);

  const write = useCallback(async (run: (home: CtoHomeBridge) => Promise<CtoMemorySnapshot>): Promise<CtoMemorySnapshot> => {
    const target = bridgeRef.current;
    if (!target) throw new Error("Home machine unreachable");
    const generation = generationRef.current;
    const next = await run(target);
    if (generation === generationRef.current) {
      // A read that started before this write would answer the older notes.
      readRef.current += 1;
      setMemory(next);
      setError(null);
      setLoading(false);
    }
    return next;
  }, []);

  const updateNotes = useCallback(
    (args: CtoUpdateNotesArgs) => write((home) => home.updateNotes(args)),
    [write],
  );

  const updateOpenWork = useCallback(
    async (args: CtoUpdateOpenWorkArgs) => { await write((home) => home.updateOpenWork(args)); },
    [write],
  );

  const recallArchived = useCallback(
    async (args: CtoRecallArchivedArgs) => { await write((home) => home.recallArchivedNote(args)); },
    [write],
  );

  return { memory, loading, error, refresh, updateNotes, updateOpenWork, recallArchived };
}
