/**
 * Shared "Projects" (`ProjectsScope`) picker for connected apps and MCP servers:
 * - Mirrors `WhereScopePicker`: three-way `.kit-seg` (All | Only | All but)
 * - Lists account projects (with current project first & marked)
 * - Preserves removed/unknown project keys as "Removed project" with Remove
 * - Includes a `.kit-rule` + "Personal chats & Scouts" checkbox at the bottom
 * - Refuses empty "Only" when personal chats are also off
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { CaretDown, ChatCircle, Check, FolderSimple, X } from "@phosphor-icons/react";
import {
  formatProjectsLabel,
  normalizeProjectsScope,
  projectsScopeAllowsPersonalChats,
  type ProjectScopeOption,
  type ProjectsScope,
  type ProjectsScopeMode,
} from "../../../../shared/whereScope";
import { AnchoredMenu } from "../../ui/AnchoredMenu";
import { Z_LAYERS } from "../../ui/zLayers";

export function ProjectScopePicker({
  value,
  projects,
  loading = false,
  error,
  disabled,
  inDialog = false,
  onChange,
}: {
  value: ProjectsScope;
  projects: readonly ProjectScopeOption[];
  loading?: boolean;
  error?: string | null;
  disabled?: boolean;
  inDialog?: boolean;
  onChange: (next: ProjectsScope) => void;
}) {
  const normalized = useMemo(() => normalizeProjectsScope(value), [value]);
  const [open, setOpen] = useState(false);
  const [draftMode, setDraftMode] = useState<ProjectsScopeMode>(normalized.mode);
  const [draftProjects, setDraftProjects] = useState<string[]>(normalized.projects);
  const [draftPersonal, setDraftPersonal] = useState<boolean>(projectsScopeAllowsPersonalChats(normalized));
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const label = formatProjectsLabel(normalized, projects);

  useEffect(() => {
    if (!open) {
      setDraftMode(normalized.mode);
      setDraftProjects(normalized.projects);
      setDraftPersonal(projectsScopeAllowsPersonalChats(normalized));
    }
  }, [open, normalized]);

  const knownKeys = useMemo(() => {
    const set = new Set<string>();
    for (const proj of projects) {
      set.add(proj.key.toLowerCase());
      for (const alias of proj.aliases ?? []) set.add(alias.toLowerCase());
    }
    return set;
  }, [projects]);

  // Never show "Removed project" while the project list is loading or unavailable.
  const removedKeys = useMemo(
    () => (loading || error ? [] : draftProjects.filter((key) => !knownKeys.has(key.toLowerCase()))),
    [draftProjects, error, knownKeys, loading],
  );

  const projectMatches = (proj: ProjectScopeOption, list: readonly string[]): boolean => {
    const keys = [proj.key, ...(proj.aliases ?? [])].map((k) => k.toLowerCase());
    return keys.some((k) => list.includes(k));
  };

  const commit = (mode: ProjectsScopeMode, list: string[], personal: boolean) => {
    if (mode === "only" && list.length === 0 && !personal) return;
    if (mode === "all") {
      onChange({ mode: "all", projects: [], personalChats: personal });
      return;
    }
    if (mode === "except" && list.length === 0) {
      onChange({ mode: "all", projects: [], personalChats: personal });
      return;
    }
    onChange({ mode, projects: list, personalChats: personal });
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
    // Rebuild from what is currently ticked so switching modes never silently
    // widens access or flips Personal chats & Scouts.
    if (nextMode === "only") {
      const ticked = projects.filter((p) => isTicked(p)).map((p) => p.key.toLowerCase());
      const seed = ticked.length > 0
        ? ticked
        : projects.filter((p) => p.isCurrent).map((p) => p.key.toLowerCase());
      const next = seed.length > 0 ? seed : projects.slice(0, 1).map((p) => p.key.toLowerCase());
      setDraftMode("only");
      setDraftProjects(next);
      if (next.length > 0 || draftPersonal) commit("only", next, draftPersonal);
      return;
    }
    // `except`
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
      // Keep segmented mode and chip in sync when no exclusions remain.
      setDraftMode("all");
      setDraftProjects([]);
      commit("all", [], draftPersonal);
      return;
    }
    setDraftProjects(next);
    if (draftMode === "except") {
      commit("except", next, draftPersonal);
    } else if (next.length > 0 || draftPersonal) {
      commit("only", next, draftPersonal);
    }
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
    else if (draftMode === "only" && (next.length > 0 || draftPersonal)) commit("only", next, draftPersonal);
  };

  const emptyOnly = draftMode === "only" && draftProjects.length === 0 && !draftPersonal;
  const emptyExcept = draftMode === "except" && draftProjects.length === 0;

  return (
    <div className="ade-where-wrap">
      <button
        ref={chipRef}
        type="button"
        className="ade-where-chip"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="projects-scope-trigger"
        onClick={() => setOpen((prev) => !prev)}
      >
        <FolderSimple size={12} weight="bold" aria-hidden />
        <span>{label}</span>
        <CaretDown size={11} weight="bold" aria-hidden />
      </button>

      <AnchoredMenu
        open={open}
        anchorRef={chipRef}
        onClose={() => setOpen(false)}
        placement="bottom-end"
        offset={6}
        zIndex={inDialog ? Z_LAYERS.dialogPopover : Z_LAYERS.popover}
        className="ade-where-menu"
        role="dialog"
        aria-label="Projects that can use this connection"
      >
        <div className="kit-seg ade-scope-seg" data-case="sentence" role="group" aria-label="Project scope mode">
          {([
            ["all", "All"],
            ["only", "Only"],
            ["except", "All but"],
          ] as const).map(([mode, text]) => (
            <button
              key={mode}
              type="button"
              aria-pressed={draftMode === mode}
              onClick={() => switchMode(mode)}
            >
              {text}
            </button>
          ))}
        </div>

        <div className="ade-where-list">
          {projects.length === 0 ? (
            <div className="ade-scope-empty">{error ?? "No projects yet."}</div>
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

          {removedKeys.map((key) => (
            <div key={key} className="ade-where-removed">
              <span className="ade-where-item-name">Removed project</span>
              <button
                type="button"
                className="kit-btn kit-btn-ghost"
                data-size="xs"
                aria-label="Remove missing project from scope"
                onClick={() => removeUnknown(key)}
              >
                <X size={11} aria-hidden /> Remove
              </button>
            </div>
          ))}
        </div>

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

        {error ? (
          <div className="ade-scope-footer-warn">
            <span>{error}</span>
          </div>
        ) : emptyOnly ? (
          <div className="ade-scope-footer-warn">
            <span>Pick at least one project or personal chats.</span>
          </div>
        ) : emptyExcept ? (
          <div className="ade-scope-footer-hint">
            <span>Untick any project to leave it out.</span>
          </div>
        ) : null}
      </AnchoredMenu>
    </div>
  );
}
