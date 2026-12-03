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

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  CaretDown,
  CaretRight,
  Check,
  DownloadSimple,
  MagnifyingGlass,
  Plugs,
  Plus,
} from "@phosphor-icons/react";
import type { OpenProjectBinding } from "../../../../shared/types";
import { captureError } from "../../../../shared/sentry/capture";
import {
  MCP_CATALOGUE,
  matchMcpCatalogue,
  mcpCatalogueEntry,
  type McpCatalogueEntry,
} from "../../../../shared/mcpCatalogue";
import {
  COMPOSIO_CURATED_APPS,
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
  type IntegrationId,
} from "./integrationBrand";
import type { IntegrationTone } from "./IntegrationChrome";
import { SolidLogo } from "../providers/ProviderHero";
import { useMcpRegistry } from "../mcp/useMcpRegistry";
import { mcpCatalogueBrand } from "../mcp/mcpCatalogueBrand";
import { McpCatalogueAddDialog } from "../mcp/McpCatalogueAddDialog";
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
import type { MacAppsState } from "./useMacApps";
import "../providers/providerPage.css";
import "./integrationPage.css";
import "./connectApps.css";

/** A sub-page under Settings › Integrations. */
export type IntegrationsPageId =
  | IntegrationId
  | "mcp"
  | `mac-${MacAppId}`
  | `app-${string}`;

type Summary = {
  tone: IntegrationTone;
  label: string;
};

const CHECKING: Summary = { tone: "checking", label: "Checking…" };
const UNKNOWN: Summary = { tone: "neutral", label: "Couldn't check" };
const OFFLINE: Summary = { tone: "neutral", label: "Machine offline" };

const DESCRIPTIONS: Record<IntegrationId, string> = {
  github: "PRs, reviews, checks, and repository issues.",
  linear: "Issues, projects, and lane links.",
  jira: "Jira Cloud issues tied to your projects.",
};

async function readSummary(id: IntegrationId, pin: OpenProjectBinding | null): Promise<Summary> {
  if (id === "github") {
    const status = await window.ade.github.getStatus(undefined, pin);
    if (status.connected) {
      return {
        tone: "ok",
        label: status.userLogin ? `Connected as ${status.userLogin}` : "Connected",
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

const CATEGORY_LABELS: Record<CategoryTabId, string> = {
  popular: "Popular",
  all: "All",
  connected: "Connected",
  mac: "This Mac",
  communication: "Communication",
  productivity: "Productivity",
  dev: "Developer tools",
  google: "Google",
  microsoft: "Microsoft",
  social: "Social",
  design: "Design & files",
  data: "Data",
  crm: "CRM & marketing",
  finance: "Finance",
};

/** The pills on the one tab row; the rest are in its More menu. */
const PRIMARY_TABS: readonly CategoryTabId[] = ["popular", "all", "mac", "communication", "productivity", "dev"];
const MORE_TABS: readonly CategoryTabId[] = ["google", "microsoft", "social", "design", "data", "crm", "finance"];
/** The space between two pills, in px (`.ade-ca-tabs`). */
const TAB_GAP = 6;
/** The order the All tab groups apps in. */
const GROUP_ORDER: readonly CategoryTabId[] = ["mac", "communication", "productivity", "dev", ...MORE_TABS];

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
      const more = moreRef.current;
      if (!more) return;
      const room = row.clientWidth - more.offsetWidth - TAB_GAP;
      // Not laid out (a hidden page): keep every pill.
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
    // The row and the More button only. The pill list's own width is what
    // `measure` sets, so watching it would make a ResizeObserver loop.
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    if (moreRef.current) observer.observe(moreRef.current);
    // A font that arrives late changes every pill's width.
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
            // A pill that moved into More keeps its place but no test id: the
            // menu item carries it, so the id stays unique.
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
  // The repo's shared keyboard rules: the first item takes focus on open,
  // Escape closes and hands focus back, and a choice returns focus too.
  const menu = useAnchoredActionMenu();
  const picked = tabs.includes(tab);
  // The picked category takes focus instead of the first item, when it is here.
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

type UnifiedRow = {
  key: string;
  kind: "builtin" | "mac" | "composio" | "vendor";
  name: string;
  description: string;
  category: CategoryTabId;
  popular: boolean;
  connected: boolean;
  connectedLabel?: string;
  anchor?: string;
  testId?: string;
  icon: (size: number) => React.ReactNode;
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
      const summary = summaries[id];
      rows.push({
        key: `builtin:${id}`,
        kind: "builtin",
        name: integrationBrand(id).label,
        description: DESCRIPTIONS[id],
        category: id === "github" ? "dev" : "productivity",
        popular: id === "github" || id === "linear",
        connected: summary.tone === "ok",
        connectedLabel: summary.tone === "ok" ? "Connected" : undefined,
        anchor: settingsEntryById(`integrations.${id}`)?.anchor,
        testId: `integration-tile-${id}`,
        icon: (size) => <IntegrationMark integration={id} size={size} />,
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
          testId: `integration-mac-${id}`,
          icon: (size) => <MacAppIcon id={id} size={size} />,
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
        testId: `integrations-app-${app.slug}`,
        icon: (size) => <ComposioAppIcon slug={app.slug} name={app.name} size={size} />,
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
        testId: `integrations-app-${item.slug}`,
        icon: (size) => <ComposioAppIcon slug={item.slug} name={item.name} size={size} />,
        onClick: () => onOpen(`app-${item.slug}`),
      });
    }

    // 4. Direct vendor connections (Notion, Stripe, Sentry, Supabase, Trello, …)
    for (const entry of MCP_CATALOGUE) {
      if (entry.native) continue;
      const connectedServer = connectedVendorByEntry.get(entry.id);
      // On web, still show connected vendor servers (read-only), hide desktop-only unconnected ones.
      if (isWeb && !connectedServer) continue;
      rows.push({
        key: `vendor:${entry.id}`,
        kind: "vendor",
        name: entry.name,
        description: isWeb && connectedServer ? "Managed on your computer" : entry.description,
        category: mapMcpCategory(entry.category),
        popular: POPULAR_VENDOR_IDS.has(entry.id),
        connected: Boolean(connectedServer),
        connectedLabel: connectedServer ? (isWeb ? "On computer" : "Connected") : undefined,
        anchor: mcpCatalogueAnchor(entry.id),
        testId: `integrations-catalogue-${entry.id}`,
        icon: (size) => <IntegrationMark entry={entry} size={size} />,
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
        testId: `integrations-connected-mcp-${server.name}`,
        icon: (size) => <IntegrationMark server={server} size={size} />,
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
      return [{ label: null, rows: allRows.filter((row) => matches(needle, row.name, row.description, row.key)) }];
    }
    if (activeTab === "all") {
      return GROUP_ORDER.map((id) => ({ label: CATEGORY_LABELS[id], rows: allRows.filter((row) => row.category === id) }));
    }
    if (activeTab === "popular") return [{ label: null, rows: allRows.filter((row) => row.popular) }];
    if (activeTab === "connected") return [{ label: CATEGORY_LABELS.connected, rows: connectedRows }];
    return [{ label: CATEGORY_LABELS[activeTab], rows: allRows.filter((row) => row.category === activeTab) }];
  }, [allRows, connectedRows, needle, activeTab]);
  const shownGroups = groups.filter((group) => group.rows.length > 0);

  // The overlapping icons beside "N connected".
  // At most two of a kind, so they show the spread of what is connected.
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
              {connectedPreview.map((item) => <span key={item.key}>{item.icon(24)}</span>)}
            </span>
          ) : null}
          <span>{connectedRows.length} connected</span>
          <CaretRight size={12} weight="bold" aria-hidden />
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

      {!isWeb && macApps.phase === "error" && macApps.error ? (
        <Banner
          layout="inline"
          model={{
            id: "mac-apps-load-error",
            tone: "warning",
            title: macApps.error,
            actions: [{ label: "Retry", variant: "secondary", onClick: () => void macApps.reload() }],
          }}
        />
      ) : null}

      {shownGroups.length === 0 ? (
        <div className="ade-ca-empty">
          {needle
            ? `No apps match "${query.trim()}".`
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
                  onClick={row.onClick}
                >
                  {row.icon(40)}
                  <span className="ade-ca-row-text">
                    <span className="ade-ca-row-name">{row.name}</span>
                    <span className="ade-ca-row-desc">{row.description}</span>
                  </span>
                  {row.connected ? (
                    <span className="ade-ca-row-on">
                      <Check size={13} weight="bold" aria-hidden />
                      <span>{row.connectedLabel ?? "Connected"}</span>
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
