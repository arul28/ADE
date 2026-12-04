/**
 * Multi-account detail page for any direct vendor MCP server in DAEX's
 * catalogue (Sentry, Supabase, Stripe, Notion, PostHog, Cloudflare, Trello, …).
 *
 * Shares `useNewAccountDraft`, `IntegrationScopeRows`, and `IntegrationAccountHeader`
 * with `ComposioAppPage`.
 */

import { useEffect, useMemo, useState } from "react";
import { ArrowSquareOut, ArrowsClockwise, Plus } from "@phosphor-icons/react";
import {
  defaultProjectScopeForMcpCatalogue,
  matchMcpCatalogue,
  mcpCatalogueEntry,
  mcpCatalogueSecretValue,
  mcpCatalogueServer,
  type McpCatalogueEntry,
} from "../../../../shared/mcpCatalogue";
import {
  nextUniqueMcpServerName,
  type McpRegistryServer,
  type McpSecretField,
} from "../../../../shared/mcpRegistry";
import {
  DEFAULT_PROJECTS_SCOPE,
  DEFAULT_WHERE_SCOPE,
  normalizeProjectsScope,
  normalizeWhereScope,
  type ProjectsScope,
  type WhereScope,
} from "../../../../shared/whereScope";
import { BRAND } from "../../../../shared/brand";
import { isWebClientMode } from "../../../lib/webClientMode";
import { openExternalUrl } from "../../../lib/openExternal";
import { showToast } from "../../app/toast/toastStore";
import { Button } from "../../ui/Button";
import { Dialog, confirmDialog } from "../../ui/dialog";
import { Banner } from "../../ui/notice";
import { ModernRow, ModernRows, ModernSection } from "../primitives";
import { SolidLogo } from "../providers/ProviderHero";
import { mcpCatalogueBrand } from "../mcp/mcpCatalogueBrand";
import { missingMcpSecrets, type McpRegistryApi, type McpSecretValue } from "../mcp/useMcpRegistry";
import type { IntegrationScopesState } from "./useIntegrationScopes";
import {
  IntegrationAccountHeader,
  IntegrationScopeRows,
  notifyScopeUpdated,
  useNewAccountDraft,
  type IntegrationStatusTone,
} from "./integrationAppShared";

function VendorAccountCard({
  entry,
  server,
  registry,
  scopes,
  isWeb,
}: {
  entry: McpCatalogueEntry;
  server: McpRegistryServer;
  registry: McpRegistryApi;
  scopes: IntegrationScopesState;
  isWeb: boolean;
}) {
  const [label, setLabel] = useState(server.label || (server.name === entry.id ? entry.name : server.name));
  const [busy, setBusy] = useState(false);
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    setLabel(server.label || (server.name === entry.id ? entry.name : server.name));
  }, [entry.id, entry.name, server.label, server.name]);

  const where = normalizeWhereScope(server.where ?? DEFAULT_WHERE_SCOPE);
  const projects = normalizeProjectsScope(server.projects ?? DEFAULT_PROJECTS_SCOPE);
  const signIn = registry.check?.signIns.get(server.name) ?? null;
  const heldKeys = registry.check?.heldSecretKeys;
  const missing = heldKeys ? missingMcpSecrets(server, heldKeys) : [];
  const missingCmd = server.transport === "stdio" && registry.check?.missingCommands.has(server.name);

  const statusView = useMemo((): { tone: IntegrationStatusTone; text: string } => {
    if (!server.enabled) return { tone: "warn", text: "Turned off" };
    if (signingIn) return { tone: "checking", text: "Waiting for sign-in…" };
    if (signIn?.state === "expired") return { tone: "warn", text: "Sign-in expired" };
    if (signIn?.state === "needed") return { tone: "warn", text: "Sign in required" };
    if (missing.length > 0) return { tone: "warn", text: "Missing key" };
    if (missingCmd) return { tone: "warn", text: "Command not found" };
    return { tone: "ok", text: isWeb ? "On your computers" : "Connected" };
  }, [isWeb, missing.length, missingCmd, server.enabled, signIn?.state, signingIn]);

  const savePatch = async (patch: Partial<McpRegistryServer>, notifyScope = false) => {
    setBusy(true);
    try {
      const next: McpRegistryServer = {
        ...server,
        ...patch,
        catalogueId: server.catalogueId ?? entry.id,
      };
      const err = await registry.saveServer(next, [], "edit");
      if (err) {
        showToast({ tone: "error", title: `Couldn't update ${entry.name}`, message: err });
      } else if (notifyScope) {
        notifyScopeUpdated();
      }
    } finally {
      setBusy(false);
    }
  };

  const commitLabel = () => {
    const trimmed = label.trim();
    const current = server.label || (server.name === entry.id ? entry.name : server.name);
    if (!trimmed || trimmed === current) return;
    void savePatch({ label: trimmed });
  };

  const handleSignIn = async () => {
    setSigningIn(true);
    try {
      const res = await registry.signIn(server);
      if (!res.ok && !res.cancelled) {
        showToast({ tone: "error", title: `${entry.name} sign-in failed`, message: res.message });
      }
    } finally {
      setSigningIn(false);
    }
  };

  const handleDisconnect = async () => {
    const displayName = server.label || server.name;
    const ok = await confirmDialog({
      title: `Disconnect ${displayName}?`,
      message: `Removes this ${entry.name} connection and its saved credentials from your ${BRAND.NAME} account.`,
      confirmLabel: "Disconnect",
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const err = await registry.removeServer(server.name);
      if (err) showToast({ tone: "error", title: `Couldn't disconnect ${entry.name}`, message: err });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="ade-app-account">
      <IntegrationAccountHeader
        label={label}
        placeholder={entry.name}
        disabled={busy}
        readOnly={isWeb}
        onChangeLabel={setLabel}
        onCommitLabel={commitLabel}
        statusTone={statusView.tone}
        statusText={statusView.text}
        statusHint={server.name !== entry.id ? server.name : null}
        actions={(
          <>
            {!isWeb && entry.auth === "oauth" && (signIn?.state === "needed" || signIn?.state === "expired") ? (
              <Button
                size="sm"
                variant="outline"
                casing="sentence"
                disabled={busy || signingIn}
                onClick={() => void handleSignIn()}
              >
                {signingIn ? "Signing in…" : signIn.state === "expired" ? "Sign in again" : "Sign in"}
              </Button>
            ) : null}
            {!isWeb ? (
              <Button
                size="sm"
                variant="ghost"
                casing="sentence"
                disabled={busy}
                onClick={() => void handleDisconnect()}
              >
                Disconnect
              </Button>
            ) : null}
          </>
        )}
      />

      <ModernRows>
        <IntegrationScopeRows
          where={where}
          projects={projects}
          scopes={scopes}
          disabled={busy || isWeb}
          hidePersonalChats
          readOnlyHint={isWeb ? "Set on your computer." : null}
          onChangeWhere={(nextWhere) => void savePatch({ where: nextWhere }, true)}
          onChangeProjects={(nextProjects) => void savePatch({ projects: nextProjects }, true)}
        />
        <ModernRow
          title="Permissions"
          hint={`Direct ${entry.publisher} connector.`}
          control={<span className="ade-app-default">Follows chat access level</span>}
        />
      </ModernRows>
    </section>
  );
}

export function VendorMcpAppPage({
  entry,
  registry,
  scopes,
  onOpenAdvanced,
}: {
  entry: McpCatalogueEntry;
  registry: McpRegistryApi;
  scopes: IntegrationScopesState;
  onOpenAdvanced: () => void;
}) {
  const isWeb = isWebClientMode();
  const brand = mcpCatalogueBrand(entry);
  const defaultScopeKind = defaultProjectScopeForMcpCatalogue(entry);
  const accounts = useMemo(
    () => registry.servers.filter((server) => server.name === entry.id || matchMcpCatalogue(server)?.id === entry.id),
    [entry.id, registry.servers],
  );
  const field: McpSecretField = entry.transport === "stdio" ? "env" : "header";
  const secretSpecs = entry.secrets ?? [];

  const draftAccounts = useMemo(
    () => accounts.map((server) => ({
      displayName: server.label || server.name,
      active: server.enabled,
      where: normalizeWhereScope(server.where ?? DEFAULT_WHERE_SCOPE),
      projects: normalizeProjectsScope(server.projects ?? DEFAULT_PROJECTS_SCOPE),
    })),
    [accounts],
  );

  const draft = useNewAccountDraft({
    resetKey: entry.id,
    appName: entry.name,
    defaultScopeKind,
    scopes,
    accounts: draftAccounts,
  });

  const [preSecrets, setPreSecrets] = useState<Record<string, string>>({});
  const [addSecrets, setAddSecrets] = useState<Record<string, string>>({});
  const [phase, setPhase] = useState<"idle" | "signing-in" | "saving">("idle");
  const [error, setError] = useState<string | null>(null);
  const busy = phase !== "idle";

  useEffect(() => {
    setPreSecrets({});
    setError(null);
  }, [entry.id]);

  const openAddDialog = () => {
    setError(null);
    setAddSecrets({});
    draft.openAddDialog();
  };

  const connectInstance = async (input: {
    label?: string;
    where: WhereScope;
    projects: ProjectsScope;
    secretValues: Record<string, string>;
  }): Promise<boolean> => {
    setError(null);
    const registryNames = registry.servers.map((s) => s.name);
    const serverName = registryNames.includes(entry.id)
      ? nextUniqueMcpServerName(entry.id, input.label, registryNames)
      : entry.id;
    const server = mcpCatalogueServer(entry, {
      name: serverName,
      label: input.label,
      where: input.where,
      projects: input.projects,
    });

    try {
      if (entry.auth === "oauth") {
        setPhase("signing-in");
        const signRes = await registry.signIn(server);
        if (!signRes.ok) {
          if (!signRes.cancelled) setError(signRes.message);
          return false;
        }
      }

      setPhase("saving");
      const secrets: McpSecretValue[] = [];
      for (const spec of secretSpecs) {
        const raw = (input.secretValues[spec.name] ?? "").trim();
        if (!raw) continue;
        secrets.push({
          field,
          name: spec.name,
          value: mcpCatalogueSecretValue(entry, spec.name, raw),
        });
      }
      const saveErr = await registry.saveServer(server, secrets, "create");
      if (saveErr) {
        if (entry.auth === "oauth") void registry.signOut(server.name);
        setError(saveErr);
        return false;
      }
      showToast({ tone: "success", title: `${entry.name} connected` });
      return true;
    } finally {
      setPhase("idle");
    }
  };

  const preMissingRequired = secretSpecs.some((spec) => !(preSecrets[spec.name] ?? "").trim());
  const addMissingRequired = secretSpecs.some((spec) => !(addSecrets[spec.name] ?? "").trim());
  const firstConnectLabel = phase === "signing-in"
    ? "Waiting for sign-in…"
    : phase === "saving"
      ? "Connecting…"
      : draft.firstConnectCta;
  const canConnect = !isWeb && registry.phase === "ready";

  return (
    <div className="ade-ig-page ade-app-page">
      <header className="ade-app-hero">
        <span className="ade-ca-mark" style={{ ...brand.banner, width: 56, height: 56 }} aria-hidden>
          <SolidLogo spec={{ ...brand.logo, size: 32 }} straight />
        </span>
        <div className="ade-app-hero-text">
          <h2>{entry.name}</h2>
          <p>{entry.description}</p>
        </div>
        <div className="ade-app-hero-actions">
          {accounts.length > 0 ? (
            <Button
              size="md"
              variant="ghost"
              casing="sentence"
              aria-label="Refresh"
              title="Refresh"
              onClick={() => void registry.reload(true)}
            >
              <ArrowsClockwise size={14} />
            </Button>
          ) : null}
          <Button
            size="md"
            variant={accounts.length > 0 ? "outline" : "primary"}
            casing="sentence"
            disabled={busy || !canConnect || (accounts.length === 0 && preMissingRequired)}
            onClick={() => {
              if (accounts.length > 0) {
                openAddDialog();
              } else {
                void connectInstance({
                  where: draft.preWhere,
                  projects: draft.preProjects,
                  secretValues: preSecrets,
                });
              }
            }}
          >
            {accounts.length > 0 ? <Plus size={13} weight="bold" /> : null}
            {accounts.length > 0 ? "Add another account" : firstConnectLabel}
          </Button>
        </div>
      </header>

      {isWeb ? (
        <Banner
          layout="inline"
          model={{
            id: `vendor-web-${entry.id}`,
            tone: "neutral",
            title: `Add or change ${entry.name} on your computer.`,
            detail: `Direct connectors store credentials in your computer's ${BRAND.NAME} vault.`,
          }}
        />
      ) : null}

      {error ? (
        <Banner
          layout="inline"
          model={{ id: `vendor-error-${entry.id}`, tone: "error", title: error }}
        />
      ) : null}

      {accounts.length > 0 ? (
        accounts.map((server) => (
          <VendorAccountCard
            key={server.name}
            entry={entry}
            server={server}
            registry={registry}
            scopes={scopes}
            isWeb={isWeb}
          />
        ))
      ) : (
        <>
          <ModernSection group={`vendor-where-${entry.id}`} title="Where it works">
            <ModernRows>
              <IntegrationScopeRows
                where={draft.preWhere}
                projects={draft.preProjects}
                scopes={scopes}
                disabled={busy || isWeb}
                hidePersonalChats
                defaultScopeKind={defaultScopeKind}
                appName={entry.name}
                readOnlyHint={isWeb ? "Set on your computer." : null}
                onChangeWhere={draft.setPreWhere}
                onChangeProjects={draft.setPreProjects}
              />
              <ModernRow
                title="Permissions"
                hint={`Direct ${entry.publisher} connector.`}
                control={<span className="ade-app-default">Follows chat access level</span>}
              />
            </ModernRows>
          </ModernSection>

          {secretSpecs.length > 0 && !isWeb ? (
            <ModernSection
              group={`vendor-keys-${entry.id}`}
              title="Credentials"
              hint={`Saved encrypted in your ${BRAND.NAME} vault.`}
            >
              <ModernRows>
                {secretSpecs.map((spec) => (
                  <ModernRow
                    key={spec.name}
                    title={spec.label}
                    hint="Stored in your vault."
                    control={(
                      <input
                        type="password"
                        className="kit-input"
                        data-size="sm"
                        value={preSecrets[spec.name] ?? ""}
                        placeholder={spec.label}
                        aria-label={spec.label}
                        disabled={busy}
                        onChange={(e) => setPreSecrets((prev) => ({ ...prev, [spec.name]: e.target.value }))}
                      />
                    )}
                  />
                ))}
                {entry.tokenUrl ? (
                  <ModernRow
                    title={`Create a ${entry.name} key`}
                    hint={entry.tokenUrl.replace(/^https?:\/\//, "")}
                    control={(
                      <Button
                        size="sm"
                        variant="ghost"
                        casing="sentence"
                        onClick={() => openExternalUrl(entry.tokenUrl!)}
                      >
                        Open <ArrowSquareOut size={12} aria-hidden />
                      </Button>
                    )}
                  />
                ) : null}
              </ModernRows>
            </ModernSection>
          ) : null}
        </>
      )}

      <div className="ade-app-footer-row">
        <p className="ade-app-trust-line">
          By {entry.publisher}.{" "}
          {entry.docsUrl ? (
            <button
              type="button"
              className="ade-app-inline-link"
              onClick={() => openExternalUrl(entry.docsUrl)}
            >
              Docs
            </button>
          ) : null}
        </p>
        {!isWeb ? (
          <button type="button" className="ade-app-inline-link" onClick={onOpenAdvanced}>
            Advanced connector settings
          </button>
        ) : null}
      </div>

      <Dialog
        open={draft.addOpen}
        onOpenChange={(next) => {
          if (!busy) draft.setAddOpen(next);
        }}
        title={`Add another ${entry.name} account`}
        description="Each account keeps its own sign-in and scope."
        size="sm"
        footer={(
          <>
            <Button size="md" variant="ghost" casing="sentence" disabled={busy} onClick={() => draft.setAddOpen(false)}>
              Cancel
            </Button>
            <Button
              size="md"
              variant="primary"
              casing="sentence"
              disabled={busy || !canConnect || addMissingRequired || Boolean(draft.duplicateNameError)}
              onClick={async () => {
                const ok = await connectInstance({
                  label: draft.addLabel.trim() || undefined,
                  where: draft.addWhere,
                  projects: draft.addProjects,
                  secretValues: addSecrets,
                });
                if (ok) draft.setAddOpen(false);
              }}
            >
              {phase === "signing-in" ? "Waiting for sign-in…" : phase === "saving" ? "Connecting…" : `Connect ${entry.name}`}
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
                  disabled={busy}
                  onChange={(e) => draft.setAddLabel(e.target.value)}
                />
              )}
            />
            <IntegrationScopeRows
              where={draft.addWhere}
              projects={draft.addProjects}
              scopes={scopes}
              inDialog
              hidePersonalChats
              defaultScopeKind={defaultScopeKind}
              appName={entry.name}
              disabled={busy}
              onChangeWhere={draft.setAddWhere}
              onChangeProjects={draft.setAddProjects}
            />
            {secretSpecs.map((spec) => (
              <ModernRow
                key={spec.name}
                title={spec.label}
                hint="Stored in your vault."
                control={(
                  <input
                    type="password"
                    className="kit-input"
                    data-size="sm"
                    value={addSecrets[spec.name] ?? ""}
                    placeholder={spec.label}
                    aria-label={spec.label}
                    disabled={busy}
                    onChange={(e) => setAddSecrets((prev) => ({ ...prev, [spec.name]: e.target.value }))}
                  />
                )}
              />
            ))}
          </ModernRows>
          {draft.overlapNote ? (
            <p className="ade-app-overlap-note">{draft.overlapNote}</p>
          ) : null}
          {error ? (
            <Banner layout="inline" model={{ id: `vendor-add-err-${entry.id}`, tone: "error", title: error }} />
          ) : null}
        </div>
      </Dialog>
    </div>
  );
}

/** Looks up the full catalogue entry inside this lazy chunk so `settingsTabContent` stays off `mcpCatalogueEntries`. */
export function VendorMcpAppPageById({
  entryId,
  registry,
  scopes,
  onOpenAdvanced,
}: {
  entryId: string;
  registry: McpRegistryApi;
  scopes: IntegrationScopesState;
  onOpenAdvanced: () => void;
}) {
  const entry = mcpCatalogueEntry(entryId);
  if (!entry) return null;
  return (
    <VendorMcpAppPage
      entry={entry}
      registry={registry}
      scopes={scopes}
      onOpenAdvanced={onOpenAdvanced}
    />
  );
}
