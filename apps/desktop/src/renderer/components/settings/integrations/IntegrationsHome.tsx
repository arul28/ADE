/**
 * Settings › Integrations: unified "Connect apps" home.
 *
 * Combines DAEX's built-in integrations (GitHub, Linear, Jira), all 7
 * "This Mac" native apps (Messages, Contacts, Notes, Reminders, Calendar,
 * Mail, Location), Composio one-click OAuth apps (~65 curated + live search
 * over the rest of Composio's managed OAuth catalogue), and direct vendor
 * connections (Notion, Stripe, Sentry, Supabase, Trello, …) into one clean,
 * jargon-free catalogue — no "MCP" terminology in the main UI.
 */

import React, { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  CaretRight,
  Check,
  DownloadSimple,
  MagnifyingGlass,
  Plugs,
  Plus,
} from "@phosphor-icons/react";
import type { OpenProjectBinding } from "../../../../shared/types";
import { captureError } from "../../../../shared/sentry/capture";
import { connectProviderSpec } from "../../../../shared/integrationConnect";
import {
  MCP_CATALOGUE,
  matchMcpCatalogue,
  mcpCatalogueEntry,
  type McpCatalogueEntry,
} from "../../../../shared/mcpCatalogue";
import {
  COMPOSIO_CURATED_APPS,
  composioCuratedApp,
  composioLogoUrl,
  type ComposioCuratedCategory,
} from "../../../../shared/composioConnections";
import {
  MAC_APP_IDS,
  MAC_APPS_META,
  type MacAppId,
} from "../../../../shared/types/macAppsIntegration";
import {
  mcpCatalogueAnchor,
  mcpCatalogueIdFromAnchor,
  settingsEntryById,
} from "../settingsManifest";
import { decodeSettingsHash } from "../settingsHash";
import type { McpRegistryServer } from "../../../../shared/mcpRegistry";
import {
  INTEGRATION_IDS,
  integrationBrand,
  integrationThemeVars,
  type IntegrationId,
} from "./integrationBrand";
import type { IntegrationTone } from "./IntegrationChrome";
import { SolidLogo } from "../providers/ProviderHero";
import { useMcpRegistry } from "../mcp/useMcpRegistry";
import { MCP_ACCENT, mcpCatalogueBrand } from "../mcp/mcpCatalogueBrand";
import { McpCatalogueAddDialog } from "../mcp/McpCatalogueAddDialog";
import { McpServerDialog } from "../mcp/McpServerDialog";
import { showToast } from "../../app/toast/toastStore";
import { requirePin } from "../../../state/repositoryScope";
import { MachineIntegrationWarning } from "./MachineIntegrationWarning";
import { BRAND } from "../../../../shared/brand";
import { isWebClientMode } from "../../../lib/webClientMode";
import { Banner } from "../../ui/notice";
import { MacAppGlyph } from "./MacAppDetailPage";
import type { ComposioConnectionsState } from "./useComposioConnections";
import type { MacAppsState } from "./useMacApps";
import "../providers/providerPage.css";
import "./integrationPage.css";

/** A sub-page under Settings › Integrations. */
export type IntegrationsPageId =
  | IntegrationId
  | "mcp"
  | `mac-${MacAppId}`
  | `app-${string}`;

type Summary = {
  tone: IntegrationTone;
  label: string;
  savedIn?: string;
};

const CHECKING: Summary = { tone: "checking", label: "Checking…" };
const UNKNOWN: Summary = { tone: "neutral", label: "Couldn't check" };
const OFFLINE: Summary = { tone: "neutral", label: "Machine offline" };

const DESCRIPTIONS: Record<IntegrationId, string> = {
  github: "PRs, reviews, checks, and repository issues.",
  linear: "Issues, projects, and lane links.",
  jira: "Jira Cloud issues tied to your projects.",
};

function savedIn(id: IntegrationId, summary?: Summary): string {
  return summary?.savedIn ?? (connectProviderSpec(id).savedScope === "account" ? "Your account" : "This project");
}

async function readSummary(id: IntegrationId, pin: OpenProjectBinding | null): Promise<Summary> {
  if (id === "github") {
    const status = await window.ade.github.getStatus(undefined, pin);
    if (status.connected) {
      return {
        tone: "ok",
        label: status.userLogin ? `Connected as ${status.userLogin}` : "Connected",
        savedIn: status.authSource === "pat"
          || status.authSource === "account_gh"
          || status.authSource === "account_app"
          || (status.authSource === "gh" && status.accountCredentials?.ghSharedFromHere)
          ? "Your account"
          : "This computer",
      };
    }
    if (status.authFailure || status.credentialStoreUnreadable) return { tone: "warn", label: "Needs attention" };
    return { tone: "neutral", label: "Not connected" };
  }
  if (id === "linear") {
    const cto = window.ade.cto;
    if (!cto) return UNKNOWN;
    const status = await cto.getLinearConnectionStatus(requirePin(pin));
    if (status.connected) {
      const workspace = status.organizationName?.trim() || status.organizationUrlKey?.trim();
      return { tone: "ok", label: workspace ? `Connected to ${workspace}` : "Connected" };
    }
    return { tone: "neutral", label: "Not connected" };
  }
  const status = await window.ade.jira.getConnectionStatus(pin);
  if (status.error) return { tone: "warn", label: "Needs attention" };
  if (status.connected) {
    const site = status.siteUrl?.replace(/^https?:\/\//, "").replace(/\/$/, "");
    return { tone: "ok", label: site ? `Connected to ${site}` : "Connected" };
  }
  return { tone: "neutral", label: "Not connected" };
}

function useIntegrationSummaries(
  pin: OpenProjectBinding | null,
  online: boolean,
  ids: readonly IntegrationId[],
): Record<IntegrationId, Summary> {
  const [summaries, setSummaries] = useState<Record<IntegrationId, Summary>>({
    github: CHECKING,
    linear: CHECKING,
    jira: CHECKING,
  });
  useEffect(() => {
    let cancelled = false;
    if (!online) {
      setSummaries({ github: OFFLINE, linear: OFFLINE, jira: OFFLINE });
      return undefined;
    }
    setSummaries({ github: CHECKING, linear: CHECKING, jira: CHECKING });
    for (const id of ids) {
      readSummary(id, pin)
        .then((summary) => { if (!cancelled) setSummaries((prev) => ({ ...prev, [id]: summary })); })
        .catch((error: unknown) => {
          captureError(error, {
            tags: { feature: "integrations_settings", action: "read_status", integration: id },
            fingerprint: ["integrations_settings", "read_status", id],
            handled: true,
          });
          if (!cancelled) setSummaries((prev) => ({ ...prev, [id]: UNKNOWN }));
        });
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pin?.key, online, ids.join(",")]);
  return summaries;
}

type CategoryTabId =
  | "popular"
  | "all"
  | "mac"
  | "connected"
  | "google"
  | "microsoft"
  | "communication"
  | "social"
  | "productivity"
  | "dev"
  | "data"
  | "design"
  | "crm"
  | "finance";

function mapMcpCategory(category: McpCatalogueEntry["category"]): CategoryTabId {
  switch (category) {
    case "dev":
    case "observability":
    case "browser":
    case "reference":
      return "dev";
    case "data":
    case "search":
      return "data";
    case "design":
      return "design";
    case "payments":
      return "finance";
    case "docs":
    case "productivity":
    default:
      return "productivity";
  }
}

const POPULAR_VENDOR_IDS = new Set([
  "notion",
  "stripe",
  "sentry",
  "supabase",
  "posthog",
  "cloudflare",
  "trello",
  "neon",
  "playwright",
]);

function matches(query: string, ...fields: Array<string | undefined>): boolean {
  if (!query) return true;
  return fields.some((field) => field?.toLowerCase().includes(query));
}

function ComposioLogoTile({ slug, name, accent, glyph }: { slug: string; name: string; accent: string; glyph: string }) {
  return (
    <span className="ade-ca-icon" style={{ background: accent }} aria-hidden>
      <img
        src={composioLogoUrl(slug)}
        alt=""
        loading="lazy"
        onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
      />
      <span className="ade-ca-glyph">{glyph || name.slice(0, 2).toUpperCase()}</span>
    </span>
  );
}

function IntegrationMark({ server, entry, integration }: {
  server?: McpRegistryServer;
  entry?: McpCatalogueEntry | null;
  integration?: IntegrationId;
}) {
  if (integration) {
    const brand = integrationBrand(integration);
    return (
      <span className="ade-ix-mark" style={brand.banner} data-light={brand.lightBanner ? "true" : undefined}>
        <SolidLogo spec={{ ...brand.logo, size: 20 }} straight />
      </span>
    );
  }
  if (entry) {
    const brand = mcpCatalogueBrand(entry);
    return (
      <span className="ade-ix-mark" style={brand.banner}>
        <SolidLogo spec={{ ...brand.logo, size: 20 }} straight />
      </span>
    );
  }
  return (
    <span className="ade-ix-mark ade-ix-mark-plain" title={server?.name}>
      <Plugs size={17} weight="duotone" />
    </span>
  );
}

type UnifiedRow = {
  key: string;
  kind: "builtin" | "mac" | "composio" | "vendor";
  name: string;
  description: string;
  category: CategoryTabId;
  popular: boolean;
  connected: boolean;
  connectedLabel?: string;
  accent: string;
  anchor?: string;
  testId?: string;
  icon: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
};

export function IntegrationsHome({
  pin,
  machineOnline = true,
  integrations = INTEGRATION_IDS,
  composio,
  macApps,
  onOpen,
}: {
  pin: OpenProjectBinding | null;
  machineOnline?: boolean;
  integrations?: readonly IntegrationId[];
  composio: ComposioConnectionsState;
  macApps: MacAppsState;
  onOpen: (page: IntegrationsPageId, server?: string) => void;
}) {
  const summaries = useIntegrationSummaries(pin, machineOnline, integrations);
  const registry = useMcpRegistry();
  const isWeb = isWebClientMode();
  const showMacTab = !isWeb && macApps.supported && (pin === null || pin.kind !== "remote");

  const [tab, setTab] = useState<CategoryTabId>("popular");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<McpCatalogueEntry | null>(null);
  const [addingOwn, setAddingOwn] = useState(false);

  const needle = query.trim().toLowerCase();
  const servers = registry.servers;
  const canAddVendor = !isWeb && registry.phase === "ready";

  // Map active Composio accounts by toolkit slug.
  const composioBySlug = useMemo(() => {
    const map = new Map<string, number>();
    for (const conn of composio.connections) {
      if (conn.status === "active" || conn.status === "initializing") {
        map.set(conn.toolkitSlug, (map.get(conn.toolkitSlug) ?? 0) + 1);
      }
    }
    return map;
  }, [composio.connections]);

  const connectedVendorByEntry = useMemo(() => {
    const map = new Map<string, McpRegistryServer>();
    for (const server of servers) {
      map.set(server.name, server);
      const entry = matchMcpCatalogue(server);
      if (entry) map.set(entry.id, server);
    }
    return map;
  }, [servers]);

  // Preserve `#add-mcp-<id>` deeplinks from Settings search / chat cards.
  const location = useLocation();
  const navigate = useNavigate();
  const linkedEntry = mcpCatalogueEntry(mcpCatalogueIdFromAnchor(decodeSettingsHash(location.hash)));
  const [linkedDialog, setLinkedDialog] = useState<string | null>(null);
  const addedAs = (entryId: string) =>
    servers.find((server) => server.name === entryId || matchMcpCatalogue(server)?.id === entryId);

  useEffect(() => {
    if (!linkedDialog || adding?.id !== linkedDialog) return;
    const added = addedAs(linkedDialog);
    if (!added) return;
    setLinkedDialog(null);
    setAdding(null);
    onOpen("mcp", added.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [servers, linkedDialog]);

  useEffect(() => {
    if (!linkedEntry || linkedEntry.native || !canAddVendor) return;
    const added = addedAs(linkedEntry.id);
    if (added) {
      onOpen("mcp", added.name);
      return;
    }
    const params = new URLSearchParams(location.search);
    params.delete("integration");
    params.delete("mcpServer");
    navigate({ pathname: location.pathname, search: `?${params.toString()}`, hash: "" }, { replace: true });
    setAdding(linkedEntry);
    setLinkedDialog(linkedEntry.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedEntry?.id, canAddVendor]);

  // Build the unified list of all connectable apps across all 4 sources.
  const allRows = useMemo<UnifiedRow[]>(() => {
    const rows: UnifiedRow[] = [];

    // 1. Built into DAEX (GitHub, Linear, Jira)
    for (const id of integrations) {
      const brand = integrationBrand(id);
      const summary = summaries[id];
      rows.push({
        key: `builtin:${id}`,
        kind: "builtin",
        name: brand.label,
        description: DESCRIPTIONS[id],
        category: id === "github" ? "dev" : "productivity",
        popular: id === "github" || id === "linear",
        connected: summary.tone === "ok",
        connectedLabel: summary.tone === "ok" ? "Connected" : undefined,
        accent: brand.accent,
        anchor: settingsEntryById(`integrations.${id}`)?.anchor,
        testId: `integration-tile-${id}`,
        icon: <IntegrationMark integration={id} />,
        disabled: !machineOnline,
        onClick: () => onOpen(id),
      });
    }

    // 2. All 7 "This Mac" native apps (macOS only)
    if (showMacTab) {
      for (const id of MAC_APP_IDS) {
        const meta = MAC_APPS_META[id];
        const st = macApps.statuses.find((s) => s.id === id);
        rows.push({
          key: `mac:${id}`,
          kind: "mac",
          name: meta.name,
          description: meta.description,
          category: "mac",
          popular: id === "messages" || id === "contacts",
          connected: Boolean(st?.connected),
          connectedLabel: st?.connected ? "Connected" : undefined,
          accent: meta.accent,
          testId: `integration-mac-${id}`,
          icon: (
            <span className="ade-ca-icon" style={{ background: meta.accent }} aria-hidden>
              <MacAppGlyph id={id} size={18} />
            </span>
          ),
          onClick: () => onOpen(`mac-${id}`),
        });
      }
    }

    // 3. Curated ~65 plug-and-play Composio OAuth apps
    const curatedSlugs = new Set<string>();
    for (const app of COMPOSIO_CURATED_APPS) {
      curatedSlugs.add(app.slug);
      const count = composioBySlug.get(app.slug) ?? 0;
      rows.push({
        key: `composio:${app.slug}`,
        kind: "composio",
        name: app.name,
        description: app.description,
        category: app.category as ComposioCuratedCategory,
        popular: Boolean(app.popular),
        connected: count > 0,
        connectedLabel: count > 1 ? `${count} accounts` : count === 1 ? "Connected" : undefined,
        accent: app.accent,
        testId: `integrations-app-${app.slug}`,
        icon: <ComposioLogoTile slug={app.slug} name={app.name} accent={app.accent} glyph={app.glyph} />,
        onClick: () => onOpen(`app-${app.slug}`),
      });
    }

    // 3b. Extra plug-and-play Composio OAuth apps from the live catalog (shown on search or if connected!)
    for (const item of composio.remoteCatalog) {
      if (curatedSlugs.has(item.slug)) continue;
      const count = composioBySlug.get(item.slug) ?? 0;
      if (!needle && count === 0) continue;
      rows.push({
        key: `composio:${item.slug}`,
        kind: "composio",
        name: item.name,
        description: item.description || `Connect your ${item.name} account.`,
        category: "productivity",
        popular: false,
        connected: count > 0,
        connectedLabel: count > 1 ? `${count} accounts` : count === 1 ? "Connected" : undefined,
        accent: "#6366F1",
        testId: `integrations-app-${item.slug}`,
        icon: <ComposioLogoTile slug={item.slug} name={item.name} accent="#6366F1" glyph={item.name.slice(0, 2).toUpperCase()} />,
        onClick: () => onOpen(`app-${item.slug}`),
      });
    }

    // 4. Direct vendor connections (Notion, Stripe, Sentry, Supabase, Trello, …)
    for (const entry of MCP_CATALOGUE) {
      if (entry.native) continue;
      const connectedServer = connectedVendorByEntry.get(entry.id);
      // On web, still show connected vendor servers (read-only), hide desktop-only unconnected ones.
      if (isWeb && !connectedServer) continue;
      const brand = mcpCatalogueBrand(entry);
      rows.push({
        key: `vendor:${entry.id}`,
        kind: "vendor",
        name: entry.name,
        description: isWeb && connectedServer ? "Managed on your computer" : entry.description,
        category: mapMcpCategory(entry.category),
        popular: POPULAR_VENDOR_IDS.has(entry.id),
        connected: Boolean(connectedServer),
        connectedLabel: connectedServer ? (isWeb ? "On computer" : "Connected") : undefined,
        accent: brand.accent,
        anchor: mcpCatalogueAnchor(entry.id),
        testId: `integrations-catalogue-${entry.id}`,
        icon: <IntegrationMark entry={entry} />,
        disabled: !connectedServer && !canAddVendor,
        onClick: () => {
          if (connectedServer) {
            if (!isWeb) onOpen("mcp", connectedServer.name);
          } else {
            setAdding(entry);
          }
        },
      });
    }

    // 5. Custom user-added servers not in the catalogue
    for (const server of servers) {
      if (matchMcpCatalogue(server)) continue;
      rows.push({
        key: `custom:${server.name}`,
        kind: "vendor",
        name: server.name,
        description: isWeb ? "Managed on your computer" : "Custom connector",
        category: "dev",
        popular: false,
        connected: true,
        connectedLabel: isWeb ? "On computer" : "Connected",
        accent: MCP_ACCENT,
        testId: `integrations-connected-mcp-${server.name}`,
        icon: <IntegrationMark server={server} />,
        onClick: () => { if (!isWeb) onOpen("mcp", server.name); },
      });
    }

    return rows;
  }, [
    integrations,
    summaries,
    machineOnline,
    showMacTab,
    macApps.statuses,
    composioBySlug,
    composio.remoteCatalog,
    needle,
    connectedVendorByEntry,
    isWeb,
    canAddVendor,
    servers,
    onOpen,
  ]);

  const connectedRows = useMemo(() => allRows.filter((row) => row.connected), [allRows]);

  const visibleRows = useMemo(() => {
    if (needle) {
      return allRows.filter((row) => matches(needle, row.name, row.description, row.key));
    }
    if (tab === "connected") return connectedRows;
    if (tab === "all") return allRows;
    if (tab === "popular") return allRows.filter((row) => row.popular);
    return allRows.filter((row) => row.category === tab);
  }, [allRows, connectedRows, needle, tab]);

  const tabs: Array<{ id: CategoryTabId; label: string }> = [
    { id: "popular", label: "Popular" },
    { id: "all", label: "All" },
    ...(showMacTab ? [{ id: "mac" as const, label: "This Mac" }] : []),
    { id: "google", label: "Google" },
    { id: "microsoft", label: "Microsoft" },
    { id: "communication", label: "Communication" },
    { id: "social", label: "Social" },
    { id: "productivity", label: "Productivity" },
    { id: "dev", label: "Developer tools" },
    { id: "data", label: "Data" },
    { id: "design", label: "Design & files" },
    { id: "crm", label: "CRM & marketing" },
    { id: "finance", label: "Finance" },
  ];

  // Connected header preview icons (up to 4 stacked mini icons, Grok Bot style).
  const connectedPreview = connectedRows.slice(0, 4);

  return (
    <div id="connect-apps" data-settings-anchor="connect-apps" className="ade-ig-home ade-ca-home">
      <MachineIntegrationWarning />

      {/* Top header: title on left, stacked icons + "N connected ›" pill on right */}
      <div className="ade-ca-header">
        <div className="ade-ca-header-text">
          <h3 className="ade-ca-title">Connect apps</h3>
          <p className="ade-ca-subtitle">
            Sign in once and use your apps across {BRAND.NAME} chats, bots, and devices.
          </p>
        </div>
        <button
          type="button"
          className="ade-ca-connected-pill"
          aria-pressed={tab === "connected"}
          data-testid="integrations-connected-pill"
          onClick={() => setTab((prev) => (prev === "connected" ? "popular" : "connected"))}
        >
          {connectedPreview.length > 0 ? (
            <span className="ade-ca-mini-stack" aria-hidden>
              {connectedPreview.map((item) => (
                <span key={item.key} className="ade-ca-mini-dot" style={{ background: item.accent }}>
                  {item.name.slice(0, 1).toUpperCase()}
                </span>
              ))}
            </span>
          ) : null}
          <span>{connectedRows.length} connected</span>
          <CaretRight size={12} weight="bold" />
        </button>
      </div>

      {/* Single full-width search bar */}
      <label className="ade-ca-search">
        <MagnifyingGlass size={15} />
        <input
          type="search"
          value={query}
          placeholder="Search across apps and connections…"
          aria-label="Search integrations"
          data-testid="integrations-search"
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>

      {/* Clean horizontal pill category tabs */}
      {!needle ? (
        <div className="ade-ca-tabs" role="tablist" aria-label="App categories">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className="ade-ca-tab"
              data-testid={`integrations-tab-${item.id}`}
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}

      {composio.phase === "error" && composio.error ? (
        <Banner
          layout="inline"
          model={{
            id: "composio-load-error",
            tone: "warning",
            title: composio.error,
            actions: [{ label: "Retry", variant: "secondary", onClick: () => void composio.reload(true) }],
          }}
        />
      ) : null}

      {/* Clean 2-column app grid (Grok Bot style) */}
      {tab === "mac" && !needle ? (
        <div className="ade-ca-section-label">This Mac</div>
      ) : tab === "connected" && !needle ? (
        <div className="ade-ca-section-label">Connected ({connectedRows.length})</div>
      ) : null}

      {visibleRows.length === 0 ? (
        <div className="ade-ca-empty">
          {tab === "connected"
            ? "No apps connected yet. Pick any app from Popular to connect in one click."
            : `No apps matching "${query.trim()}".`}
        </div>
      ) : (
        <div className="ade-ca-grid">
          {visibleRows.map((row) => (
            <div
              key={row.key}
              id={row.anchor}
              data-settings-anchor={row.anchor}
              className="ade-ca-card"
              data-connected={row.connected ? "true" : undefined}
              style={integrationThemeVars(row.accent)}
            >
              <button
                type="button"
                className="ade-ca-card-hit"
                data-testid={row.testId}
                disabled={row.disabled}
                onClick={row.onClick}
              >
                {row.icon}
                <span className="ade-ca-card-text">
                  <span className="ade-ca-card-name">{row.name}</span>
                  <span className="ade-ca-card-desc">{row.description}</span>
                </span>
                <span className="ade-ca-card-status" data-connected={row.connected ? "true" : undefined}>
                  {row.connected ? (
                    <>
                      <Check size={12} weight="bold" />
                      <span>{row.connectedLabel ?? "Connected"}</span>
                    </>
                  ) : (
                    <span>Connect</span>
                  )}
                </span>
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Subtle footer actions (no "MCP" jargon in main copy) */}
      {!isWeb ? (
        <div className="ade-ca-footer">
          {registry.found.length > 0 ? (
            <button
              type="button"
              className="ade-ca-footer-btn"
              data-testid="integrations-import"
              onClick={() => onOpen("mcp")}
            >
              <DownloadSimple size={14} weight="bold" />
              Import {registry.found.length} from your other tools
            </button>
          ) : null}
          <button
            type="button"
            className="ade-ca-footer-btn"
            disabled={!canAddVendor}
            data-testid="integrations-add-own"
            onClick={() => setAddingOwn(true)}
          >
            <Plus size={14} weight="bold" />
            Add a custom connector
          </button>
        </div>
      ) : null}

      {addingOwn ? (
        <McpServerDialog
          editing={null}
          existingNames={servers.map((server) => server.name)}
          heldSecretKeys={registry.check?.heldSecretKeys ?? null}
          onClose={() => setAddingOwn(false)}
          onSave={async (server, secrets) => {
            const error = await registry.saveServer(server, secrets, "create");
            if (error) return error;
            showToast({ tone: "success", title: `Added ${server.name}`, message: "New chats get it from now on." });
            setAddingOwn(false);
            return null;
          }}
        />
      ) : null}

      {adding ? (
        <McpCatalogueAddDialog
          entry={adding}
          registry={registry}
          onClose={() => setAdding(null)}
          onAdded={() => setAdding(null)}
        />
      ) : null}
    </div>
  );
}
