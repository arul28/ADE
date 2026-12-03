/**
 * Shared "Projects" (`ProjectsScope`) picker for connected apps and MCP servers:
 * - Uses `ScopeMenuShell` (three-way `.kit-seg` All | Only | All but)
 * - Lists account projects (with current project first & marked)
 * - Preserves removed/unknown project keys as "Removed project" with Remove
 * - Optional "Personal chats & Scouts" checkbox (hidden on vendor MCP pages
 *   where personal chats do not load registry servers)
 * - Refuses empty "Only" when personal chats are also off
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { ChatCircle, Check, FolderSimple } from "@phosphor-icons/react";
import {
  findProjectOption,
  formatProjectsLabel,
  normalizeProjectsScope,
  projectsScopeAllowsPersonalChats,
  type ProjectScopeOption,
  type ProjectsScope,
  type ProjectsScopeMode,
} from "../../../../shared/whereScope";
import { ScopeMenuShell } from "./ScopePickerShared";

const PROJECT_MODES = [
  ["all", "All"],
  ["only", "Only"],
  ["except", "All but"],
] as const;

export function ProjectScopePicker({
  value,
  projects,
  loading = false,
  error,
  disabled,
  inDialog = false,
  hidePersonalChats = false,
  onChange,
}: {
  value: ProjectsScope;
  projects: readonly ProjectScopeOption[];
  loading?: boolean;
  error?: string | null;
  disabled?: boolean;
  inDialog?: boolean;
  hidePersonalChats?: boolean;
  onChange: (next: ProjectsScope) => void;
}) {
  const normalized = useMemo(() => normalizeProjectsScope(value), [value]);
  const [open, setOpen] = useState(false);
  const [draftMode, setDraftMode] = useState<ProjectsScopeMode>(normalized.mode);
  const [draftProjects, setDraftProjects] = useState<string[]>(normalized.projects);
  const [draftPersonal, setDraftPersonal] = useState<boolean>(projectsScopeAllowsPersonalChats(normalized));
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const effectivePersonal = hidePersonalChats ? false : draftPersonal;
  const label = loading && projects.length === 0
    ? "Loading…"
    : formatProjectsLabel(
        hidePersonalChats ? { ...normalized, personalChats: normalized.mode !== "only" } : normalized,
        projects,
      );

  useEffect(() => {
    if (!open) {
      setDraftMode(normalized.mode);
      setDraftProjects(normalized.projects);
      setDraftPersonal(projectsScopeAllowsPersonalChats(normalized));
    }
  }, [open, normalized]);

  // Never show "Removed project" while the project list is loading or unavailable.
  const removedKeys = useMemo(
    () => (loading || error ? [] : draftProjects.filter((key) => !findProjectOption(projects, key))),
    [draftProjects, error, loading, projects],
  );

  const projectMatches = (proj: ProjectScopeOption, list: readonly string[]): boolean => {
    const keys = [proj.key, ...(proj.aliases ?? [])].map((k) => k.toLowerCase());
    return keys.some((k) => list.includes(k));
  };

  const commit = (mode: ProjectsScopeMode, list: string[], personal: boolean) => {
    const allowPersonal = hidePersonalChats ? mode !== "only" : personal;
    if (mode === "only" && list.length === 0 && (hidePersonalChats || !allowPersonal)) return;
    if (mode === "all" || (mode === "except" && list.length === 0)) {
      onChange({ mode: "all", projects: [], personalChats: allowPersonal });
      return;
    }
    onChange({ mode, projects: list, personalChats: allowPersonal });
  };

  const isTicked = (proj: ProjectScopeOption): boolean => {
    if (draftMode === "all") return true;
    const hit = projectMatches(proj, draftProjects);
    return draftMode === "only" ? hit : !hit;
  };

  const switchMode = (nextMode: ProjectsScopeMode) => {
    if (nextMode === draftMode) return;
    if (nextMode === "all") {
      setDraftMode("all");
      setDraftProjects([]);
      commit("all", [], draftPersonal);
      return;
    }
    if (nextMode === "only") {
      const ticked = projects.filter((p) => isTicked(p)).map((p) => p.key.toLowerCase());
      const seed = ticked.length > 0
        ? ticked
        : projects.filter((p) => p.isCurrent).map((p) => p.key.toLowerCase());
      const next = seed.length > 0 ? seed : projects.slice(0, 1).map((p) => p.key.toLowerCase());
      setDraftMode("only");
      setDraftProjects(next);
      if (next.length > 0 || effectivePersonal) commit("only", next, draftPersonal);
      return;
    }
    const unticked = projects.filter((p) => !isTicked(p)).map((p) => p.key.toLowerCase());
    setDraftMode("except");
    setDraftProjects(unticked);
    if (unticked.length > 0) commit("except", unticked, draftPersonal);
  };

  const toggleProject = (proj: ProjectScopeOption) => {
    const key = proj.key.toLowerCase();
    const aliasSet = new Set([key, ...(proj.aliases ?? []).map((a) => a.toLowerCase())]);
    if (draftMode === "all") {
      const next = [key];
      setDraftMode("except");
      setDraftProjects(next);
      commit("except", next, draftPersonal);
      return;
    }
    const alreadyListed = draftProjects.some((k) => aliasSet.has(k));
    const next = alreadyListed
      ? draftProjects.filter((k) => !aliasSet.has(k))
      : [...draftProjects, key];
    if (draftMode === "except" && next.length === 0) {
      setDraftMode("all");
      setDraftProjects([]);
      commit("all", [], draftPersonal);
      return;
    }
    setDraftProjects(next);
    if (draftMode === "except") commit("except", next, draftPersonal);
    else if (next.length > 0 || effectivePersonal) commit("only", next, draftPersonal);
  };

  const togglePersonal = () => {
    const next = !draftPersonal;
    setDraftPersonal(next);
    commit(draftMode, draftProjects, next);
  };

  const removeUnknown = (key: string) => {
    const next = draftProjects.filter((k) => k !== key);
    if (draftMode === "except" && next.length === 0) {
      setDraftMode("all");
      setDraftProjects([]);
      commit("all", [], draftPersonal);
      return;
    }
    setDraftProjects(next);
    if (draftMode === "except") commit("except", next, draftPersonal);
    else if (draftMode === "only" && (next.length > 0 || effectivePersonal)) commit("only", next, draftPersonal);
  };

  const emptyOnly = draftMode === "only" && draftProjects.length === 0 && !effectivePersonal;
  const emptyExcept = draftMode === "except" && draftProjects.length === 0;

  return (
    <ScopeMenuShell
      open={open}
      onToggle={() => setOpen((prev) => !prev)}
      onClose={() => setOpen(false)}
      chipRef={chipRef}
      icon={<FolderSimple size={12} weight="bold" aria-hidden />}
      label={label}
      disabled={disabled || (loading && projects.length === 0)}
      testId="projects-scope-trigger"
      menuAriaLabel="Projects that can use this connection"
      segmentAriaLabel="Project scope mode"
      modes={PROJECT_MODES}
      activeMode={draftMode}
      onSelectMode={switchMode}
      inDialog={inDialog}
      removedKeys={removedKeys}
      removedLabel="Removed project"
      removedAriaLabel="Remove missing project from scope"
      onRemoveUnknown={removeUnknown}
      afterList={!hidePersonalChats ? (
        <>
          <hr className="kit-rule ade-scope-rule" />
          <button
            type="button"
            role="checkbox"
            aria-checked={draftPersonal}
            className="ade-where-item"
            onClick={togglePersonal}
          >
            <span className="ade-where-check" data-checked={draftPersonal ? "true" : "false"} aria-hidden>
              {draftPersonal ? <Check size={10} weight="bold" /> : null}
            </span>
            <ChatCircle size={13} className="ade-scope-proj-icon" aria-hidden />
            <span className="ade-where-item-name">Personal chats &amp; Scouts</span>
          </button>
        </>
      ) : null}
      footer={error ? (
        <div className="ade-scope-footer-warn">
          <span>{error}</span>
        </div>
      ) : emptyOnly ? (
        <div className="ade-scope-footer-warn">
          <span>{hidePersonalChats ? "Pick at least one project." : "Pick at least one project or personal chats."}</span>
        </div>
      ) : emptyExcept ? (
        <div className="ade-scope-footer-hint">
          <span>Untick any project to leave it out.</span>
        </div>
      ) : null}
    >
      {projects.length === 0 ? (
        <div className="ade-scope-empty">{error ? "No projects loaded." : "No projects yet."}</div>
      ) : (
        projects.map((proj) => {
          const checked = isTicked(proj);
          return (
            <button
              key={proj.key}
              type="button"
              role="checkbox"
              aria-checked={checked}
              className="ade-where-item"
              onClick={() => toggleProject(proj)}
            >
              <span className="ade-where-check" data-checked={checked ? "true" : "false"} aria-hidden>
                {checked ? <Check size={10} weight="bold" /> : null}
              </span>
              <FolderSimple size={13} className="ade-scope-proj-icon" aria-hidden />
              <span className="ade-where-item-name" title={proj.subtitle ?? proj.name}>{proj.name}</span>
              {proj.isCurrent ? <span className="ade-scope-sub">Open</span> : null}
            </button>
          );
        })
      )}
    </ScopeMenuShell>
  );
}
