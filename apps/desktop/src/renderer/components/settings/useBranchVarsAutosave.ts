import { useCallback, useEffect, useRef, useState } from "react";
import {
  extractCustomBranchVars,
  laneBranchPatternProblem,
  laneBranchVarsProblem,
  normalizeLaneBranchVarConfigs,
} from "../../../shared/laneBranchName";
import type { LaneBranchVarConfig } from "../../../shared/types";
import { plainErrorText } from "../../lib/plainError";
import { BRAND } from "../../../shared/brand";

/** How long typing in a variable's fields waits before it saves. */
const BRANCH_VARS_SAVE_DELAY_MS = 700;

/** The configs worth saving for a pattern: only its own variables. Null when there are none. */
function branchVarsToSave(
  pattern: string,
  draft: Record<string, LaneBranchVarConfig>,
): Record<string, LaneBranchVarConfig> | null {
  const out: Record<string, LaneBranchVarConfig> = {};
  for (const name of extractCustomBranchVars(pattern)) {
    if (draft[name]) out[name] = draft[name];
  }
  return Object.keys(out).length ? out : null;
}

/** A stable text for a config map as the brain stores it, to tell a real change from an echo. */
function branchVarsKey(value: Record<string, LaneBranchVarConfig> | null | undefined): string {
  return JSON.stringify(normalizeLaneBranchVarConfigs(value ?? {}));
}

/**
 * The branch pattern's variable configs as Settings edits them. A change
 * saves a moment after the last keystroke; a pattern change saves at once;
 * leaving the page saves what is still waiting. A change saved elsewhere
 * (another computer, the CLI) replaces the draft. Only the configs of
 * variables the pattern uses are saved.
 */
export function useBranchVarsAutosave({
  savedVars,
  save,
  flash,
  fail,
}: {
  savedVars: Record<string, LaneBranchVarConfig> | null | undefined;
  save: (vars: Record<string, LaneBranchVarConfig> | null) => Promise<void>;
  flash: () => void;
  fail: (message: string) => void;
}) {
  const savedVarsKey = branchVarsKey(savedVars);
  const [varsDraft, setVarsDraftState] = useState<Record<string, LaneBranchVarConfig>>(() => savedVars ?? {});
  // What was typed last, also for a save that was queued before it was drawn.
  const varsDraftRef = useRef(varsDraft);
  const setVarsDraft = useCallback((next: Record<string, LaneBranchVarConfig>) => {
    varsDraftRef.current = next;
    setVarsDraftState(next);
  }, []);
  const [varsProblem, setVarsProblem] = useState<string | null>(null);
  const lastSentVarsKeyRef = useRef(savedVarsKey);
  useEffect(() => {
    if (savedVarsKey === lastSentVarsKeyRef.current) return;
    lastSentVarsKeyRef.current = savedVarsKey;
    setVarsDraft(savedVars ?? {});
    setVarsProblem(null);
    // `savedVarsKey` carries the content of `savedVars`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedVarsKey]);

  const saveRef = useRef(save);
  saveRef.current = save;
  const saveVarsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingVarsRef = useRef<Record<string, LaneBranchVarConfig> | null>(null);
  const saveVars = useCallback(async (next: Record<string, LaneBranchVarConfig> | null) => {
    const key = branchVarsKey(next);
    if (key === lastSentVarsKeyRef.current) return;
    const invalid = laneBranchVarsProblem(next);
    setVarsProblem(invalid);
    if (invalid) return;
    lastSentVarsKeyRef.current = key;
    try {
      await saveRef.current(next);
      flash();
    } catch (err) {
      lastSentVarsKeyRef.current = "";
      fail(plainErrorText(err, `${BRAND.NAME} couldn't save the branch variables.`));
    }
  }, [fail, flash]);
  const flushVars = useCallback(() => {
    if (saveVarsTimerRef.current) clearTimeout(saveVarsTimerRef.current);
    saveVarsTimerRef.current = null;
    if (pendingVarsRef.current === null) return;
    const next = pendingVarsRef.current;
    pendingVarsRef.current = null;
    void saveVars(Object.keys(next).length ? next : null);
  }, [saveVars]);
  // Leaving the page saves what was typed.
  const flushVarsRef = useRef(flushVars);
  flushVarsRef.current = flushVars;
  useEffect(() => () => flushVarsRef.current(), []);

  /** One variable's config changed under `pattern`: saved after a short pause. */
  const changeVar = useCallback((pattern: string, name: string, config: LaneBranchVarConfig) => {
    const nextDraft = { ...varsDraftRef.current, [name]: config };
    setVarsDraft(nextDraft);
    setVarsProblem(null);
    pendingVarsRef.current = branchVarsToSave(pattern, nextDraft) ?? {};
    if (saveVarsTimerRef.current) clearTimeout(saveVarsTimerRef.current);
    saveVarsTimerRef.current = setTimeout(flushVars, BRANCH_VARS_SAVE_DELAY_MS);
  }, [flushVars, setVarsDraft]);

  /**
   * Prepare the pruned `branchVars` patch to send atomically alongside a
   * `branchPattern` change, cancelling any debounced var save so a rejected
   * pattern never wipes the previous pattern's saved variables.
   */
  const preparePatternVarsPatch = useCallback((
    pattern: string,
    vars?: Record<string, LaneBranchVarConfig>,
  ): { branchVars: Record<string, LaneBranchVarConfig> | null; key: string } | null => {
    if (saveVarsTimerRef.current) clearTimeout(saveVarsTimerRef.current);
    saveVarsTimerRef.current = null;
    pendingVarsRef.current = null;
    if (vars) setVarsDraft(vars);
    if (laneBranchPatternProblem(pattern)) return null;
    const next = branchVarsToSave(pattern, vars ?? varsDraftRef.current);
    const key = branchVarsKey(next);
    if (key === lastSentVarsKeyRef.current) return null;
    const invalid = laneBranchVarsProblem(next);
    setVarsProblem(invalid);
    if (invalid) return null;
    return { branchVars: next, key };
  }, [setVarsDraft]);

  const markVarsSaved = useCallback((key: string) => {
    lastSentVarsKeyRef.current = key;
  }, []);

  return { varsDraft, varsProblem, changeVar, flushVars, preparePatternVarsPatch, markVarsSaved };
}
