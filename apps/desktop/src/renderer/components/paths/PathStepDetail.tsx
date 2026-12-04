import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "@phosphor-icons/react";
import { BRAND } from "../../../shared/brand";
import type {
  WorkPathAction,
  WorkPathCheckResult,
  WorkPathCheckStatus,
  WorkPathCheckView,
  WorkPathCoverage,
  WorkPathDocumentName,
  WorkPathRunView,
  WorkPathStepView,
} from "../../../shared/workPaths";
import "./paths.css";

export type PathStepDetailProps = {
  run: WorkPathRunView;
  stepId: string;
  busy: boolean;
  error: string | null;
  onAct: (act: WorkPathAction) => void;
  onClose: () => void;
};

type TagTone = "ok" | "warn" | "crit" | "accent" | "neutral";
type ReasonKind = "waive" | "notApplicable";
type OpenReasonForm = { checkId: string; kind: ReasonKind };

function stepTag(step: WorkPathStepView): { label: string; tone: TagTone } {
  switch (step.status) {
    case "done":
      return { label: "Done", tone: "ok" };
    case "stale":
      return { label: "Needs recheck", tone: "warn" };
    case "failed":
      return { label: "Failed", tone: "crit" };
    case "blocked":
      return { label: "Blocked", tone: "crit" };
    case "locked":
      return { label: "Locked", tone: "neutral" };
    case "ready": {
      const waitingOnYou = step.checks.some(
        (check) => check.status === "pending" && check.unblockedBy === "person",
      );
      return waitingOnYou
        ? { label: "Waiting on you", tone: "accent" }
        : { label: "Open", tone: "accent" };
    }
  }
}

function checkTag(check: WorkPathCheckView): { label: string; tone: TagTone } {
  const status: WorkPathCheckStatus = check.status;
  switch (status) {
    case "passed":
      return { label: "Passed", tone: "ok" };
    case "stale":
      return { label: "Needs recheck", tone: "warn" };
    case "failed":
      return { label: "Failed", tone: "crit" };
    case "blocked":
      return { label: "Blocked", tone: "crit" };
    case "waived":
      return { label: "Waived", tone: "neutral" };
    case "not-applicable":
      return { label: "Not applicable", tone: "neutral" };
    case "pending":
      return check.unblockedBy === "person"
        ? { label: "Waiting on you", tone: "accent" }
        : { label: "Pending", tone: "neutral" };
  }
}

function needsLabel(unblockedBy: WorkPathCheckView["unblockedBy"]): string {
  switch (unblockedBy) {
    case "person":
      return "you";
    case "agent":
      return "the agent";
    case "daex":
      return BRAND.NAME;
  }
}

function actorLabel(result: WorkPathCheckResult): string {
  if (result.by.kind === "person") return result.by.label || "You";
  if (result.by.kind === "daex") return result.by.label || BRAND.NAME;
  return result.by.label || "Agent";
}

function outcomeLabel(outcome: WorkPathCheckResult["outcome"]): string {
  switch (outcome) {
    case "passed":
      return "Passed";
    case "failed":
      return "Failed";
    case "waived":
      return "Waived";
    case "not-applicable":
      return "Not applicable";
  }
}

function formatClockTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

function primaryFingerprintLabel(result: WorkPathCheckResult): string | null {
  const labels = result.labels;
  if (labels) {
    const order: WorkPathCoverage[] = ["code", "scope", "design", "proof"];
    for (const key of order) {
      const value = labels[key];
      if (value) return value;
    }
  }
  const firstFp = Object.values(result.fingerprints).find(Boolean);
  return firstFp ? firstFp.slice(0, 7) : null;
}

export function PathStepDetail({
  run,
  stepId,
  busy,
  error,
  onAct,
  onClose,
}: PathStepDetailProps) {
  const [openReasonForm, setOpenReasonForm] = useState<OpenReasonForm | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [openNoteCheckId, setOpenNoteCheckId] = useState<string | null>(null);
  const [approvalNotes, setApprovalNotes] = useState<Record<string, string>>({});
  const [copiedCheckId, setCopiedCheckId] = useState<string | null>(null);

  const wasBusyRef = useRef(busy);
  const pendingCloseRef = useRef<{ checkId: string; target: "reason" | "note" } | null>(null);

  useEffect(() => {
    if (wasBusyRef.current && !busy) {
      const pending = pendingCloseRef.current;
      pendingCloseRef.current = null;
      if (!error && pending) {
        if (pending.target === "reason") {
          setOpenReasonForm((current) => (current?.checkId === pending.checkId ? null : current));
          setReasons((prev) => {
            const next = { ...prev };
            delete next[pending.checkId];
            return next;
          });
        } else {
          setOpenNoteCheckId((current) => (current === pending.checkId ? null : current));
          setApprovalNotes((prev) => {
            const next = { ...prev };
            delete next[pending.checkId];
            return next;
          });
        }
      }
    }
    wasBusyRef.current = busy;
  }, [busy, error]);

  const stepIndex = run.steps.findIndex((item) => item.id === stepId);
  const step = stepIndex >= 0 ? run.steps[stepIndex] : null;

  const historyEntries = useMemo(() => {
    if (!step) return [];
    const entries = step.checks.flatMap((check) =>
      check.history.map((result, index) => ({
        key: `${check.id}-${index}-${result.at}`,
        checkTitle: check.title,
        result,
      })),
    );
    entries.sort((a, b) => a.result.at.localeCompare(b.result.at));
    return entries;
  }, [step]);

  const relevantDocs = useMemo(() => {
    if (!step) return [];
    const docNames = new Set<WorkPathDocumentName>();
    for (const check of step.checks) {
      for (const cov of check.covers ?? []) {
        if (cov === "scope" || cov === "design") docNames.add(cov);
      }
    }
    return [...docNames]
      .map((name) => ({ name, doc: run.documents[name] }))
      .filter(
        (
          entry,
        ): entry is {
          name: WorkPathDocumentName;
          doc: NonNullable<WorkPathRunView["documents"][WorkPathDocumentName]>;
        } => Boolean(entry.doc),
      );
  }, [run.documents, step]);

  if (!step) {
    return (
      <section className="ade-path-surface" aria-label="Step detail">
        <header className="ade-path-head">
          <div className="ade-path-head-text">
            <div className="ade-path-crumb">{run.pathName}</div>
            <h2 className="ade-path-title">Step not found</h2>
          </div>
          <button type="button" className="ade-path-close" aria-label="Close" onClick={onClose}>
            <X size={13} weight="bold" />
          </button>
        </header>
      </section>
    );
  }

  const badge = stepTag(step);
  const staleDetails = step.checks
    .filter((check) => check.status === "stale")
    .map(
      (check) =>
        check.staleDetail ||
        (check.staleBecause?.length
          ? `${check.title}: ${check.staleBecause.join(", ")} changed`
          : null),
    )
    .filter((line): line is string => Boolean(line));
  // A stale step with one stale check: its sentence goes in the banner only.
  // Several: the banner is the short title and each check keeps its own line.
  const staleCheckCount = step.checks.filter((check) => check.status === "stale").length;
  // A locked step shows no banner, so its stale check keeps its own line.
  const bannerCarriesStaleDetail = step.status === "stale" && staleCheckCount <= 1;

  return (
    <section className="ade-path-surface" aria-label={`${step.title} details`}>
      <header className="ade-path-head">
        <div className="ade-path-head-text">
          <div className="ade-path-crumb">
            {run.pathName} · Step {stepIndex + 1} of {run.steps.length}
          </div>
          <div className="ade-path-title-row">
            <h2 className="ade-path-title">{step.title}</h2>
            <span className="ade-path-tag" data-tone={badge.tone}>
              {badge.label}
            </span>
          </div>
        </div>
        <button type="button" className="ade-path-close" aria-label="Close" onClick={onClose}>
          <X size={13} weight="bold" />
        </button>
      </header>

      <div className="ade-path-body">
        {error ? (
          <div className="ade-path-notice" data-tone="crit" role="alert">
            <strong>Action failed</strong>
            <span>{error}</span>
          </div>
        ) : null}

        {step.messageError ? (
          <div className="ade-path-notice" data-tone="warn" role="status">
            <span>{step.messageError}</span>
          </div>
        ) : null}

        {step.status === "stale" ? (
          <div className="ade-path-notice" data-tone="warn">
            <strong>{step.reason ?? "Needs recheck"}</strong>
            {!bannerCarriesStaleDetail ? null : staleDetails.length > 0 ? (
              staleDetails.map((line, index) => <span key={index}>{line}</span>)
            ) : (
              <span>
                Something this step checked changed since it last passed. Downstream steps stay
                locked until it passes again.
              </span>
            )}
          </div>
        ) : null}

        {step.status === "locked" && step.waitingOn.length > 0 ? (
          <div className="ade-path-notice">
            <strong>Waiting on earlier steps</strong>
            <span>
              {step.waitingOn
                .map((item) =>
                  item.runId === run.id ? item.stepTitle : `${item.pathName}: ${item.stepTitle}`,
                )
                .join(", ")}
            </span>
          </div>
        ) : null}

        {step.instructions || (step.skills && step.skills.length > 0) ? (
          <div>
            <div className="ade-path-section-label">Instructions</div>
            {step.instructions ? <p className="ade-path-instructions">{step.instructions}</p> : null}
            {step.skills && step.skills.length > 0 ? (
              <div className="ade-path-chips">
                {step.skills.map((skill) => (
                  <span key={skill} className="ade-path-mono-chip">
                    /{skill}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {relevantDocs.length > 0 ? (
          <div className="ade-path-doc-list">
            {relevantDocs.map(({ name, doc }) => (
              <details key={name} className="ade-path-doc-viewer">
                <summary className="ade-path-doc-pill">
                  <span>Saved document:</span>
                  <code>{name}</code>
                  <span className="ade-path-doc-time">updated {formatClockTime(doc.updatedAt)}</span>
                </summary>
                <pre className="ade-path-doc-body">{doc.text}</pre>
              </details>
            ))}
          </div>
        ) : null}

        <div>
          <div className="ade-path-section-label">Checks</div>
          <div className="ade-path-checks">
            {step.checks.map((check) => {
              const statusBadge = checkTag(check);
              const allowed = check.personActions ?? [];
              const canApprove = allowed.includes("approve");
              const canReject = allowed.includes("reject");
              const canRecheckAction = allowed.includes("recheck");
              const canWaive = allowed.includes("waive");
              const canNotApplicable = allowed.includes("notApplicable");
              const canAddNote = canApprove || canReject;
              const activeReasonKind =
                openReasonForm?.checkId === check.id ? openReasonForm.kind : null;
              const reasonOpen =
                (activeReasonKind === "waive" && canWaive) ||
                (activeReasonKind === "notApplicable" && canNotApplicable);
              const noteOpen = canAddNote && openNoteCheckId === check.id;
              const reasonValue = reasons[check.id] ?? "";
              const approvalNote = approvalNotes[check.id] ?? "";

              return (
                <div key={check.id} className="ade-path-check">
                  <div className="ade-path-check-top">
                    <span className="ade-path-check-title">
                      {check.title}
                      {check.optional ? (
                        <span className="ade-path-check-optional">Optional</span>
                      ) : null}
                    </span>
                    <span className="ade-path-tag" data-tone={statusBadge.tone}>
                      {statusBadge.label}
                    </span>
                  </div>

                  <div className="ade-path-check-meta">
                    <span>
                      Needs: <b>{needsLabel(check.unblockedBy)}</b>
                    </span>
                    {check.covers && check.covers.length > 0 ? (
                      <span>
                        Covers: <b>{check.covers.join(", ")}</b>
                      </span>
                    ) : null}
                    {check.type === "script" && check.run ? (
                      <span>
                        Command: <code>{check.run}</code>
                      </span>
                    ) : null}
                    {check.type === "skill" && check.skill ? (
                      <span>
                        Skill: <code>/{check.skill}</code>
                      </span>
                    ) : null}
                    {check.type === "proof" && check.minProof ? (
                      <span>
                        Minimum: <b>{check.minProof}</b>
                      </span>
                    ) : null}
                  </div>

                  {check.status === "stale" && check.staleDetail && !bannerCarriesStaleDetail ? (
                    <p className="ade-path-check-note" data-tone="warn">
                      {check.staleDetail}
                    </p>
                  ) : null}

                  {check.status === "blocked" && check.blockedReason ? (
                    <p className="ade-path-check-note" data-tone="crit">
                      {check.blockedReason}
                    </p>
                  ) : null}

                  {check.status === "failed" && check.failureReason ? (
                    <p className="ade-path-check-note" data-tone="crit">
                      {check.failureReason}
                    </p>
                  ) : null}

                  {check.latest ? (
                    <p className="ade-path-check-note">
                      {outcomeLabel(check.latest.outcome)} at {formatClockTime(check.latest.at)} by{" "}
                      {actorLabel(check.latest)}
                      {check.latest.note ? `: ${check.latest.note}` : ""}
                      {check.latest.evidence && check.latest.evidence.length > 0
                        ? ` (${check.latest.evidence.length} proof ${
                            check.latest.evidence.length === 1 ? "item" : "items"
                          })`
                        : ""}
                    </p>
                  ) : null}

                  {check.latest?.detail ? (
                    <pre className="ade-path-check-detail">{check.latest.detail}</pre>
                  ) : null}

                  {check.unblockedBy === "agent" && check.reportCommand ? (
                    <div className="ade-path-report-cmd">
                      <span className="ade-path-report-cmd-label">The agent reports this with</span>
                      <div className="ade-path-report-cmd-row">
                        <code title={check.reportCommand}>{check.reportCommand}</code>
                        <button
                          type="button"
                          className="ade-path-btn"
                          onClick={() => {
                            void navigator.clipboard?.writeText(check.reportCommand!);
                            setCopiedCheckId(check.id);
                          }}
                        >
                          {copiedCheckId === check.id ? "Copied" : "Copy"}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {allowed.length > 0 ? (
                    <div className="ade-path-actions">
                      {canApprove ? (
                        <button
                          type="button"
                          className="ade-path-btn"
                          data-variant="primary"
                          disabled={busy}
                          onClick={() => {
                            if (noteOpen) pendingCloseRef.current = { checkId: check.id, target: "note" };
                            onAct({
                              type: "approve",
                              stepId: step.id,
                              checkId: check.id,
                              note: approvalNote.trim() || undefined,
                            });
                          }}
                        >
                          Approve
                        </button>
                      ) : null}

                      {canReject ? (
                        <button
                          type="button"
                          className="ade-path-btn"
                          disabled={busy}
                          onClick={() => {
                            if (noteOpen) pendingCloseRef.current = { checkId: check.id, target: "note" };
                            onAct({
                              type: "reject",
                              stepId: step.id,
                              checkId: check.id,
                              note: approvalNote.trim() || undefined,
                            });
                          }}
                        >
                          Send back
                        </button>
                      ) : null}

                      {canAddNote ? (
                        <button
                          type="button"
                          className="ade-path-btn"
                          data-variant="ghost"
                          disabled={busy}
                          onClick={() =>
                            setOpenNoteCheckId((current) =>
                              current === check.id ? null : check.id,
                            )
                          }
                        >
                          {noteOpen ? "Hide note" : "Add a note"}
                        </button>
                      ) : null}

                      {canRecheckAction ? (
                        <button
                          type="button"
                          className="ade-path-btn"
                          disabled={busy}
                          onClick={() =>
                            onAct({
                              type: "recheck",
                              stepId: step.id,
                              checkId: check.id,
                            })
                          }
                        >
                          Recheck
                        </button>
                      ) : null}

                      {canNotApplicable ? (
                        <button
                          type="button"
                          className="ade-path-btn"
                          data-variant="ghost"
                          disabled={busy}
                          onClick={() =>
                            setOpenReasonForm((current) =>
                              current?.checkId === check.id && current.kind === "notApplicable"
                                ? null
                                : { checkId: check.id, kind: "notApplicable" },
                            )
                          }
                        >
                          Not applicable
                        </button>
                      ) : null}

                      {canWaive ? (
                        <button
                          type="button"
                          className="ade-path-btn"
                          data-variant="ghost"
                          disabled={busy}
                          onClick={() =>
                            setOpenReasonForm((current) =>
                              current?.checkId === check.id && current.kind === "waive"
                                ? null
                                : { checkId: check.id, kind: "waive" },
                            )
                          }
                        >
                          Waive
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {noteOpen ? (
                    <div className="ade-path-drawer">
                      <input
                        type="text"
                        className="ade-path-input"
                        placeholder="Add a note for the agent (optional)"
                        aria-label={`Note for ${check.title}`}
                        value={approvalNote}
                        disabled={busy}
                        onChange={(event) =>
                          setApprovalNotes((prev) => ({
                            ...prev,
                            [check.id]: event.target.value,
                          }))
                        }
                        onKeyDown={(event) => {
                          if (event.key === "Escape") {
                            event.stopPropagation();
                            setOpenNoteCheckId(null);
                          }
                        }}
                      />
                    </div>
                  ) : null}

                  {reasonOpen && activeReasonKind ? (
                    <div className="ade-path-drawer">
                      <input
                        type="text"
                        className="ade-path-input"
                        placeholder={
                          activeReasonKind === "waive"
                            ? "Reason to waive (required)"
                            : "Reason it does not apply (required)"
                        }
                        aria-label={
                          activeReasonKind === "waive"
                            ? `Reason to waive ${check.title}`
                            : `Reason ${check.title} is not applicable`
                        }
                        value={reasonValue}
                        disabled={busy}
                        onChange={(event) =>
                          setReasons((prev) => ({ ...prev, [check.id]: event.target.value }))
                        }
                        onKeyDown={(event) => {
                          if (event.key === "Escape") {
                            event.stopPropagation();
                            setOpenReasonForm(null);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="ade-path-btn"
                        disabled={busy || !reasonValue.trim()}
                        onClick={() => {
                          pendingCloseRef.current = { checkId: check.id, target: "reason" };
                          onAct({
                            type: activeReasonKind,
                            stepId: step.id,
                            checkId: check.id,
                            reason: reasonValue.trim(),
                          });
                        }}
                      >
                        {activeReasonKind === "waive" ? "Confirm waive" : "Mark not applicable"}
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        {historyEntries.length > 0 ? (
          <div>
            <div className="ade-path-section-label">History</div>
            <div className="ade-path-history">
              {historyEntries.map(({ key, checkTitle, result }) => {
                const label = primaryFingerprintLabel(result);
                return (
                  <div key={key} className="ade-path-history-row">
                    <span className="ade-path-history-time">{formatClockTime(result.at)}</span>
                    <div className="ade-path-history-main">
                      <strong>{actorLabel(result)}</strong> ·{" "}
                      <span className="ade-path-outcome" data-outcome={result.outcome}>
                        {outcomeLabel(result.outcome)}
                      </span>
                      {step.checks.length > 1 ? ` · ${checkTitle}` : ""}
                      {result.note ? ` · ${result.note}` : ""}
                    </div>
                    {label ? (
                      <span className="ade-path-history-label" title={label}>
                        {label}
                      </span>
                    ) : (
                      <span />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
