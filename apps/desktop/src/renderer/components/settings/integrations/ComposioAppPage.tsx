/**
 * Account-wide detail page for a Composio-connected third-party app.
 *
 * Shares `useNewAccountDraft`, `IntegrationScopeRows`, `IntegrationAccountHeader`,
 * and `TierControls` with `VendorMcpAppPage` and `MacAppDetailPage`.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowsClockwise, Plus } from "@phosphor-icons/react";
import {
  DEFAULT_COMPOSIO_TIER_POLICY,
  composioCuratedApp,
  defaultProjectScopeForComposioApp,
  humanizeComposioToolSlug,
  normalizeProjectsScope,
  type ComposioConnectionRecord,
  type ComposioConnectionStatus,
  type ComposioTierPolicy,
} from "../../../../shared/composioConnections";
import { BRAND } from "../../../../shared/brand";
import { Button } from "../../ui/Button";
import { Dialog, confirmDialog } from "../../ui/dialog";
import { Banner } from "../../ui/notice";
import { ModernRow, ModernRows, ModernSection } from "../primitives";
import { ComposioAppIcon } from "./appIcons";
import { ActionTierControl, ReadTierControl } from "./TierControls";
import type { IntegrationScopesState } from "./useIntegrationScopes";
import type { ComposioConnectionsState } from "./useComposioConnections";
import {
  IntegrationAccountHeader,
  IntegrationScopeRows,
  useNewAccountDraft,
  type IntegrationStatusTone,
} from "./integrationAppShared";

const CONNECTION_STATUS_VIEW: Record<ComposioConnectionStatus, { tone: IntegrationStatusTone; text: string }> = {
  active: { tone: "ok", text: "Connected" },
  initializing: { tone: "checking", text: "Waiting for sign-in…" },
  expired: { tone: "warn", text: "Sign-in expired" },
  error: { tone: "warn", text: "Needs attention" },
  revoked: { tone: "warn", text: "Disconnected" },
};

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
    // The field shows the account's own address until the person names it; that is not a name they typed.
    if (trimmed === (connection.label || "") || (!connection.label && trimmed === connection.accountHint)) return;
    setSavingLabel(true);
    try {
      await enqueueUpdate({ label: trimmed });
    } finally {
      setSavingLabel(false);
    }
  };

  const { tone: statusTone, text: statusText } = CONNECTION_STATUS_VIEW[connection.status];
  const hint = connection.accountHint && connection.accountHint !== label.trim() ? connection.accountHint : null;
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
      <IntegrationAccountHeader
        label={label}
        placeholder={appName}
        disabled={busy || savingLabel}
        onChangeLabel={setLabel}
        onCommitLabel={() => void commitLabel()}
        statusTone={statusTone}
        statusText={statusText}
        statusHint={hint}
        actions={(
          <>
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
          </>
        )}
      />

      <ModernRows>
        <IntegrationScopeRows
          where={connection.where}
          projects={projectsScope}
          scopes={scopes}
          disabled={busy}
          onChangeWhere={(where) => save({ where })}
          onChangeProjects={(projects) => save({ projects })}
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
  const accounts = useMemo(
    () => state.connections.filter((c) => c.toolkitSlug === slug),
    [slug, state.connections],
  );

  const draftAccounts = useMemo(
    () => accounts.map((conn) => ({
      displayName: conn.label || conn.accountHint || appName,
      active: conn.status === "active" || conn.status === "initializing",
      where: conn.where,
      projects: normalizeProjectsScope(conn.projects),
    })),
    [accounts, appName],
  );

  const draft = useNewAccountDraft({
    resetKey: slug,
    appName,
    defaultScopeKind,
    scopes,
    accounts: draftAccounts,
  });

  const [prePermissions, setPrePermissions] = useState<ComposioTierPolicy>(DEFAULT_COMPOSIO_TIER_POLICY);
  const [connecting, setConnecting] = useState(false);
  const { reload } = state;

  useEffect(() => {
    setPrePermissions(DEFAULT_COMPOSIO_TIER_POLICY);
  }, [slug]);

  const hasInitializing = accounts.some((a) => a.status === "initializing");

  // Poll gently only while a browser sign-in is in flight.
  useEffect(() => {
    if (!hasInitializing) return undefined;
    const timer = window.setInterval(() => {
      void reload(true);
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [hasInitializing, reload]);

  const handleFirstConnect = async () => {
    setConnecting(true);
    try {
      await state.connect({
        toolkitSlug: slug,
        appName,
        where: draft.preWhere,
        projects: draft.preProjects,
        permissions: prePermissions,
      });
    } finally {
      setConnecting(false);
    }
  };

  const handleAddAnotherConnect = async () => {
    setConnecting(true);
    try {
      const res = await state.connect({
        toolkitSlug: slug,
        appName,
        label: draft.addLabel.trim() || undefined,
        where: draft.addWhere,
        projects: draft.addProjects,
      });
      if (res) draft.setAddOpen(false);
    } finally {
      setConnecting(false);
    }
  };

  const firstConnectLabel = connecting ? "Opening sign-in…" : draft.firstConnectCta;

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
            onClick={() => (accounts.length > 0 ? draft.openAddDialog() : void handleFirstConnect())}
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
              <IntegrationScopeRows
                where={draft.preWhere}
                projects={draft.preProjects}
                scopes={scopes}
                defaultScopeKind={defaultScopeKind}
                appName={appName}
                disabled={connecting}
                onChangeWhere={draft.setPreWhere}
                onChangeProjects={draft.setPreProjects}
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
        open={draft.addOpen}
        onOpenChange={(next) => {
          if (!connecting) draft.setAddOpen(next);
        }}
        title={`Add another ${appName} account`}
        description="Choose where this account works before signing in."
        size="sm"
        footer={(
          <>
            <Button size="md" variant="ghost" casing="sentence" disabled={connecting} onClick={() => draft.setAddOpen(false)}>
              Cancel
            </Button>
            <Button
              size="md"
              variant="primary"
              casing="sentence"
              disabled={connecting || !state.configured || Boolean(draft.duplicateNameError)}
              onClick={() => void handleAddAnotherConnect()}
            >
              {connecting ? "Opening sign-in…" : `Connect ${appName}`}
            </Button>
          </>
        )}
      >
        <div className="ade-app-add-form">
          <ModernRows>
            <ModernRow
              title="Account name"
              hint={draft.duplicateNameError ?? "Helps tell accounts apart (for example Work or Personal)."}
              control={(
                <input
                  type="text"
                  className="kit-input"
                  data-size="sm"
                  value={draft.addLabel}
                  placeholder={draft.suggestedPlaceholder}
                  aria-label="Account name"
                  aria-invalid={Boolean(draft.duplicateNameError) || undefined}
                  onChange={(e) => draft.setAddLabel(e.target.value)}
                />
              )}
            />
            <IntegrationScopeRows
              where={draft.addWhere}
              projects={draft.addProjects}
              scopes={scopes}
              inDialog
              defaultScopeKind={defaultScopeKind}
              appName={appName}
              disabled={connecting}
              onChangeWhere={draft.setAddWhere}
              onChangeProjects={draft.setAddProjects}
            />
          </ModernRows>
          {draft.overlapNote ? (
            <p className="ade-app-overlap-note">{draft.overlapNote}</p>
          ) : null}
        </div>
      </Dialog>
    </div>
  );
}
