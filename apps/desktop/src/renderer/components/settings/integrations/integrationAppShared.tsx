/**
 * Shared primitives and hooks used by both `ComposioAppPage` and
 * `VendorMcpAppPage` so pre-connect state, "Add another account" drafts,
 * scope pickers, overlap notes, account headers, and scope toasts have one
 * single implementation.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PencilSimple } from "@phosphor-icons/react";
import {
  findProjectOption,
  type DefaultAppProjectScope,
  type ProjectsScope,
  type WhereScope,
} from "../../../../shared/whereScope";
import { showToast } from "../../app/toast/toastStore";
import { ModernRow } from "../primitives";
import { WhereScopePicker } from "./WhereScopePicker";
import { ProjectScopePicker } from "./ProjectScopePicker";
import {
  describeScopeOverlap,
  projectsScopeHint,
  whereScopeHint,
  type IntegrationScopesState,
} from "./useIntegrationScopes";

export type IntegrationStatusTone = "ok" | "checking" | "warn" | "neutral";

export function notifyScopeUpdated(): void {
  showToast({
    id: "integration-scope-updated",
    tone: "info",
    title: "Scope updated",
    message: "Chats pick this up on their next message.",
  });
}

export type DraftExistingAccount = {
  displayName: string;
  active: boolean;
  where: WhereScope;
  projects: ProjectsScope;
};

/**
 * Shared pre-connect + "Add another account" draft state for multi-account
 * app detail pages (Composio apps and direct Vendor MCP servers).
 */
export function useNewAccountDraft({
  resetKey,
  appName,
  defaultScopeKind,
  scopes,
  accounts,
}: {
  resetKey: string;
  appName: string;
  defaultScopeKind: DefaultAppProjectScope;
  scopes: IntegrationScopesState;
  accounts: readonly DraftExistingAccount[];
}) {
  const { defaultWhereForNewConnection, defaultProjectsForApp } = scopes;

  const [preWhere, setPreWhereState] = useState<WhereScope>(() => defaultWhereForNewConnection());
  const [preProjects, setPreProjectsState] = useState<ProjectsScope>(() => defaultProjectsForApp(defaultScopeKind));
  const preEditedRef = useRef({ where: false, projects: false });

  useEffect(() => {
    preEditedRef.current = { where: false, projects: false };
    setPreWhereState(defaultWhereForNewConnection());
    setPreProjectsState(defaultProjectsForApp(defaultScopeKind));
    // Intentionally reset pre-connect defaults only when switching apps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  useEffect(() => {
    if (!preEditedRef.current.where) setPreWhereState(defaultWhereForNewConnection());
  }, [defaultWhereForNewConnection]);

  useEffect(() => {
    if (!preEditedRef.current.projects) setPreProjectsState(defaultProjectsForApp(defaultScopeKind));
  }, [defaultProjectsForApp, defaultScopeKind]);

  const setPreWhere = useCallback((next: WhereScope) => {
    preEditedRef.current.where = true;
    setPreWhereState(next);
  }, []);

  const setPreProjects = useCallback((next: ProjectsScope) => {
    preEditedRef.current.projects = true;
    setPreProjectsState(next);
  }, []);

  const [addOpen, setAddOpen] = useState(false);
  const [addLabel, setAddLabel] = useState("");
  const [addWhere, setAddWhere] = useState<WhereScope>(() => defaultWhereForNewConnection());
  const [addProjects, setAddProjects] = useState<ProjectsScope>(() => defaultProjectsForApp(defaultScopeKind));

  const openAddDialog = useCallback(() => {
    setAddLabel("");
    setAddWhere(defaultWhereForNewConnection());
    setAddProjects(defaultProjectsForApp(defaultScopeKind));
    setAddOpen(true);
  }, [defaultProjectsForApp, defaultScopeKind, defaultWhereForNewConnection]);

  const existingAccountNames = useMemo(
    () => new Set(accounts.map((a) => a.displayName.trim().toLowerCase()).filter(Boolean)),
    [accounts],
  );

  const suggestedPlaceholder = useMemo(() => {
    for (const candidate of ["Personal", "Work", "Secondary"]) {
      if (!existingAccountNames.has(candidate.toLowerCase())) return candidate;
    }
    return `Account ${accounts.length + 1}`;
  }, [accounts.length, existingAccountNames]);

  const duplicateNameError = useMemo(() => {
    const trimmed = addLabel.trim();
    if (!trimmed) return null;
    if (existingAccountNames.has(trimmed.toLowerCase())) {
      return `An account named "${trimmed}" already exists.`;
    }
    return null;
  }, [addLabel, existingAccountNames]);

  const overlapNote = useMemo(() => {
    if (!addOpen || accounts.length === 0) return null;
    for (const existing of accounts) {
      if (!existing.active) continue;
      const overlap = describeScopeOverlap(
        { where: existing.where, projects: existing.projects },
        { where: addWhere, projects: addProjects },
        scopes.machines,
        scopes.projects,
      );
      if (overlap) {
        return `Agents see both ${existing.displayName} and this account on ${overlap}.`;
      }
    }
    return null;
  }, [accounts, addOpen, addProjects, addWhere, scopes.machines, scopes.projects]);

  const firstConnectCta = useMemo(() => {
    if (preProjects.mode === "only" && preProjects.projects.length === 1) {
      const target = findProjectOption(scopes.projects, preProjects.projects[0]!);
      if (target) return `Connect ${appName} for ${target.name}`;
    }
    return `Connect ${appName}`;
  }, [appName, preProjects, scopes.projects]);

  return {
    preWhere,
    setPreWhere,
    preProjects,
    setPreProjects,
    addOpen,
    setAddOpen,
    addLabel,
    setAddLabel,
    addWhere,
    setAddWhere,
    addProjects,
    setAddProjects,
    openAddDialog,
    suggestedPlaceholder,
    duplicateNameError,
    overlapNote,
    firstConnectCta,
  };
}

/** Shared Computers + Projects `ModernRow` pair for account cards, pre-connect, and dialogs. */
export function IntegrationScopeRows({
  where,
  projects,
  scopes,
  disabled,
  inDialog = false,
  hidePersonalChats = false,
  defaultScopeKind,
  appName,
  readOnlyHint,
  onChangeWhere,
  onChangeProjects,
}: {
  where: WhereScope;
  projects: ProjectsScope;
  scopes: IntegrationScopesState;
  disabled?: boolean;
  inDialog?: boolean;
  hidePersonalChats?: boolean;
  defaultScopeKind?: DefaultAppProjectScope;
  appName?: string;
  readOnlyHint?: string | null;
  onChangeWhere: (next: WhereScope) => void;
  onChangeProjects: (next: ProjectsScope) => void;
}) {
  return (
    <>
      <ModernRow
        title="Computers"
        hint={readOnlyHint ?? whereScopeHint(where)}
        control={(
          <WhereScopePicker
            value={where}
            machines={scopes.machines}
            loading={scopes.machinesLoading}
            error={scopes.machinesError}
            onRetry={scopes.retryMachines}
            inDialog={inDialog}
            disabled={disabled}
            onChange={onChangeWhere}
          />
        )}
      />
      <ModernRow
        title="Projects"
        hint={readOnlyHint ?? projectsScopeHint(projects, defaultScopeKind, appName)}
        control={(
          <ProjectScopePicker
            value={projects}
            projects={scopes.projects}
            loading={scopes.projectsLoading}
            error={scopes.projectsError}
            inDialog={inDialog}
            hidePersonalChats={hidePersonalChats}
            disabled={disabled}
            onChange={onChangeProjects}
          />
        )}
      />
    </>
  );
}

/** Shared account header (editable label + status dot + hint + actions). */
export function IntegrationAccountHeader({
  label,
  placeholder,
  disabled,
  readOnly,
  onChangeLabel,
  onCommitLabel,
  statusTone,
  statusText,
  statusHint,
  actions,
}: {
  label: string;
  placeholder: string;
  disabled?: boolean;
  readOnly?: boolean;
  onChangeLabel: (value: string) => void;
  onCommitLabel: () => void;
  statusTone: IntegrationStatusTone;
  statusText: string;
  statusHint?: string | null;
  actions?: ReactNode;
}) {
  return (
    <header className="ade-app-account-head">
      <label className="ade-app-account-name">
        <input
          type="text"
          value={label}
          placeholder={placeholder}
          aria-label="Account name"
          disabled={disabled || readOnly}
          onChange={(e) => onChangeLabel(e.target.value)}
          onBlur={onCommitLabel}
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
        />
        {!readOnly ? <PencilSimple size={12} aria-hidden /> : null}
      </label>
      <span className="ade-app-account-status">
        <i className="ade-ig-dot" data-tone={statusTone} aria-hidden />
        {statusText}
        {statusHint ? <span className="ade-app-account-hint">{statusHint}</span> : null}
      </span>
      <div className="ade-app-account-actions">{actions}</div>
    </header>
  );
}
