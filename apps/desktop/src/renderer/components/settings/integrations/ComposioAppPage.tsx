/**
 * Detail page for a Composio-powered app (Gmail, Slack, Asana, LinkedIn, …).
 *
 * - First account (0 accounts): inline pre-connect setup showing real editable
 *   Computers, Projects, and Read / Write & send / Delete rows pre-filled with
 *   smart defaults. One click connects with the exact chosen scope.
 * - Connected accounts: editable label, status, Computers & Projects pickers,
 *   3-tier permissions, Always-allowed overrides, Reconnect / Cancel, and
 *   confirmed Disconnect.
 * - "Add another account": compact Dialog with Name, Computers, Projects, and
 *   an overlap hint if the scope overlaps an existing account of the same app.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowsClockwise, PencilSimple, Plus } from "@phosphor-icons/react";
import {
  DEFAULT_COMPOSIO_TIER_POLICY,
  composioCuratedApp,
  defaultProjectScopeForComposioApp,
  humanizeComposioToolSlug,
  normalizeProjectsScope,
  type ComposioActionPolicy,
  type ComposioConnectionRecord,
  type ComposioConnectionStatus,
  type ComposioProjectsScope,
  type ComposioReadPolicy,
  type ComposioTierPolicy,
  type ComposioWhereScope,
} from "../../../../shared/composioConnections";
import { BRAND } from "../../../../shared/brand";
import { Button } from "../../ui/Button";
import { Dialog, confirmDialog } from "../../ui/dialog";
import { Banner } from "../../ui/notice";
import { ModernRow, ModernRows, ModernSection } from "../primitives";
import { ComposioAppIcon } from "./appIcons";
import { WhereScopePicker } from "./WhereScopePicker";
import { ProjectScopePicker } from "./ProjectScopePicker";
import {
  describeScopeOverlap,
  projectsScopeHint,
  whereScopeHint,
  type IntegrationScopesState,
} from "./useIntegrationScopes";
import type { ComposioConnectionsState } from "./useComposioConnections";

const CONNECTION_STATUS_VIEW: Record<ComposioConnectionStatus, { tone: "ok" | "checking" | "warn"; text: string }> = {
  active: { tone: "ok", text: "Connected" },
  initializing: { tone: "checking", text: "Waiting for sign-in…" },
  expired: { tone: "warn", text: "Sign-in expired" },
  error: { tone: "warn", text: "Needs attention" },
  revoked: { tone: "warn", text: "Disconnected" },
};

export function ActionTierControl({
  value,
  disabled,
  onChange,
}: {
  value: ComposioActionPolicy;
  disabled?: boolean;
  onChange: (next: ComposioActionPolicy) => void;
}) {
  return (
    <div className="kit-seg" data-case="sentence" role="group">
      {([
        ["ask", "Ask first"],
        ["auto", "Run automatically"],
        ["off", "Off"],
      ] as const).map(([mode, label]) => (
        <button
          key={mode}
          type="button"
          disabled={disabled}
          aria-pressed={value === mode}
          onClick={() => onChange(mode)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function ReadTierControl({
  value,
  disabled,
  onChange,
}: {
  value: ComposioReadPolicy;
  disabled?: boolean;
  onChange: (next: ComposioReadPolicy) => void;
}) {
  return (
    <div className="kit-seg" data-case="sentence" role="group">
      {([
        ["auto", "Run automatically"],
        ["off", "Off"],
      ] as const).map(([mode, label]) => (
        <button
          key={mode}
          type="button"
          disabled={disabled}
          aria-pressed={value === mode}
          onClick={() => onChange(mode)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function Account({
  connection,
  appName,
  state,
  scopes,
}: {
  connection: ComposioConnectionRecord;
  appName: string;
  state: ComposioConnectionsState;
  scopes: IntegrationScopesState;
}) {
  const [label, setLabel] = useState(connection.label || connection.accountHint || "");
  const [busy, setBusy] = useState(false);
  const [savingLabel, setSavingLabel] = useState(false);
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const disconnectingRef = useRef(false);

  useEffect(() => {
    setLabel(connection.label || connection.accountHint || "");
  }, [connection.label, connection.accountHint]);

  const enqueueUpdate = (patch: Parameters<ComposioConnectionsState["update"]>[1]) => {
    const next = saveQueueRef.current.then(() => {
      if (disconnectingRef.current) return null;
      return state.update(connection.id, patch);
    });
    saveQueueRef.current = next.catch(() => null);
    return next;
  };

  const commitLabel = async () => {
    const trimmed = label.trim();
    if (trimmed === (connection.label || "")) return;
    setSavingLabel(true);
    try {
      await enqueueUpdate({ label: trimmed });
    } finally {
      setSavingLabel(false);
    }
  };

  const { tone: statusTone, text: statusText } = CONNECTION_STATUS_VIEW[connection.status];
  const hint = connection.accountHint && connection.accountHint !== connection.label ? connection.accountHint : null;
  const projectsScope = normalizeProjectsScope(connection.projects);

  const save = (patch: Parameters<ComposioConnectionsState["update"]>[1]) => {
    setBusy(true);
    void enqueueUpdate(patch).finally(() => setBusy(false));
  };

  const handleDisconnect = async () => {
    const displayName = connection.label || connection.accountHint || appName;
    if (connection.status !== "initializing") {
      const ok = await confirmDialog({
        title: `Disconnect ${displayName}?`,
        message: `${appName} access is revoked and agents stop using this account.`,
        confirmLabel: "Disconnect",
        destructive: true,
      });
      if (!ok) return;
    }
    disconnectingRef.current = true;
    setBusy(true);
    try {
      const removed = await state.disconnect(connection.id);
      if (!removed) disconnectingRef.current = false;
    } finally {
      setBusy(false);
    }
  };

  const handleReauthorize = async () => {
    setBusy(true);
    try {
      await state.connect({
        toolkitSlug: connection.toolkitSlug,
        appName,
        label: connection.label || undefined,
        where: connection.where,
        projects: projectsScope,
        permissions: connection.permissions,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="ade-app-account">
      <header className="ade-app-account-head">
        <label className="ade-app-account-name">
          <input
            type="text"
            value={label}
            placeholder={appName}
            aria-label="Account name"
            disabled={busy || savingLabel}
            onChange={(e) => setLabel(e.target.value)}
            onBlur={() => void commitLabel()}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
          />
          <PencilSimple size={12} aria-hidden />
        </label>
        <span className="ade-app-account-status">
          <i className="ade-ig-dot" data-tone={statusTone} aria-hidden />
          {statusText}
          {hint ? <span className="ade-app-account-hint">{hint}</span> : null}
        </span>
        <div className="ade-app-account-actions">
          {connection.status === "expired" || connection.status === "error" ? (
            <Button
              size="sm"
              variant="outline"
              casing="sentence"
              disabled={busy || !state.configured}
              onClick={() => void handleReauthorize()}
            >
              Sign in again
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            casing="sentence"
            disabled={busy}
            onClick={() => void handleDisconnect()}
          >
            {connection.status === "initializing" ? "Cancel" : "Disconnect"}
          </Button>
        </div>
      </header>

      <ModernRows>
        <ModernRow
          title="Computers"
          hint={whereScopeHint(connection.where)}
          control={(
            <WhereScopePicker
              value={connection.where}
              machines={scopes.machines}
              loading={scopes.machinesLoading}
              error={scopes.machinesError}
              onRetry={scopes.retryMachines}
              disabled={busy}
              onChange={(where) => save({ where })}
            />
          )}
        />
        <ModernRow
          title="Projects"
          hint={projectsScopeHint(projectsScope)}
          control={(
            <ProjectScopePicker
              value={projectsScope}
              projects={scopes.projects}
              loading={scopes.projectsLoading}
              error={scopes.projectsError}
              disabled={busy}
              onChange={(projects) => save({ projects })}
            />
          )}
        />
        <ModernRow
          title="Read"
          hint="Search, list, and read items in this account."
          control={<ReadTierControl value={connection.permissions.read} disabled={busy} onChange={(read) => save({ permissions: { read } })} />}
        />
        <ModernRow
          title="Write & send"
          hint="Send messages, create drafts, or edit items."
          control={<ActionTierControl value={connection.permissions.write} disabled={busy} onChange={(write) => save({ permissions: { write } })} />}
        />
        <ModernRow
          title="Delete"
          hint="Remove items from this account."
          control={<ActionTierControl value={connection.permissions.delete} disabled={busy} onChange={(del) => save({ permissions: { delete: del } })} />}
        />
        {connection.allowedActions.map((slug) => {
          const action = humanizeComposioToolSlug(slug, connection.toolkitSlug);
          return (
            <ModernRow
              key={slug}
              title={action}
              hint="Always allowed. Agents do this without asking."
              control={(
                <Button
                  size="sm"
                  variant="ghost"
                  casing="sentence"
                  aria-label={`Stop always allowing ${action}`}
                  disabled={busy}
                  onClick={() => save({ allowedActions: connection.allowedActions.filter((a) => a !== slug) })}
                >
                  Remove
                </Button>
              )}
            />
          );
        })}
      </ModernRows>
    </section>
  );
}

export function ComposioAppPage({
  slug,
  state,
  scopes,
}: {
  slug: string;
  state: ComposioConnectionsState;
  scopes: IntegrationScopesState;
}) {
  const curated = composioCuratedApp(slug);
  const remote = state.remoteCatalog.find((c) => c.slug === slug);
  const appName = curated?.name ?? remote?.name ?? slug;
  const description = curated?.description ?? remote?.description ?? `Connect ${appName} to your ${BRAND.NAME} account.`;
  const defaultScopeKind = defaultProjectScopeForComposioApp(slug);
  const accounts = state.connections.filter((c) => c.toolkitSlug === slug);

  // Pre-connect setup state (used inline when 0 accounts exist).
  const [preWhere, setPreWhere] = useState<ComposioWhereScope>(() => scopes.defaultWhereForNewConnection());
  const [preProjects, setPreProjects] = useState<ComposioProjectsScope>(() => scopes.defaultProjectsForApp(defaultScopeKind));
  const [prePermissions, setPrePermissions] = useState<ComposioTierPolicy>(DEFAULT_COMPOSIO_TIER_POLICY);
  const preEditedRef = useRef({ where: false, projects: false });

  // Reset pre-connect defaults when switching to a different app or when scope defaults resolve.
  useEffect(() => {
    preEditedRef.current = { where: false, projects: false };
    setPreWhere(scopes.defaultWhereForNewConnection());
    setPreProjects(scopes.defaultProjectsForApp(defaultScopeKind));
    setPrePermissions(DEFAULT_COMPOSIO_TIER_POLICY);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  useEffect(() => {
    if (!preEditedRef.current.where) setPreWhere(scopes.defaultWhereForNewConnection());
  }, [scopes]);

  useEffect(() => {
    if (!preEditedRef.current.projects) setPreProjects(scopes.defaultProjectsForApp(defaultScopeKind));
  }, [defaultScopeKind, scopes]);

  // "Add another account" dialog state (when >= 1 accounts exist).
  const [addOpen, setAddOpen] = useState(false);
  const [addLabel, setAddLabel] = useState("");
  const [addWhere, setAddWhere] = useState<ComposioWhereScope>(() => scopes.defaultWhereForNewConnection());
  const [addProjects, setAddProjects] = useState<ComposioProjectsScope>(() => scopes.defaultProjectsForApp(defaultScopeKind));

  const [connecting, setConnecting] = useState(false);
  const { reload } = state;

  const hasInitializing = accounts.some((a) => a.status === "initializing");

  // Poll gently only while a browser sign-in is in flight.
  useEffect(() => {
    if (!hasInitializing) return undefined;
    const timer = window.setInterval(() => {
      void reload(true);
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [hasInitializing, reload]);

  const openAddDialog = () => {
    setAddLabel("");
    setAddWhere(scopes.defaultWhereForNewConnection());
    setAddProjects(scopes.defaultProjectsForApp(defaultScopeKind));
    setAddOpen(true);
  };

  const existingNames = useMemo(
    () => new Set(accounts.map((a) => (a.label || a.accountHint || "").trim().toLowerCase()).filter(Boolean)),
    [accounts],
  );
  const suggestedPlaceholder = useMemo(() => {
    for (const candidate of ["Personal", "Work", "Secondary"]) {
      if (!existingNames.has(candidate.toLowerCase())) return candidate;
    }
    return `Account ${accounts.length + 1}`;
  }, [accounts.length, existingNames]);
  const duplicateNameError = useMemo(() => {
    const trimmed = addLabel.trim();
    if (!trimmed) return null;
    if (existingNames.has(trimmed.toLowerCase())) {
      return `An account named "${trimmed}" already exists.`;
    }
    return null;
  }, [addLabel, existingNames]);

  const overlapNote = useMemo(() => {
    if (!addOpen || accounts.length === 0) return null;
    for (const existing of accounts) {
      if (existing.status !== "active" && existing.status !== "initializing") continue;
      const overlap = describeScopeOverlap(
        { where: existing.where, projects: normalizeProjectsScope(existing.projects) },
        { where: addWhere, projects: addProjects },
        scopes.machines,
        scopes.projects,
      );
      if (overlap) {
        const existingName = existing.label || existing.accountHint || appName;
        return `Agents see both ${existingName} and this account on ${overlap}.`;
      }
    }
    return null;
  }, [accounts, addOpen, addProjects, addWhere, appName, scopes.machines, scopes.projects]);

  const handleFirstConnect = async () => {
    setConnecting(true);
    await state.connect({
      toolkitSlug: slug,
      appName,
      where: preWhere,
      projects: preProjects,
      permissions: prePermissions,
    });
    setConnecting(false);
  };

  const handleAddAnotherConnect = async () => {
    setConnecting(true);
    const res = await state.connect({
      toolkitSlug: slug,
      appName,
      label: addLabel.trim() || undefined,
      where: addWhere,
      projects: addProjects,
    });
    setConnecting(false);
    if (res) setAddOpen(false);
  };

  const firstConnectLabel = useMemo(() => {
    if (connecting) return "Opening sign-in…";
    if (preProjects.mode === "only" && preProjects.projects.length === 1) {
      const target = scopes.projects.find((p) =>
        p.key.toLowerCase() === preProjects.projects[0]!.toLowerCase()
        || (p.aliases ?? []).some((a) => a.toLowerCase() === preProjects.projects[0]!.toLowerCase()),
      );
      if (target) return `Connect ${appName} for ${target.name}`;
    }
    return `Connect ${appName}`;
  }, [appName, connecting, preProjects, scopes.projects]);

  return (
    <div className="ade-ig-page ade-app-page">
      <header className="ade-app-hero">
        <ComposioAppIcon slug={slug} name={appName} size={56} />
        <div className="ade-app-hero-text">
          <h2>{appName}</h2>
          <p>{description}</p>
          {curated?.note ? <p>{curated.note}</p> : null}
        </div>
        <div className="ade-app-hero-actions">
          {accounts.length > 0 ? (
            <Button
              size="md"
              variant="ghost"
              casing="sentence"
              aria-label="Refresh"
              title="Refresh"
              onClick={() => void state.reload(true)}
            >
              <ArrowsClockwise size={14} />
            </Button>
          ) : null}
          <Button
            size="md"
            variant={accounts.length > 0 ? "outline" : "primary"}
            casing="sentence"
            disabled={connecting || !state.configured}
            onClick={() => (accounts.length > 0 ? openAddDialog() : void handleFirstConnect())}
          >
            {accounts.length > 0 ? <Plus size={13} weight="bold" /> : null}
            {accounts.length > 0 ? "Add another account" : firstConnectLabel}
          </Button>
        </div>
      </header>

      {!state.configured ? (
        <Banner
          layout="inline"
          model={{
            id: "composio-not-configured",
            tone: "warning",
            title: "App connections are not enabled on this account server yet.",
          }}
        />
      ) : null}

      {state.error ? (
        <Banner
          layout="inline"
          model={{
            id: "composio-error",
            tone: "error",
            title: state.error,
            actions: [{ label: "Retry", variant: "secondary", onClick: () => void state.reload(true) }],
          }}
        />
      ) : null}

      {accounts.length > 0 ? (
        accounts.map((conn) => <Account key={conn.id} connection={conn} appName={appName} state={state} scopes={scopes} />)
      ) : (
        <>
          <ModernSection group={`composio-where-${slug}`} title="Where it works">
            <ModernRows>
              <ModernRow
                title="Computers"
                hint={whereScopeHint(preWhere)}
                control={(
                  <WhereScopePicker
                    value={preWhere}
                    machines={scopes.machines}
                    loading={scopes.machinesLoading}
                    error={scopes.machinesError}
                    onRetry={scopes.retryMachines}
                    disabled={connecting}
                    onChange={(next) => {
                      preEditedRef.current.where = true;
                      setPreWhere(next);
                    }}
                  />
                )}
              />
              <ModernRow
                title="Projects"
                hint={projectsScopeHint(preProjects, defaultScopeKind, appName)}
                control={(
                  <ProjectScopePicker
                    value={preProjects}
                    projects={scopes.projects}
                    loading={scopes.projectsLoading}
                    error={scopes.projectsError}
                    disabled={connecting}
                    onChange={(next) => {
                      preEditedRef.current.projects = true;
                      setPreProjects(next);
                    }}
                  />
                )}
              />
            </ModernRows>
          </ModernSection>

          <ModernSection group={`composio-perms-${slug}`} title="What agents can do">
            <ModernRows>
              <ModernRow
                title="Read"
                hint="Search, list, and read items in your account."
                control={(
                  <ReadTierControl
                    value={prePermissions.read}
                    disabled={connecting}
                    onChange={(read) => setPrePermissions((prev) => ({ ...prev, read }))}
                  />
                )}
              />
              <ModernRow
                title="Write & send"
                hint="Send messages, create drafts, or edit items."
                control={(
                  <ActionTierControl
                    value={prePermissions.write}
                    disabled={connecting}
                    onChange={(write) => setPrePermissions((prev) => ({ ...prev, write }))}
                  />
                )}
              />
              <ModernRow
                title="Delete"
                hint="Remove items from this account."
                control={(
                  <ActionTierControl
                    value={prePermissions.delete}
                    disabled={connecting}
                    onChange={(del) => setPrePermissions((prev) => ({ ...prev, delete: del }))}
                  />
                )}
              />
            </ModernRows>
          </ModernSection>
        </>
      )}

      <p className="ade-app-trust-line">
        {accounts.length > 0
          ? `Sign-in runs through Composio. Disconnect removes the account here and asks ${appName} to revoke access.`
          : `Sign-in runs through Composio. You can disconnect ${appName} anytime.`}
      </p>

      <Dialog
        open={addOpen}
        onOpenChange={setAddOpen}
        title={`Add another ${appName} account`}
        description="Choose where this account works before signing in."
        size="sm"
        footer={(
          <>
            <Button size="md" variant="ghost" casing="sentence" disabled={connecting} onClick={() => setAddOpen(false)}>
              Cancel
            </Button>
            <Button size="md" variant="primary" casing="sentence" disabled={connecting || !state.configured || Boolean(duplicateNameError)} onClick={() => void handleAddAnotherConnect()}>
              {connecting ? "Opening sign-in…" : `Connect ${appName}`}
            </Button>
          </>
        )}
      >
        <div className="ade-app-add-form">
          <ModernRows>
            <ModernRow
              title="Account name"
              hint={duplicateNameError ?? "Helps tell accounts apart (for example Work or Personal)."}
              control={(
                <input
                  type="text"
                  className="kit-input"
                  data-size="sm"
                  value={addLabel}
                  placeholder={suggestedPlaceholder}
                  aria-label="Account name"
                  aria-invalid={Boolean(duplicateNameError) || undefined}
                  onChange={(e) => setAddLabel(e.target.value)}
                />
              )}
            />
            <ModernRow
              title="Computers"
              hint={whereScopeHint(addWhere)}
              control={(
                <WhereScopePicker
                  value={addWhere}
                  machines={scopes.machines}
                  loading={scopes.machinesLoading}
                  error={scopes.machinesError}
                  onRetry={scopes.retryMachines}
                  inDialog
                  onChange={setAddWhere}
                />
              )}
            />
            <ModernRow
              title="Projects"
              hint={projectsScopeHint(addProjects, defaultScopeKind, appName)}
              control={(
                <ProjectScopePicker
                  value={addProjects}
                  projects={scopes.projects}
                  loading={scopes.projectsLoading}
                  error={scopes.projectsError}
                  inDialog
                  onChange={setAddProjects}
                />
              )}
            />
          </ModernRows>
          {overlapNote ? (
            <p className="ade-app-overlap-note">{overlapNote}</p>
          ) : null}
        </div>
      </Dialog>
    </div>
  );
}
