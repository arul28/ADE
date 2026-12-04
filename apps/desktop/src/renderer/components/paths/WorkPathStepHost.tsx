import { useEffect, useMemo } from "react";
import type { WorkPathAction } from "../../../shared/workPaths";
import { Dialog } from "../ui/dialog";
import { PathStepDetail } from "./PathStepDetail";
import {
  openWorkPathStep,
  useChatWorkPathRuns,
  useWorkPathAct,
  useWorkPathRunChats,
  useWorkPathStepTarget,
} from "./useWorkPathRuns";

/**
 * Draws the step detail opened from a run under a Work row. Mounted once, with
 * the Work row menu, so the detail survives the row remounting and the step
 * completing. Every act goes to the run's machine through the row's pin.
 */
export function WorkPathStepHost() {
  const target = useWorkPathStepTarget();
  if (!target) return null;
  return <WorkPathStepDialog key={`${target.copyKey}:${target.runId}:${target.stepId}`} />;
}

function WorkPathStepDialog() {
  const target = useWorkPathStepTarget()!;
  const { copyKey, pin, chatSessionId, runId, stepId } = target;
  // Keeps the run's copy loaded while the detail is open, even if its row unmounts.
  useWorkPathRunChats(useMemo(() => [pin], [pin?.key])); // eslint-disable-line react-hooks/exhaustive-deps
  const runs = useChatWorkPathRuns(copyKey, chatSessionId);
  const run = runs.find((candidate) => candidate.id === runId) ?? null;
  const { act, busy, error, clearError } = useWorkPathAct(copyKey, pin, chatSessionId);
  const close = () => {
    if (busy) return;
    clearError();
    openWorkPathStep(null);
  };
  // The run left the copy (cancelled, or a reread dropped a finished run): the
  // detail closes for good rather than coming back if the run returns.
  useEffect(() => {
    if (!run) openWorkPathStep(null);
  }, [run]);
  if (!run) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) close(); }}
      title={run.steps.find((step) => step.id === stepId)?.title ?? run.pathName}
      hideHeader
      material="none"
      bodyPadding={false}
      size="lg"
      stopClickPropagation
    >
      <PathStepDetail
        run={run}
        stepId={stepId}
        busy={busy}
        error={error}
        onAct={(action: WorkPathAction) => void act(run.id, action)}
        onClose={close}
      />
    </Dialog>
  );
}
