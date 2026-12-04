import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { X } from "@phosphor-icons/react";
import type {
  WorkPathRunView,
  WorkPathSource,
  WorkPathSummary,
} from "../../../shared/workPaths";
import "./paths.css";

export type PathPickerProps = {
  definitions: WorkPathSummary[];
  runs: WorkPathRunView[];
  busy: boolean;
  error: string | null;
  onStart: (pathId: string, bindings: Record<string, string>, digest: string) => void;
  onClose: () => void;
};

function sourceLabel(source: WorkPathSource): string {
  switch (source) {
    case "project":
      return "Project";
    case "user":
      return "User";
    case "marketplace":
      return "Marketplace";
    case "bundled":
      return "Bundled";
  }
}

function stepCount(definition: WorkPathSummary): number {
  return definition.steps?.length ?? definition.stepTitles.length;
}

function runOptionLabel(candidate: WorkPathRunView): string {
  const details: string[] = [
    `${candidate.doneCount} of ${candidate.steps.length} done`,
  ];
  if (candidate.status === "completed") details.push("completed");
  if (candidate.chatTitle) details.push(candidate.chatTitle);
  return `${candidate.pathName} (${details.join(", ")})`;
}

export function PathPicker({
  definitions,
  runs,
  busy,
  error,
  onStart,
  onClose,
}: PathPickerProps) {
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const firstValid = definitions.find((item) => !item.invalid);
    return firstValid?.id ?? definitions[0]?.id ?? null;
  });
  const [bindingsByPath, setBindingsByPath] = useState<Record<string, Record<string, string>>>({});
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return definitions;
    return definitions.filter(
      (item) =>
        item.name.toLowerCase().includes(needle) ||
        item.description.toLowerCase().includes(needle) ||
        sourceLabel(item.source).toLowerCase().includes(needle),
    );
  }, [definitions, query]);

  const selected = useMemo(() => {
    if (selectedId) {
      const exact = filtered.find((item) => item.id === selectedId);
      if (exact) return exact;
    }
    return filtered[0] ?? null;
  }, [filtered, selectedId]);

  const eligibleRunsByPathId = useMemo(() => {
    const map = new Map<string, WorkPathRunView[]>();
    for (const run of runs) {
      if (run.status === "cancelled") continue;
      const list = map.get(run.pathId) ?? [];
      list.push(run);
      map.set(run.pathId, list);
    }
    return map;
  }, [runs]);

  const { resolvedBindings, vanishedChoices } = useMemo(() => {
    const resolved: Record<string, string> = {};
    const vanished = new Set<string>();
    if (!selected) return { resolvedBindings: resolved, vanishedChoices: vanished };
    const saved = bindingsByPath[selected.id] ?? {};
    for (const neededId of selected.needsPaths) {
      const candidates = eligibleRunsByPathId.get(neededId) ?? [];
      const chosen = saved[neededId];
      if (chosen) {
        if (candidates.some((candidate) => candidate.id === chosen)) {
          resolved[neededId] = chosen;
        } else {
          vanished.add(neededId);
        }
      } else if (candidates.length === 1) {
        resolved[neededId] = candidates[0]!.id;
      }
    }
    return { resolvedBindings: resolved, vanishedChoices: vanished };
  }, [bindingsByPath, eligibleRunsByPathId, selected]);

  const missingBindings = selected
    ? selected.needsPaths.filter((neededId) => !resolvedBindings[neededId])
    : [];

  const canStart = Boolean(
    !busy && selected && !selected.invalid && missingBindings.length === 0,
  );

  const neededPathName = (neededId: string): string =>
    selected?.needsPathNames?.[neededId] ??
    definitions.find((item) => item.id === neededId)?.name ??
    neededId;

  const focusOption = (index: number) => {
    const target = filtered[index];
    if (!target) return;
    setSelectedId(target.id);
    optionRefs.current[index]?.focus();
  };

  const handleFilterKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (filtered.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusOption(0);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusOption(filtered.length - 1);
    }
  };

  const handleOptionKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (filtered.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusOption((index + 1) % filtered.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusOption((index - 1 + filtered.length) % filtered.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const current = filtered[index];
      if (current) setSelectedId(current.id);
    }
  };

  return (
    <section className="ade-path-surface" aria-label="Run a Path">
      <header className="ade-path-head">
        <div className="ade-path-head-text">
          <h2 className="ade-path-title">Run a Path</h2>
          <div className="ade-path-crumb">Start a guided set of steps on this chat</div>
        </div>
        <button type="button" className="ade-path-close" aria-label="Close" onClick={onClose}>
          <X size={13} weight="bold" />
        </button>
      </header>

      <div className="ade-path-picker-split">
        <aside className="ade-path-picker-rail">
          <input
            type="search"
            className="ade-path-input"
            placeholder="Filter Paths"
            aria-label="Filter Paths"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleFilterKeyDown}
          />

          {filtered.length === 0 ? (
            <div className="ade-path-empty">No Paths match your filter.</div>
          ) : (
            <div className="ade-path-picker-list" role="listbox" aria-label="Available Paths">
              {filtered.map((item, index) => {
                const isSelected = selected?.id === item.id;
                const count = stepCount(item);
                const hasWarning = Boolean(item.invalid) || item.missingSkills.length > 0;
                return (
                  <button
                    key={item.id}
                    ref={(node) => {
                      optionRefs.current[index] = node;
                    }}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className="ade-path-option"
                    onClick={() => setSelectedId(item.id)}
                    onKeyDown={(event) => handleOptionKeyDown(event, index)}
                  >
                    <span className="ade-path-option-top">
                      <span className="ade-path-option-name">{item.name}</span>
                      {hasWarning ? (
                        <span
                          className="ade-path-dot"
                          data-tone={item.invalid ? "crit" : "warn"}
                          title={item.invalid ? "Invalid Path" : "Missing skills"}
                        />
                      ) : null}
                    </span>
                    <span className="ade-path-option-meta">
                      {sourceLabel(item.source)} · {count} {count === 1 ? "step" : "steps"}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        <div className="ade-path-picker-preview">
          {error ? (
            <div className="ade-path-notice" data-tone="crit" role="alert">
              <strong>Could not start Path</strong>
              <span>{error}</span>
            </div>
          ) : null}

          {!selected ? (
            <div className="ade-path-empty">Select a Path to see its steps and requirements.</div>
          ) : (
            <>
              <div>
                <div className="ade-path-title-row">
                  <h3 className="ade-path-title">{selected.name}</h3>
                  <span className="ade-path-tag">{sourceLabel(selected.source)}</span>
                </div>
                {selected.description ? (
                  <p className="ade-path-desc">{selected.description}</p>
                ) : null}
              </div>

              {selected.invalid ? (
                <div className="ade-path-notice" data-tone="crit">
                  <strong>This Path cannot start</strong>
                  <span>{selected.invalid}</span>
                </div>
              ) : null}

              {selected.missingSkills.length > 0 ? (
                <div className="ade-path-notice" data-tone="warn">
                  <strong>
                    {selected.missingSkills.length === 1 ? "Missing skill: " : "Missing skills: "}
                    {selected.missingSkills.map((skill, index) => (
                      <span key={skill}>
                        {index > 0 ? ", " : ""}
                        <code>{skill}</code>
                      </span>
                    ))}
                  </strong>
                  <span>
                    This Path can start, but checks that use missing skills will stay blocked until
                    you install them.
                  </span>
                </div>
              ) : null}

              {selected.needsPaths.length > 0 ? (
                <div>
                  <div className="ade-path-section-label">
                    {selected.needsPaths.length === 1
                      ? "Required Path run"
                      : "Required Path runs"}
                  </div>
                  <div className="ade-path-binding-list">
                    {selected.needsPaths.map((neededId) => {
                      const label = neededPathName(neededId);
                      const candidates = eligibleRunsByPathId.get(neededId) ?? [];
                      const selectId = `ade-path-bind-${selected.id}-${neededId}`;
                      const value = resolvedBindings[neededId] ?? "";
                      const vanished = vanishedChoices.has(neededId);
                      return (
                        <div key={neededId} className="ade-path-binding-box">
                          <label className="ade-path-binding-label" htmlFor={selectId}>
                            {label}
                          </label>
                          {candidates.length > 0 ? (
                            <select
                              id={selectId}
                              className="ade-path-select"
                              disabled={busy}
                              value={value}
                              onChange={(event) => {
                                const chosen = event.target.value;
                                setBindingsByPath((prev) => ({
                                  ...prev,
                                  [selected.id]: {
                                    ...(prev[selected.id] ?? {}),
                                    [neededId]: chosen,
                                  },
                                }));
                              }}
                            >
                              {!value ? (
                                <option value="" disabled>
                                  Choose a run...
                                </option>
                              ) : null}
                              {candidates.map((candidate) => (
                                <option key={candidate.id} value={candidate.id}>
                                  {runOptionLabel(candidate)}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span className="ade-path-binding-hint">
                              No eligible run of {label} found on this machine and project. Start
                              one first.
                            </span>
                          )}
                          {vanished ? (
                            <span className="ade-path-binding-hint" data-tone="warn" role="alert">
                              The run you chose is no longer available. Choose another.
                            </span>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <div>
                <div className="ade-path-section-label">Steps</div>
                <ol className="ade-path-preview-steps">
                  {selected.steps && selected.steps.length > 0
                    ? selected.steps.map((step, index) => {
                        const missing = step.missingSkills ?? [];
                        const needs = step.needsPaths ?? [];
                        return (
                          <li key={step.id}>
                            <span className="ade-path-preview-num">{index + 1}</span>
                            <span>{step.title}</span>
                            {missing.length > 0 ? (
                              <span className="ade-path-preview-sub" data-tone="warn">
                                Missing {missing.join(", ")}
                              </span>
                            ) : needs.length > 0 ? (
                              <span className="ade-path-preview-sub">
                                Needs {needs.map(neededPathName).join(", ")}
                              </span>
                            ) : (
                              <span className="ade-path-preview-sub">
                                {step.checks.length}{" "}
                                {step.checks.length === 1 ? "check" : "checks"}
                              </span>
                            )}
                          </li>
                        );
                      })
                    : selected.stepTitles.map((title, index) => (
                        <li key={`${index}-${title}`}>
                          <span className="ade-path-preview-num">{index + 1}</span>
                          <span>{title}</span>
                          <span />
                        </li>
                      ))}
                </ol>
              </div>
            </>
          )}
        </div>
      </div>

      <footer className="ade-path-picker-foot">
        <button
          type="button"
          className="ade-path-btn"
          data-variant="ghost"
          disabled={busy}
          onClick={onClose}
        >
          Cancel
        </button>
        <button
          type="button"
          className="ade-path-btn"
          data-variant="primary"
          disabled={!canStart}
          onClick={() => {
            if (selected) onStart(selected.id, resolvedBindings, selected.digest);
          }}
        >
          {busy ? "Starting..." : "Start Path"}
        </button>
      </footer>
    </section>
  );
}
