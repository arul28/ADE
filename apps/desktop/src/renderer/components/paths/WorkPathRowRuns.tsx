import { memo, useMemo, useState } from "react";
import type { OpenProjectBinding } from "../../../shared/types";
import type { WorkPathAction } from "../../../shared/workPaths";
import { useLatestCallback } from "../../lib/stableIdentity";
import { Dialog } from "../ui/dialog";
import { PathRunList } from "./PathRunBlock";
import { PathStepDetail } from "./PathStepDetail";
import {
  isWorkPathRunExpanded,
  openWorkPathPicker,
  setWorkPathRunExpanded,
  useChatWorkPathRuns,
  useWorkPathAct,
} from "./useWorkPathRuns";

/**
 * A chat's active Path runs, directly below its Work row: a thin container
 * around Neon's `PathRunList` and `PathStepDetail`. The list mounts this only
 * for a chat that has runs (`useWorkPathRunChats`), so a chat without runs
 * adds no DOM and no subscription. Every act goes to the chat's machine
 * through `pin`. "+ Run a Path" opens the shared picker host, which outlives
 * this block.
 */
export const WorkPathRowRuns = memo(function WorkPathRowRuns({ copyKey, pin, chatSessionId, laneId }: {
  copyKey: string;
  pin: OpenProjectBinding | null;
  chatSessionId: string;
  laneId: string | null;
}) {
  const runs = useChatWorkPathRuns(copyKey, chatSessionId);
  // Expanded state lives in a module map (it survives the row unmounting);
  // this counter re-renders after a toggle.
  const [toggles, setToggles] = useState(0);
  const expandedRunIds = useMemo(
    () => new Set(runs.filter((run) => isWorkPathRunExpanded(run.id)).map((run) => run.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runs, toggles],
  );
  const [openStep, setOpenStep] = useState<{ runId: string; stepId: string } | null>(null);
  const { act, busy, error, clearError } = useWorkPathAct(copyKey, pin, chatSessionId);
  // Stable handlers, so the list's memoized run items re-render only when their run changes.
  const onToggle = useLatestCallback((runId: string) => {
    setWorkPathRunExpanded(runId, !isWorkPathRunExpanded(runId));
    setToggles((value) => value + 1);
  });
  const onOpenStep = useLatestCallback((runId: string, stepId: string) => {
    clearError();
    setOpenStep({ runId, stepId });
  });
  const onRunPath = useLatestCallback(() => openWorkPathPicker({ pin, chatSessionId, laneId }));
  if (!runs.length) return null;
  const detailRun = openStep ? runs.find((run) => run.id === openStep.runId) ?? null : null;
  const closeStep = () => {
    if (busy) return;
    clearError();
    setOpenStep(null);
  };
  return (
    <div className="ade-work-path-runs" data-chat-session-id={chatSessionId}>
      <PathRunList runs={runs} expandedRunIds={expandedRunIds} onToggle={onToggle} onOpenStep={onOpenStep} onRunPath={onRunPath} />
      {detailRun && openStep ? (
        <Dialog
          open
          onOpenChange={(open) => { if (!open) closeStep(); }}
          title={detailRun.steps.find((step) => step.id === openStep.stepId)?.title ?? detailRun.pathName}
          hideHeader
          material="none"
          bodyPadding={false}
          size="lg"
          stopClickPropagation
        >
          <PathStepDetail
            run={detailRun}
            stepId={openStep.stepId}
            busy={busy}
            error={error}
            onAct={(action: WorkPathAction) => void act(detailRun.id, action)}
            onClose={closeStep}
          />
        </Dialog>
      ) : null}
    </div>
  );
});
