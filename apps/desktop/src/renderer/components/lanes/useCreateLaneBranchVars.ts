import { useCallback, useMemo, useRef, useState } from "react";
import {
  acceptBranchVarValue,
  extractCustomBranchVars,
  isSimpleLaneBranchPattern,
  renderBranchPattern,
  renderLaneBranchName,
  renderLaneBranchPrefix,
  resolveDeterministicBranchVars,
} from "../../../shared/laneBranchName";
import { resolveLinearIssueBranchName } from "../../../shared/linearIssueBranch";
import { BRAND } from "../../../shared/brand";
import type {
  LaneBranchVarConfig,
  LaneLinearIssue,
  NewLaneDefaultsSnapshot,
  OpenProjectBinding,
} from "../../../shared/types";
import { plainErrorText } from "../../lib/plainError";
import type { CreateLaneBranchVars } from "./CreateLaneBranchVars";

const NO_BRANCH_VARS: Record<string, LaneBranchVarConfig> = {};

type BranchVarsAiState = { running: boolean; error: string | null; notes: string | null };
const BRANCH_VARS_AI_IDLE: BranchVarsAiState = { running: false, error: null, notes: null };

/** How a new lane's branch is named in a create or launch request: a typed name, the typed variables, or neither. */
export type LaneBranchNaming = { branchName?: string; branchVars?: Record<string, string> };

/**
 * The New lane dialog's branch name while it follows the lane name, and the
 * branch pattern's custom variables (`{version}`): what the person typed,
 * what the saved config and the attached issue give, and "Auto-fill".
 *
 * Typed values win, then the saved config (fixed values, defaults) and the
 * issue's fields, the same way the lane's machine resolves them. Only typed
 * values are sent: the machine derives the rest, and an agent variable left
 * alone stays the lane agent's to fill.
 */
export function useCreateLaneBranchVars({
  newLaneDefaults,
  laneName,
  linearIssue,
  getPin,
  modelId = null,
  provider = null,
}: {
  newLaneDefaults: NewLaneDefaultsSnapshot | null;
  laneName: string;
  linearIssue: LaneLinearIssue | null;
  /** The machine the lane goes to (or the form's reader copy); Auto-fill runs there. */
  getPin: () => OpenProjectBinding | null;
  /** The chat's model and provider, so Auto-fill tries the same family first. */
  modelId?: string | null;
  provider?: string | null;
}) {
  // Values the person typed (or "Auto-fill" filled). Anything not here
  // follows the saved config and the issue.
  const [typedBranchVars, setTypedBranchVars] = useState<Record<string, string>>({});
  const [aiState, setAiState] = useState<BranchVarsAiState>(BRANCH_VARS_AI_IDLE);
  // What the person said the lane is for, when Auto-fill had nothing to go on.
  // Kept here, not in the dialog's body, so a project switch keeps it.
  const [aiHint, setAiHint] = useState("");
  // A newer run, a close, or a reset makes an answer still on its way stale.
  const aiSeqRef = useRef(0);

  const branchPattern = newLaneDefaults?.defaults.branchPattern ?? "";
  const branchVarConfigs = newLaneDefaults?.defaults.branchVars ?? NO_BRANCH_VARS;
  const customBranchVarNames = useMemo(() => extractCustomBranchVars(branchPattern), [branchPattern]);
  /** A pattern with custom variables names the branch, issue or not. */
  const patternNamesBranch = customBranchVarNames.length > 0;
  const resolvedBranchVars = useMemo(
    () => resolveDeterministicBranchVars({
      pattern: branchPattern,
      vars: branchVarConfigs,
      issue: linearIssue,
      explicitValues: typedBranchVars,
    }),
    [branchPattern, branchVarConfigs, linearIssue, typedBranchVars],
  );
  const typedBranchVarValues = useMemo(() => {
    const out: Record<string, string> = {};
    for (const name of customBranchVarNames) {
      const value = acceptBranchVarValue(branchVarConfigs[name], typedBranchVars[name]);
      if (value) out[name] = value;
    }
    return Object.keys(out).length ? out : null;
  }, [branchVarConfigs, customBranchVarNames, typedBranchVars]);

  // What the branch is called while it follows: an issue keeps its own branch
  // name unless the pattern has custom variables (then the pattern is the
  // project's rule); otherwise the project's pattern, rendered on the lane's machine.
  const followedBranchName = useMemo(() => {
    if (linearIssue && !patternNamesBranch) return resolveLinearIssueBranchName(linearIssue);
    const name = laneName.trim();
    if (!name) return "";
    if (branchPattern && !isSimpleLaneBranchPattern(branchPattern)) {
      return renderBranchPattern({
        pattern: branchPattern,
        slug: name,
        user: newLaneDefaults?.branchUser ?? null,
        values: resolvedBranchVars.values,
        vars: branchVarConfigs,
        fallback: newLaneDefaults?.defaults.branchFallback ?? null,
      }).branch;
    }
    const prefix = newLaneDefaults?.branchPrefix
      ?? renderLaneBranchPrefix(branchPattern, newLaneDefaults?.branchUser ?? null);
    return renderLaneBranchName(prefix, name);
  }, [branchPattern, branchVarConfigs, laneName, linearIssue, patternNamesBranch, newLaneDefaults, resolvedBranchVars.values]);

  /** The branch naming a request sends: a typed branch name wins over typed variables. */
  const branchNaming = useCallback((typedBranch: string): LaneBranchNaming => {
    if (typedBranch) return { branchName: typedBranch };
    return typedBranchVarValues ? { branchVars: typedBranchVarValues } : {};
  }, [typedBranchVarValues]);

  const reset = useCallback((initialValues?: Record<string, string> | null) => {
    setTypedBranchVars(initialValues ? { ...initialValues } : {});
    aiSeqRef.current += 1;
    setAiState(BRANCH_VARS_AI_IDLE);
    setAiHint("");
  }, []);

  const handleChange = useCallback((name: string, value: string) => {
    setTypedBranchVars((current) => ({ ...current, [name]: value }));
  }, []);

  /**
   * "Auto-fill": the lane's machine fills the variables from the lane name,
   * the issue and each variable's instruction. The answer goes into the
   * fields, so the person sees and can change it before creating; a value
   * they typed is never replaced.
   */
  const runAutoFill = useCallback(async (hint?: string) => {
    const pin = getPin();
    if (!pin) {
      setAiState({ running: false, error: "Connect a computer that has this project to auto-fill these.", notes: null });
      return;
    }
    const seq = ++aiSeqRef.current;
    setAiState({ running: true, error: null, notes: null });
    try {
      const result = await window.ade.agentChat.resolveBranchVars({
        promptHint: hint?.trim() || laneName.trim() || linearIssue?.title || "",
        issue: linearIssue,
        pattern: branchPattern || null,
        vars: branchVarConfigs,
        knownValues: typedBranchVarValues,
        modelId,
        provider,
      }, pin);
      if (aiSeqRef.current !== seq) return;
      if (result.source === "unavailable") {
        setAiState({ running: false, error: result.error || `${BRAND.NAME} couldn't reach an AI model to fill these.`, notes: null });
        return;
      }
      setTypedBranchVars((current) => {
        const next = { ...current };
        for (const [name, value] of Object.entries(result.values ?? {})) {
          // A typed value stays; a value the config already gives stays live (it follows the issue).
          if (current[name]?.trim() || value === resolvedBranchVars.values[name]) continue;
          next[name] = value;
        }
        return next;
      });
      setAiState({ running: false, error: null, notes: result.notes?.trim() || "Auto-filled. Edit any value before you create." });
    } catch (error) {
      if (aiSeqRef.current !== seq) return;
      setAiState({ running: false, error: plainErrorText(error, `${BRAND.NAME} couldn't auto-fill these.`), notes: null });
    }
  }, [branchPattern, branchVarConfigs, getPin, laneName, linearIssue, modelId, provider, resolvedBranchVars.values, typedBranchVarValues]);

  const branchVarsForDialog = useMemo<CreateLaneBranchVars | null>(() => {
    if (!patternNamesBranch) return null;
    return {
      fields: customBranchVarNames.map((name) => {
        const typed = typedBranchVars[name];
        return {
          name,
          config: branchVarConfigs[name],
          value: typed !== undefined ? typed : resolvedBranchVars.values[name] ?? "",
          auto: typed === undefined,
        };
      }),
      missingVars: resolvedBranchVars.missingVars,
      requiredMissing: resolvedBranchVars.requiredMissing,
      onChange: handleChange,
      ai: {
        ...aiState,
        needsHint: !laneName.trim() && !linearIssue,
        hint: aiHint,
        onHintChange: setAiHint,
        onRun: (hint?: string) => void runAutoFill(hint),
      },
    };
  }, [
    aiHint,
    aiState,
    branchVarConfigs,
    customBranchVarNames,
    handleChange,
    laneName,
    linearIssue,
    patternNamesBranch,
    resolvedBranchVars,
    runAutoFill,
    typedBranchVars,
  ]);

  return { followedBranchName, patternNamesBranch, branchNaming, branchVarsForDialog, reset };
}
