/**
 * Settings › Integrations: unified "Connect apps" home.
 *
 * Account-wide catalog with zero top-level machine switcher:
 * - Built-in dev integrations (GitHub, Linear, Jira)
 * - All 7 Mac native apps (shown whenever the account has >=1 Mac, naming which Mac(s))
 * - Composio one-click OAuth apps (~65 curated + live catalog search)
 * - Direct vendor connectors (Sentry, Supabase, Stripe, Notion, …) opening
 *   their own multi-account detail page (`VendorMcpAppPage`)
 * - Custom user-added connectors
 */

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  CaretDown,
  Check,
  DownloadSimple,
  MagnifyingGlass,
  Plugs,
  Plus,
} from "@phosphor-icons/react";
import type { OpenProjectBinding } from "../../../../shared/types";
import { captureError } from "../../../../shared/sentry/capture";
import {
  matchMcpCatalogue,
  mcpCatalogueEntry,
  type McpCatalogueEntry,
} from "../../../../shared/mcpCatalogue";
import type { ComposioConnectionRecord } from "../../../../shared/composioConnections";
import type { MacAppId } from "../../../../shared/types/macAppsIntegration";
import type { McpRegistryServer } from "../../../../shared/mcpRegistry";
import { mcpCatalogueIdFromAnchor } from "../settingsManifest";
import { decodeSettingsHash } from "../settingsHash";
import {
  INTEGRATION_IDS,
  integrationBrand,
  type IntegrationId,
} from "./integrationBrand";
import { SolidLogo } from "../providers/ProviderHero";
import type { McpRegistryApi } from "../mcp/useMcpRegistry";
import { mcpCatalogueBrand } from "../mcp/mcpCatalogueBrand";
import { McpServerDialog } from "../mcp/McpServerDialog";
import { showToast } from "../../app/toast/toastStore";
import { requirePin } from "../../../state/repositoryScope";
import { MachineIntegrationWarning } from "./MachineIntegrationWarning";
import { isWebClientMode } from "../../../lib/webClientMode";
import { Banner } from "../../ui/notice";
import { AnchoredMenu } from "../../ui/AnchoredMenu";
import { useAnchoredActionMenu } from "../../remoteTargets/MachineActionsMenu";
import { Z_LAYERS } from "../../ui/zLayers";
import { ComposioAppIcon, MacAppIcon } from "./appIcons";
import type { ComposioConnectionsState } from "./useComposioConnections";
import type { AllMacAppsState } from "./useAllMacApps";
import type { IntegrationScopesState } from "./useIntegrationScopes";
import {
  CATEGORY_LABELS,
  GROUP_ORDER,
  MORE_TABS,
  PRIMARY_TABS,
  buildUnifiedIntegrationRows,
  matchesIntegrationQuery,
  type CategoryTabId,
  type IntegrationSummary,
  type UnifiedRow,
  type UnifiedRowIcon,
} from "./integrationRows";
import "../providers/providerPage.css";
import "./integrationPage.css";
import "./connectApps.css";

/** A sub-page under Settings › Integrations. */
export type IntegrationsPageId =
  | IntegrationId
  | "mcp"
  | `mac-${MacAppId}`
  | `app-${string}`
  | `vendor-${string}`;

const CHECKING: IntegrationSummary = { tone: "checking", label: "Checking…" };
const UNKNOWN: IntegrationSummary = { tone: "neutral", label: "Couldn't check" };
const OFFLINE: IntegrationSummary = { tone: "neutral", label: "Offline" };
const TAB_GAP = 6;

async function readSummary(id: IntegrationId, pin: OpenProjectBinding | null): Promise<IntegrationSummary> {
  if (id === "github") {
    const status = await window.ade.github.getStatus(undefined, pin);
    if (status.authFailure || status.credentialStoreUnreadable) return { tone: "warn", label: "Needs attention" };
    if (status.connected) {
      return {
        tone: "ok",
        label: status.userLogin ? `Connected as ${status.userLogin}` : "Connected",
      };
    }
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
): Record<IntegrationId, IntegrationSummary> {
  const [summaries, setSummaries] = useState<Record<IntegrationId, IntegrationSummary>>({
    github: CHECKING,
    linear: CHECKING,
    jira: CHECKING,
  });
  const idsKey = ids.join(",");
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
  }, [pin?.key, online, idsKey]);
  return summaries;
}

function IntegrationMark({ server, entry, integration, size }: {
  server?: McpRegistryServer;
  entry?: McpCatalogueEntry | null;
  integration?: IntegrationId;
  size: number;
}) {
  const box = { width: size, height: size };
  const brand = integration ? integrationBrand(integration) : entry ? mcpCatalogueBrand(entry) : null;
  if (!brand) {
    return (
      <span className="ade-ca-mark" data-plain="true" style={box} title={server?.name} aria-hidden>
        <Plugs size={size * 0.48} weight="duotone" />
      </span>
    );
  }
  return (
    <span className="ade-ca-mark" style={{ ...brand.banner, ...box }} aria-hidden>
      <SolidLogo spec={{ ...brand.logo, size: Math.round(size * 0.58) }} straight />
    </span>
  );
}

function RowIcon({ icon, size }: { icon: UnifiedRowIcon; size: number }) {
  switch (icon.kind) {
    case "builtin":
      return <IntegrationMark integration={icon.id} size={size} />;
    case "mac":
      return <MacAppIcon id={icon.id} size={size} />;
    case "composio":
      return <ComposioAppIcon slug={icon.slug} name={icon.name} size={size} />;
    case "vendor":
      return <IntegrationMark entry={icon.entry} server={icon.server} size={size} />;
  }
}

/**
 * The categories on one row. The pills that do not fit move into More, so the
 * row never wraps. They keep their place in the layout, where they are measured.
 */
function CategoryTabs({ tab, primary, more, onPick }: {
  tab: CategoryTabId;
  primary: readonly CategoryTabId[];
  more: readonly CategoryTabId[];
  onPick: (tab: CategoryTabId) => void;
}) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const pillsRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const [fit, setFit] = useState<{ count: number; width: number } | null>(null);
  const pills = primary.join(",");

  useLayoutEffect(() => {
    const row = rowRef.current;
    const list = pillsRef.current;
    if (!row || !list) return undefined;
    const measure = () => {
      const moreButton = moreRef.current;
      if (!moreButton) return;
      const room = row.clientWidth - moreButton.offsetWidth - TAB_GAP;
      if (room <= 0) return;
      let next = { count: 0, width: 0 };
      let right = 0;
      for (const [index, pill] of Array.from(list.children).entries()) {
        right += (index > 0 ? TAB_GAP : 0) + (pill as HTMLElement).offsetWidth;
        if (right > room) break;
        next = { count: index + 1, width: right };
      }
      setFit((prev) => (prev?.count === next.count && prev.width === next.width ? prev : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    if (moreRef.current) observer.observe(moreRef.current);
    let cancelled = false;
    void document.fonts?.ready.then(() => {
      if (!cancelled) measure();
    });
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [pills, tab]);

  const count = fit?.count ?? primary.length;
  return (
    <div ref={rowRef} className="ade-ca-tabs">
      <div
        ref={pillsRef}
        className="ade-ca-tabs-main"
        role="tablist"
        aria-label="App categories"
        style={fit ? { width: fit.width } : undefined}
      >
        {primary.map((id, index) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className="ade-ca-tab"
            data-testid={index < count ? `integrations-tab-${id}` : undefined}
            style={index >= count ? { visibility: "hidden" } : undefined}
            onClick={() => onPick(id)}
          >
            {CATEGORY_LABELS[id]}
          </button>
        ))}
      </div>
      <MoreTabs buttonRef={moreRef} tab={tab} tabs={[...primary.slice(count), ...more]} onPick={onPick} />
    </div>
  );
}

/** The quiet "More" pill: it carries the picked category's name while one of its own is open. */
function MoreTabs({ tab, tabs, onPick, buttonRef }: {
  tab: CategoryTabId;
  tabs: readonly CategoryTabId[];
  onPick: (tab: CategoryTabId) => void;
  /** The row measures this button, so its width decides how many pills fit. */
  buttonRef?: React.MutableRefObject<HTMLButtonElement | null>;
}) {
  const menu = useAnchoredActionMenu();
  const picked = tabs.includes(tab);
  useEffect(() => {
    if (!menu.open) return;
    const items = menu.menuRef.current;
    items?.querySelector<HTMLButtonElement>('button[aria-checked="true"]')?.focus();
  }, [menu.open, menu.menuRef]);
  return (
    <>
      <button
        {...menu.triggerProps}
        ref={(node) => {
          menu.anchorRef.current = node;
          if (buttonRef) buttonRef.current = node;
        }}
        type="button"
        className="ade-ca-tab"
        data-picked={picked ? "true" : undefined}
        data-testid="integrations-tab-more"
      >
        {picked ? CATEGORY_LABELS[tab] : "More"}
        <CaretDown size={11} weight="bold" aria-hidden />
      </button>
      <AnchoredMenu
        open={menu.open}
        anchorRef={menu.anchorRef}
        onClose={menu.close}
        placement="bottom-end"
        offset={6}
        zIndex={Z_LAYERS.popover}
        role="menu"
        aria-label="More categories"
        className="ade-ca-menu"
        onKeyDown={menu.closeOnEscape}
      >
        <div ref={menu.menuRef} style={{ display: "contents" }}>
          {tabs.map((id) => (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={tab === id}
              className="ade-ca-menu-item"
              data-testid={`integrations-tab-${id}`}
              onClick={menu.run(() => onPick(id))}
            >
              <span>{CATEGORY_LABELS[id]}</span>
              {tab === id ? <Check size={12} weight="bold" aria-hidden /> : null}
            </button>
          ))}
        </div>
      </AnchoredMenu>
    </>
  );
}

export function IntegrationsHome({
  pin,
  machineOnline = true,
  integrations = INTEGRATION_IDS,
  composio,
  macApps,
  registry,
  scopes,
  onOpen,
}: {
  pin: OpenProjectBinding | null;
  machineOnline?: boolean;
  integrations?: readonly IntegrationId[];
  composio: ComposioConnectionsState;
  macApps: AllMacAppsState;
  registry: McpRegistryApi;
  scopes: IntegrationScopesState;
  onOpen: (page: IntegrationsPageId, server?: string) => void;
}) {
  const summaries = useIntegrationSummaries(pin, machineOnline, integrations);
  const isWeb = isWebClientMode();
  const showMacTab = macApps.hasAnyMac;

  const [tab, setTab] = useState<CategoryTabId>("popular");
  const [connectedFilter, setConnectedFilter] = useState<"all" | "here">("all");
  const [query, setQuery] = useState("");
  const [addingOwn, setAddingOwn] = useState(false);

  const needle = query.trim().toLowerCase();
  const servers = registry.servers;
  const canAddVendor = !isWeb && registry.phase === "ready";

  // Group all Composio accounts (active, initializing, expired, error) by toolkit slug.
  const composioBySlug = useMemo(() => {
    const map = new Map<string, ComposioConnectionRecord[]>();
    for (const conn of composio.connections) {
      if (conn.status === "revoked") continue;
      const list = map.get(conn.toolkitSlug) ?? [];
      list.push(conn);
      map.set(conn.toolkitSlug, list);
    }
    return map;
  }, [composio.connections]);

  // Group all vendor MCP accounts by catalogue entry id.
  const vendorServersByEntry = useMemo(() => {
    const map = new Map<string, McpRegistryServer[]>();
    for (const server of servers) {
      const entry = matchMcpCatalogue(server);
      const key = entry?.id ?? server.name;
      const list = map.get(key) ?? [];
      list.push(server);
      map.set(key, list);
    }
    return map;
  }, [servers]);

  // Preserve `#add-mcp-<id>` deeplinks from Settings search / chat cards by opening the vendor's app page.
  const location = useLocation();
  const navigate = useNavigate();
  const linkedEntry = mcpCatalogueEntry(mcpCatalogueIdFromAnchor(decodeSettingsHash(location.hash)));

  useEffect(() => {
    if (!linkedEntry || linkedEntry.native) return;
    const params = new URLSearchParams(location.search);
    params.set("integration", `vendor-${linkedEntry.id}`);
    params.delete("mcpServer");
    navigate({ pathname: location.pathname, search: `?${params.toString()}`, hash: "" }, { replace: true });
  }, [linkedEntry, location.pathname, location.search, navigate]);

  const allRows = useMemo<UnifiedRow[]>(() => buildUnifiedIntegrationRows({
    integrations,
    summaries,
    showMacTab,
    macApps,
    composioBySlug,
    remoteCatalog: composio.remoteCatalog,
    needle,
    vendorServersByEntry,
    isWeb,
    servers,
    registry,
    scopes,
  }), [
    integrations,
    summaries,
    showMacTab,
    macApps,
    composioBySlug,
    composio.remoteCatalog,
    needle,
    vendorServersByEntry,
    isWeb,
    servers,
    registry,
    scopes,
  ]);

  const connectedRows = useMemo(
    () => allRows.filter((row) => row.statusKind !== "idle" && row.statusKind !== "unavailable"),
    [allRows],
  );
  const showHereFilter = Boolean(scopes.thisMachineKey) && (scopes.machines.length > 2 || connectedRows.length >= 6);
  const visibleConnectedRows = useMemo(
    () => (connectedFilter === "here" && showHereFilter ? connectedRows.filter((row) => row.activeHere) : connectedRows),
    [connectedFilter, connectedRows, showHereFilter],
  );

  const { primaryTabs, moreTabs } = useMemo(() => {
    const stocked = new Set(allRows.map((row) => row.category));
    return {
      primaryTabs: PRIMARY_TABS.filter((id) => id === "popular" || id === "all" || stocked.has(id)),
      moreTabs: MORE_TABS.filter((id) => stocked.has(id)),
    };
  }, [allRows]);

  // A category can stop existing (the local Mac apps go away with the machine).
  // Then the page falls back to Popular instead of showing nothing.
  const activeTab: CategoryTabId =
    tab === "connected" || primaryTabs.includes(tab) || moreTabs.includes(tab) ? tab : "popular";

  const groups = useMemo<Array<{ label: string | null; rows: UnifiedRow[] }>>(() => {
    if (needle) {
      return [{ label: null, rows: allRows.filter((row) => matchesIntegrationQuery(needle, row.name, row.description, row.key)) }];
    }
    if (activeTab === "all") {
      return GROUP_ORDER.map((id) => ({ label: CATEGORY_LABELS[id], rows: allRows.filter((row) => row.category === id) }));
    }
    if (activeTab === "popular") return [{ label: null, rows: allRows.filter((row) => row.popular) }];
    if (activeTab === "connected") return [{ label: null, rows: visibleConnectedRows }];
    return [{ label: CATEGORY_LABELS[activeTab], rows: allRows.filter((row) => row.category === activeTab) }];
  }, [allRows, visibleConnectedRows, needle, activeTab]);
  const shownGroups = groups.filter((group) => group.rows.length > 0);

  const connectedPreview = useMemo(() => {
    const perKind = new Map<UnifiedRow["kind"], number>();
    const preview: UnifiedRow[] = [];
    for (const row of connectedRows) {
      const seen = perKind.get(row.kind) ?? 0;
      if (seen >= 2) continue;
      perKind.set(row.kind, seen + 1);
      preview.push(row);
      if (preview.length === 5) break;
    }
    return preview;
  }, [connectedRows]);

  return (
    <div id="connect-apps" data-settings-anchor="connect-apps" className="ade-ig-home ade-ca-home">
      <MachineIntegrationWarning />

      <div className="ade-ca-header">
        <h3 className="ade-ca-title">Connect apps</h3>
        <button
          type="button"
          className="ade-ca-connected"
          aria-pressed={activeTab === "connected"}
          data-testid="integrations-connected-pill"
          onClick={() => {
            setQuery("");
            setTab((prev) => (prev === "connected" ? "popular" : "connected"));
          }}
        >
          {connectedPreview.length > 0 ? (
            <span className="ade-ca-stack" aria-hidden>
              {connectedPreview.map((item) => <span key={item.key}><RowIcon icon={item.icon} size={24} /></span>)}
            </span>
          ) : null}
          <span>{connectedRows.length} connected</span>
        </button>
      </div>

      <label className="ade-ca-search">
        <MagnifyingGlass size={15} aria-hidden />
        <input
          type="search"
          value={query}
          placeholder="Search apps"
          aria-label="Search apps"
          data-testid="integrations-search"
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>

      {!needle ? <CategoryTabs tab={activeTab} primary={primaryTabs} more={moreTabs} onPick={setTab} /> : null}

      {!needle && activeTab === "connected" && showHereFilter ? (
        <div className="ade-ca-connected-bar">
          <span className="ade-ca-group-label">Connected</span>
          <div className="kit-seg" data-case="sentence" role="group" aria-label="Filter connected apps">
            <button
              type="button"
              aria-pressed={connectedFilter === "all"}
              onClick={() => setConnectedFilter("all")}
            >
              All
            </button>
            <button
              type="button"
              aria-pressed={connectedFilter === "here"}
              title={scopes.currentProject ? `This computer, in ${scopes.currentProject.name}` : "This computer"}
              onClick={() => setConnectedFilter("here")}
            >
              {scopes.currentProject ? `Here (${scopes.currentProject.name})` : "Here"}
            </button>
          </div>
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

      {shownGroups.length === 0 ? (
        <div className="ade-ca-empty">
          {needle
            ? `No apps match "${query.trim()}".`
            : activeTab === "connected" && connectedFilter === "here"
              ? "No connected apps are active on this computer and project."
              : activeTab === "connected"
                ? "No apps connected yet. Pick one from Popular to connect it."
                : "No apps here yet."}
        </div>
      ) : (
        shownGroups.map((group) => (
          <section key={group.label ?? "apps"} className="ade-ca-group">
            {group.label ? <h4 className="ade-ca-group-label">{group.label}</h4> : null}
            <div className="ade-ca-grid">
              {group.rows.map((row) => (
                <button
                  key={row.key}
                  id={row.anchor}
                  data-settings-anchor={row.anchor}
                  type="button"
                  className="ade-ca-row"
                  data-testid={row.testId}
                  disabled={row.disabled}
                  onClick={() => { if (row.target) onOpen(row.target.page, row.target.server); }}
                >
                  <RowIcon icon={row.icon} size={40} />
                  <span className="ade-ca-row-text">
                    <span className="ade-ca-row-name">{row.name}</span>
                    <span className="ade-ca-row-desc">{row.description}</span>
                  </span>
                  {row.statusKind === "connected" ? (
                    <span className="ade-ca-row-on">
                      <Check size={13} weight="bold" aria-hidden />
                      <span>{row.statusLabel ?? "Connected"}</span>
                    </span>
                  ) : row.statusKind === "attention" ? (
                    <span className="ade-ca-row-warn">
                      <i className="ade-ig-dot" data-tone="warn" aria-hidden />
                      <span>{row.statusLabel ?? "Needs attention"}</span>
                    </span>
                  ) : row.statusKind === "waiting" || row.statusKind === "unavailable" ? (
                    <span className="ade-ca-row-waiting">
                      {row.statusKind === "waiting" ? <i className="ade-ig-dot" data-tone="checking" aria-hidden /> : null}
                      <span>{row.statusLabel ?? "Waiting…"}</span>
                    </span>
                  ) : (
                    <span className="ade-ca-row-connect">Connect</span>
                  )}
                </button>
              ))}
            </div>
          </section>
        ))
      )}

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
    </div>
  );
}
