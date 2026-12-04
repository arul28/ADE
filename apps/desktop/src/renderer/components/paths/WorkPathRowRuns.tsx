import { memo, useMemo, useState } from "react";
import type { OpenProjectBinding } from "../../../shared/types";
import { useLatestCallback } from "../../lib/stableIdentity";
import { PathRunList } from "./PathRunBlock";
import {
  isWorkPathRunExpanded,
  openWorkPathPicker,
  openWorkPathStep,
  setWorkPathRunExpanded,
  useChatWorkPathRuns,
} from "./useWorkPathRuns";

/**
 * A chat's active Path runs, directly below its Work row: a thin container
 * around Neon's `PathRunList`; a step opens in `WorkPathStepHost`. The list mounts this only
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
  // Stable handlers, so the list's memoized run items re-render only when their run changes.
  const onToggle = useLatestCallback((runId: string) => {
    setWorkPathRunExpanded(runId, !isWorkPathRunExpanded(runId));
    setToggles((value) => value + 1);
  });
  // The detail is drawn by the shared host, so it outlives this row.
  const onOpenStep = useLatestCallback((runId: string, stepId: string) => {
    openWorkPathStep({ copyKey, pin, chatSessionId, runId, stepId });
  });
  const onRunPath = useLatestCallback(() => openWorkPathPicker({ pin, chatSessionId, laneId }));
  if (!runs.length) return null;
  return (
    <div className="ade-work-path-runs" data-chat-session-id={chatSessionId}>
      <PathRunList runs={runs} expandedRunIds={expandedRunIds} onToggle={onToggle} onOpenStep={onOpenStep} onRunPath={onRunPath} />
    </div>
  );
});
