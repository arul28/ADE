import React, { useCallback } from "react";
import {
  ArrowsClockwise,
  CaretDown,
  CaretRight,
  Check,
  Circle,
  Lock,
  Plus,
  Warning,
  XCircle,
} from "@phosphor-icons/react";
import type { WorkPathRunView, WorkPathStepStatus } from "../../../shared/workPaths";
import "./paths.css";

export type PathRunBlockProps = {
  run: WorkPathRunView;
  expanded: boolean;
  onToggle: () => void;
  onOpenStep: (stepId: string) => void;
};

export type PathRunListProps = {
  runs: WorkPathRunView[];
  expandedRunIds: ReadonlySet<string>;
  onToggle: (runId: string) => void;
  onOpenStep: (runId: string, stepId: string) => void;
  onRunPath?: () => void;
};

type RunDotTone = "ok" | "warn" | "crit" | "accent" | "muted";

function runDotTone(run: WorkPathRunView): RunDotTone {
  if (run.status === "completed") return "ok";
  if (run.status === "cancelled") return "muted";
  if (run.steps.some((step) => step.status === "failed" || step.status === "blocked")) return "crit";
  if (run.steps.some((step) => step.status === "stale")) return "warn";
  const waitingOnPerson = run.steps.some(
    (step) =>
      step.status === "ready" &&
      step.checks.some((check) => check.status === "pending" && check.unblockedBy === "person"),
  );
  if (waitingOnPerson) return "warn";
  if (run.steps.some((step) => step.status === "ready")) return "accent";
  return "muted";
}

function runSummaryLine(run: WorkPathRunView): string | null {
  if (run.status === "completed") return "All steps complete";
  if (run.status === "cancelled") return "Cancelled";
  const current =
    (run.currentStepId ? run.steps.find((step) => step.id === run.currentStepId) : undefined) ??
    run.steps.find((step) => step.status !== "done");
  if (!current) return null;
  return current.reason ?? current.title;
}

function stepStatusWord(status: WorkPathStepStatus): string {
  switch (status) {
    case "done":
      return "Done";
    case "ready":
      return "Ready";
    case "stale":
      return "Needs recheck";
    case "failed":
      return "Failed";
    case "blocked":
      return "Blocked";
    case "locked":
      return "Locked";
  }
}

function StepIcon({ status }: { status: WorkPathStepStatus }) {
  switch (status) {
    case "done":
      return <Check size={12} weight="bold" />;
    case "stale":
      return <ArrowsClockwise size={12} weight="bold" />;
    case "failed":
      return <XCircle size={12} weight="bold" />;
    case "blocked":
      return <Warning size={12} weight="bold" />;
    case "ready":
      return <Circle size={10} weight="fill" />;
    case "locked":
      return <Lock size={11} weight="regular" />;
  }
}

export const PathRunBlock = React.memo(function PathRunBlock({
  run,
  expanded,
  onToggle,
  onOpenStep,
}: PathRunBlockProps) {
  const tone = runDotTone(run);
  const summary = expanded ? null : runSummaryLine(run);

  return (
    <div className="ade-path-run-block">
      <button
        type="button"
        className="ade-path-run-head"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <span className="ade-path-chevron" aria-hidden="true">
          {expanded ? <CaretDown size={11} weight="bold" /> : <CaretRight size={11} weight="bold" />}
        </span>
        <span className="ade-path-name" title={run.pathName}>
          {run.pathName}
        </span>
        <span className="ade-path-count">
          {run.doneCount} of {run.steps.length}
        </span>
        <span className="ade-path-dot" data-tone={tone} aria-hidden="true" />
      </button>

      {summary ? (
        <div className="ade-path-run-sub" title={summary}>
          {summary}
        </div>
      ) : null}

      {expanded ? (
        <div className="ade-path-steps">
          {run.steps.map((step) => {
            const ariaLabel = [step.title, stepStatusWord(step.status), step.reason]
              .filter(Boolean)
              .join(", ");
            return (
              <button
                key={step.id}
                type="button"
                className="ade-path-step-row"
                data-status={step.status}
                aria-label={ariaLabel}
                onClick={() => onOpenStep(step.id)}
              >
                <span className="ade-path-step-icon" data-status={step.status} aria-hidden="true">
                  <StepIcon status={step.status} />
                </span>
                <span className="ade-path-step-title" title={step.title}>
                  {step.title}
                </span>
                {step.reason ? (
                  <span className="ade-path-step-reason" title={step.reason}>
                    {step.reason}
                  </span>
                ) : (
                  <span />
                )}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
});

type PathRunListItemProps = {
  run: WorkPathRunView;
  expanded: boolean;
  onToggleRun: (runId: string) => void;
  onOpenRunStep: (runId: string, stepId: string) => void;
};

const PathRunListItem = React.memo(function PathRunListItem({
  run,
  expanded,
  onToggleRun,
  onOpenRunStep,
}: PathRunListItemProps) {
  const handleToggle = useCallback(() => onToggleRun(run.id), [onToggleRun, run.id]);
  const handleOpenStep = useCallback(
    (stepId: string) => onOpenRunStep(run.id, stepId),
    [onOpenRunStep, run.id],
  );

  return (
    <PathRunBlock
      run={run}
      expanded={expanded}
      onToggle={handleToggle}
      onOpenStep={handleOpenStep}
    />
  );
});

export function PathRunList({
  runs,
  expandedRunIds,
  onToggle,
  onOpenStep,
  onRunPath,
}: PathRunListProps) {
  if (runs.length === 0) return null;

  return (
    <div className="ade-path-runs-stack">
      {runs.map((run) => (
        <PathRunListItem
          key={run.id}
          run={run}
          expanded={expandedRunIds.has(run.id)}
          onToggleRun={onToggle}
          onOpenRunStep={onOpenStep}
        />
      ))}

      {onRunPath ? (
        <button type="button" className="ade-path-run-foot" onClick={onRunPath}>
          <Plus size={11} weight="bold" aria-hidden="true" />
          Run a Path
        </button>
      ) : null}
    </div>
  );
}
