import type { OpenProjectBinding } from "../../../../shared/types";
import { useCallback, useEffect, useRef, useState } from "react";
import { PARKED_PAGE_FRESH_MS } from "../../app/projectPageShown";
import {
  applyGithubRequestBudget,
  githubPollPeriodMs,
  initialGithubPollGovernorState,
  isGithubPollPaused,
  noteGithubPollFailure,
  noteGithubPollSuccess,
  type GithubPollGovernorState,
} from "./githubPollGovernor";

/**
 * How often the renderer re-reads the runtime's GitHub request budget while the
 * PRs surface is active. The read is zero-network (it inspects in-memory
 * credential health), so this only bounds how stale the reserve signal can be;
 * a failed read refreshes it immediately rather than waiting for this tick.
 */
const GITHUB_REQUEST_BUDGET_REFRESH_MS = 60_000;

export type GithubPollGovernor = {
  /**
   * True while automatic GitHub reads must stand down — because a read failed,
   * or because the runtime's 500-request quota reserve is armed. User-initiated
   * actions deliberately do not check this, so the reserve stays available for
   * the work the user came to do.
   */
  isGithubPollStoodDown: () => boolean;
  /**
   * Records a failed automatic GitHub read. Called for ANY rejection — the
   * classified failure kind cannot ride on the error (both transports between
   * here and GitHub flatten it to a message) and arrives separately through the
   * runtime's request budget.
   */
  noteGithubReadFailure: () => void;
  /** Records a successful automatic GitHub read, clearing the ladder. */
  noteGithubReadSuccess: () => void;
  /**
   * Poll period an automatic PR read loop should use right now: its own base
   * cadence while GitHub is healthy, the governor's stand-down while it is not.
   */
  githubPollPeriodFor: (basePeriodMs: number) => number;
  /**
   * Bumped whenever the stand-down changes, so timer effects can depend on it
   * and rebuild their interval at the new cadence.
   */
  githubPollGeneration: number;
};

/**
 * One shared brake for every automatic PR read on the PRs surface — the
 * provider's own 60s detail refresh and the detail pane's adaptive checks and
 * mergeability loops — so they stand down together instead of each hammering a
 * GitHub that is already refusing.
 *
 * The state lives in a ref rather than React state because the loops read it
 * inside interval callbacks, where a stale closure would silently reinstate the
 * unbraked behaviour. `githubPollGeneration` is the only part rendered, and it
 * changes only when the stand-down does, so a bumped failure count cannot
 * re-render every PR consumer.
 *
 * See `githubPollGovernor.ts` for the incident this exists to prevent.
 */
export function useGithubPollGovernor(
  active: boolean,
  /** The machine whose GitHub request budget this surface spends. */
  pin: OpenProjectBinding | null,
): GithubPollGovernor {
  const pinRef = useRef(pin);
  pinRef.current = pin;
  const stateRef = useRef<GithubPollGovernorState>(initialGithubPollGovernorState);
  const [githubPollGeneration, setGithubPollGeneration] = useState(0);

  const commit = useCallback((next: GithubPollGovernorState) => {
    const previous = stateRef.current;
    if (next === previous) return;
    stateRef.current = next;
    // Only a change in an actual stand-down can change a caller's cadence; a
    // bumped failure count on its own must not re-render every PR consumer.
    if (
      next.ladderPausedUntilMs !== previous.ladderPausedUntilMs
      || next.reservePausedUntilMs !== previous.reservePausedUntilMs
    ) {
      setGithubPollGeneration((value) => value + 1);
    }
  }, []);

  const refreshBudget = useCallback(async () => {
    // Optional on purpose: an older remote runtime has no budget action, and a
    // renderer that threw here would lose the local failure ladder too.
    const budgetPin = pinRef.current;
    if (!budgetPin) return;
    const budget = await window.ade?.github?.getRequestBudget?.(budgetPin).catch(() => null);
    if (!budget) return;
    commit(applyGithubRequestBudget(stateRef.current, budget, Date.now()));
  }, [commit]);

  const noteGithubReadFailure = useCallback(() => {
    commit(noteGithubPollFailure(stateRef.current, Date.now()));
    // Pull the classified kind and the quota reserve from the process that made
    // the request; the rejection itself cannot carry them across IPC.
    void refreshBudget();
  }, [commit, refreshBudget]);

  const noteGithubReadSuccess = useCallback(() => {
    commit(noteGithubPollSuccess(stateRef.current, Date.now()));
  }, [commit]);

  const isGithubPollStoodDown = useCallback(
    () => isGithubPollPaused(stateRef.current, Date.now()),
    [],
  );

  const githubPollPeriodFor = useCallback(
    (basePeriodMs: number) => githubPollPeriodMs(stateRef.current, basePeriodMs, Date.now()),
    [],
  );

  const pinKey = pin?.key ?? null;
  // Which machine's budget was read last, and when the page went to the back.
  // A page shown again within a few seconds of being parked reuses the budget.
  const lastBudgetReadRef = useRef<{ pinKey: string; parkedAt: number | null } | null>(null);
  useEffect(() => {
    if (!active || !pinKey) {
      if (lastBudgetReadRef.current && lastBudgetReadRef.current.parkedAt == null) lastBudgetReadRef.current.parkedAt = Date.now();
      return undefined;
    }
    const readBudget = () => {
      lastBudgetReadRef.current = { pinKey, parkedAt: null };
      void refreshBudget();
    };
    const lastRead = lastBudgetReadRef.current;
    const backQuickly = lastRead?.pinKey === pinKey && lastRead.parkedAt != null && Date.now() - lastRead.parkedAt < PARKED_PAGE_FRESH_MS;
    if (backQuickly) lastBudgetReadRef.current = { pinKey, parkedAt: null };
    else readBudget();
    const id = window.setInterval(readBudget, GITHUB_REQUEST_BUDGET_REFRESH_MS);
    return () => window.clearInterval(id);
  }, [active, pinKey, refreshBudget]);

  return {
    isGithubPollStoodDown,
    noteGithubReadFailure,
    noteGithubReadSuccess,
    githubPollPeriodFor,
    githubPollGeneration,
  };
}
