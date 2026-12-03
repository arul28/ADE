/**
 * Multi-account detail page for any direct vendor MCP server in DAEX's
 * catalogue (Sentry, Supabase, Stripe, Notion, PostHog, Cloudflare, Trello, …).
 *
 * Mirrors `ComposioAppPage`:
 * - First account (0 accounts): inline pre-connect setup with Computers +
 *   Projects pickers (pre-filled with smart per-project defaults for infra /
 *   observability / tracker tools) and inline secret inputs for key-based apps.
 * - Connected accounts: editable display label, sign-in / secret status,
 *   Computers & Projects pickers, and confirmed Disconnect.
 * - "Add another account": compact Dialog generating a unique registry name
 *   (`nextUniqueMcpServerName`) with isolated vault credentials and overlap hint.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowSquareOut, ArrowsClockwise, PencilSimple, Plus } from "@phosphor-icons/react";
import {
  defaultProjectScopeForMcpCatalogue,
  matchMcpCatalogue,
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
import { WhereScopePicker } from "./WhereScopePicker";
import { ProjectScopePicker } from "./ProjectScopePicker";
import {
  describeScopeOverlap,
  projectsScopeHint,
  whereScopeHint,
  type IntegrationScopesState,
} from "./useIntegrationScopes";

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

  const statusView = useMemo((): { tone: "ok" | "checking" | "warn"; text: string } => {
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
        showToast({
          id: "integration-scope-updated",
          tone: "info",
          title: "Scope updated",
          message: "Chats pick this up on their next message.",
        });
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
      <header className="ade-app-account-head">
        <label className="ade-app-account-name">
          <input
            type="text"
            value={label}
            placeholder={entry.name}
            aria-label="Account name"
            disabled={busy || isWeb}
            onChange={(e) => setLabel(e.target.value)}
            onBlur={commitLabel}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
          />
          {!isWeb ? <PencilSimple size={12} aria-hidden /> : null}
        </label>
        <span className="ade-app-account-status">
          <i className="ade-ig-dot" data-tone={statusView.tone} aria-hidden />
          {statusView.text}
          {server.name !== entry.id ? <span className="ade-app-account-hint">{server.name}</span> : null}
        </span>
        <div className="ade-app-account-actions">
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
        </div>
      </header>

      <ModernRows>
        <ModernRow
          title="Computers"
          hint={isWeb ? "Set on your computer." : whereScopeHint(where)}
          control={(
            <WhereScopePicker
              value={where}
              machines={scopes.machines}
              loading={scopes.machinesLoading}
              error={scopes.machinesError}
              onRetry={scopes.retryMachines}
              disabled={busy || isWeb}
              onChange={(nextWhere) => void savePatch({ where: nextWhere }, true)}
            />
          )}
        />
        <ModernRow
          title="Projects"
          hint={isWeb ? "Set on your computer." : projectsScopeHint(projects)}
          control={(
            <ProjectScopePicker
              value={projects}
              projects={scopes.projects}
              loading={scopes.projectsLoading}
              error={scopes.projectsError}
              disabled={busy || isWeb}
              onChange={(nextProjects) => void savePatch({ projects: nextProjects }, true)}
            />
          )}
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

  // Inline pre-connect state (when 0 accounts exist).
  const [preWhere, setPreWhere] = useState<WhereScope>(() => scopes.defaultWhereForNewConnection());
  const [preProjects, setPreProjects] = useState<ProjectsScope>(() => scopes.defaultProjectsForApp(defaultScopeKind));
  const [preSecrets, setPreSecrets] = useState<Record<string, string>>({});
  const preEditedRef = useRef({ where: false, projects: false });

  useEffect(() => {
    preEditedRef.current = { where: false, projects: false };
    setPreWhere(scopes.defaultWhereForNewConnection());
    setPreProjects(scopes.defaultProjectsForApp(defaultScopeKind));
    setPreSecrets({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.id]);

  useEffect(() => {
    if (!preEditedRef.current.where) setPreWhere(scopes.defaultWhereForNewConnection());
  }, [scopes]);

  useEffect(() => {
    if (!preEditedRef.current.projects) setPreProjects(scopes.defaultProjectsForApp(defaultScopeKind));
  }, [defaultScopeKind, scopes]);

  // "Add another account" dialog state.
  const [addOpen, setAddOpen] = useState(false);
  const [addLabel, setAddLabel] = useState("");
  const [addWhere, setAddWhere] = useState<WhereScope>(() => scopes.defaultWhereForNewConnection());
  const [addProjects, setAddProjects] = useState<ProjectsScope>(() => scopes.defaultProjectsForApp(defaultScopeKind));
  const [addSecrets, setAddSecrets] = useState<Record<string, string>>({});

  const [phase, setPhase] = useState<"idle" | "signing-in" | "saving">("idle");
  const [error, setError] = useState<string | null>(null);
  const busy = phase !== "idle";

  const openAddDialog = () => {
    setError(null);
    setAddLabel("");
    setAddWhere(scopes.defaultWhereForNewConnection());
    setAddProjects(scopes.defaultProjectsForApp(defaultScopeKind));
    setAddSecrets({});
    setAddOpen(true);
  };

  const existingNames = useMemo(
    () => new Set(accounts.map((a) => (a.label || a.name).trim().toLowerCase()).filter(Boolean)),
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
      if (!existing.enabled) continue;
      const overlap = describeScopeOverlap(
        {
          where: normalizeWhereScope(existing.where ?? DEFAULT_WHERE_SCOPE),
          projects: normalizeProjectsScope(existing.projects ?? DEFAULT_PROJECTS_SCOPE),
        },
        { where: addWhere, projects: addProjects },
        scopes.machines,
        scopes.projects,
      );
      if (overlap) {
        const existingName = existing.label || existing.name;
        return `Agents see both ${existingName} and this account on ${overlap}.`;
      }
    }
    return null;
  }, [accounts, addOpen, addProjects, addWhere, scopes.machines, scopes.projects]);

  const connectInstance = async (input: {
    label?: string;
    where: WhereScope;
    projects: ProjectsScope;
    secretValues: Record<string, string>;
  }): Promise<boolean> => {
    setError(null);
    const existingNames = registry.servers.map((s) => s.name);
    const serverName = existingNames.includes(entry.id)
      ? nextUniqueMcpServerName(entry.id, input.label, existingNames)
      : entry.id;
    const server = mcpCatalogueServer(entry, {
      name: serverName,
      label: input.label,
      where: input.where,
      projects: input.projects,
    });

    if (entry.auth === "oauth") {
      setPhase("signing-in");
      const signRes = await registry.signIn(server);
      if (!signRes.ok) {
        setPhase("idle");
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
    setPhase("idle");
    if (saveErr) {
      // Avoid leaving an orphaned OAuth token in the vault if creating the server failed.
      if (entry.auth === "oauth") void registry.signOut(server.name);
      setError(saveErr);
      return false;
    }
    showToast({ tone: "success", title: `${entry.name} connected` });
    return true;
  };

  const preMissingRequired = secretSpecs.some((spec) => !(preSecrets[spec.name] ?? "").trim());
  const addMissingRequired = secretSpecs.some((spec) => !(addSecrets[spec.name] ?? "").trim());

  const firstConnectLabel = useMemo(() => {
    if (phase === "signing-in") return "Waiting for sign-in…";
    if (phase === "saving") return "Connecting…";
    if (preProjects.mode === "only" && preProjects.projects.length === 1) {
      const target = scopes.projects.find((p) =>
        p.key.toLowerCase() === preProjects.projects[0]!.toLowerCase()
        || (p.aliases ?? []).some((a) => a.toLowerCase() === preProjects.projects[0]!.toLowerCase()),
      );
      if (target) return `Connect ${entry.name} for ${target.name}`;
    }
    return `Connect ${entry.name}`;
  }, [entry.name, phase, preProjects, scopes.projects]);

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
                  where: preWhere,
                  projects: preProjects,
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
          model={{
            id: `vendor-error-${entry.id}`,
            tone: "error",
            title: error,
          }}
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
              <ModernRow
                title="Computers"
                hint={isWeb ? "Set on your computer." : whereScopeHint(preWhere)}
                control={(
                  <WhereScopePicker
                    value={preWhere}
                    machines={scopes.machines}
                    loading={scopes.machinesLoading}
                    error={scopes.machinesError}
                    onRetry={scopes.retryMachines}
                    disabled={busy || isWeb}
                    onChange={(next) => {
                      preEditedRef.current.where = true;
                      setPreWhere(next);
                    }}
                  />
                )}
              />
              <ModernRow
                title="Projects"
                hint={isWeb ? "Set on your computer." : projectsScopeHint(preProjects, defaultScopeKind, entry.name)}
                control={(
                  <ProjectScopePicker
                    value={preProjects}
                    projects={scopes.projects}
                    loading={scopes.projectsLoading}
                    error={scopes.projectsError}
                    disabled={busy || isWeb}
                    onChange={(next) => {
                      preEditedRef.current.projects = true;
                      setPreProjects(next);
                    }}
                  />
                )}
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
        open={addOpen}
        onOpenChange={(next) => {
          if (!busy) setAddOpen(next);
        }}
        title={`Add another ${entry.name} account`}
        description="Each account keeps its own sign-in and scope."
        size="sm"
        footer={(
          <>
            <Button size="md" variant="ghost" casing="sentence" disabled={busy} onClick={() => setAddOpen(false)}>
              Cancel
            </Button>
            <Button
              size="md"
              variant="primary"
              casing="sentence"
              disabled={busy || !canConnect || addMissingRequired || Boolean(duplicateNameError)}
              onClick={async () => {
                const ok = await connectInstance({
                  label: addLabel.trim() || undefined,
                  where: addWhere,
                  projects: addProjects,
                  secretValues: addSecrets,
                });
                if (ok) setAddOpen(false);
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
                  disabled={busy}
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
                  disabled={busy}
                  onChange={setAddWhere}
                />
              )}
            />
            <ModernRow
              title="Projects"
              hint={projectsScopeHint(addProjects, defaultScopeKind, entry.name)}
              control={(
                <ProjectScopePicker
                  value={addProjects}
                  projects={scopes.projects}
                  loading={scopes.projectsLoading}
                  error={scopes.projectsError}
                  inDialog
                  disabled={busy}
                  onChange={setAddProjects}
                />
              )}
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
          {overlapNote ? (
            <p className="ade-app-overlap-note">{overlapNote}</p>
          ) : null}
          {error ? (
            <Banner layout="inline" model={{ id: `vendor-add-err-${entry.id}`, tone: "error", title: error }} />
          ) : null}
        </div>
      </Dialog>
    </div>
  );
}
