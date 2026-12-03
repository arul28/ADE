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
  MCP_CATALOGUE,
  matchMcpCatalogue,
  mcpCatalogueEntry,
  type McpCatalogueEntry,
} from "../../../../shared/mcpCatalogue";
import {
  COMPOSIO_CURATED_APPS,
  type ComposioConnectionRecord,
  type ComposioCuratedCategory,
} from "../../../../shared/composioConnections";
import {
  DEFAULT_PROJECTS_SCOPE,
  DEFAULT_WHERE_SCOPE,
  formatProjectsLabel,
  formatWhereLabel,
  isScopeRestricted,
  normalizeProjectsScope,
  normalizeWhereScope,
  projectsAllowsProject,
  whereAllowsMachine,
} from "../../../../shared/whereScope";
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
import { missingMcpSecrets, type McpRegistryApi } from "../mcp/useMcpRegistry";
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

type Summary = {
  tone: IntegrationTone;
  label: string;
};

const CHECKING: Summary = { tone: "checking", label: "Checking…" };
const UNKNOWN: Summary = { tone: "neutral", label: "Couldn't check" };
const OFFLINE: Summary = { tone: "neutral", label: "Offline" };

const DESCRIPTIONS: Record<IntegrationId, string> = {
  github: "PRs, reviews, checks, and repository issues.",
  linear: "Issues, projects, and lane links.",
  jira: "Jira Cloud issues tied to your projects.",
};

async function readSummary(id: IntegrationId, pin: OpenProjectBinding | null): Promise<Summary> {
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
  mac: "Mac apps",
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

const PRIMARY_TABS: readonly CategoryTabId[] = ["popular", "all", "mac", "communication", "productivity", "dev"];
const MORE_TABS: readonly CategoryTabId[] = ["google", "microsoft", "social", "design", "data", "crm", "finance"];
const TAB_GAP = 6;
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

function MoreTabs({ tab, tabs, onPick, buttonRef }: {
  tab: CategoryTabId;
  tabs: readonly CategoryTabId[];
  onPick: (tab: CategoryTabId) => void;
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

type RowStatusKind = "connected" | "attention" | "waiting" | "unavailable" | "idle";

type UnifiedRow = {
  key: string;
  kind: "builtin" | "mac" | "composio" | "vendor";
  name: string;
  description: string;
  category: CategoryTabId;
  popular: boolean;
  statusKind: RowStatusKind;
  statusLabel?: string;
  /** True when this connection is active on this computer + currently open project (for the Connected "Here" filter). */
  activeHere: boolean;
  anchor?: string;
  testId?: string;
  icon: (size: number) => React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
};

/** Summarize the narrowest non-default scope of one or more accounts for a quiet 2nd line on a row. */
function summarizeAccountsSubtitle(
  items: ReadonlyArray<{ label: string; where: typeof DEFAULT_WHERE_SCOPE; projects: typeof DEFAULT_PROJECTS_SCOPE }>,
  scopes: IntegrationScopesState,
): string | null {
  if (items.length === 0) return null;
  if (items.length > 1) {
    const names = items.map((i) => i.label.trim()).filter(Boolean);
    if (names.length > 0) return [...new Set(names)].slice(0, 3).join(" · ");
    return `${items.length} accounts`;
  }
  const only = items[0]!;
  if (!isScopeRestricted(only.where, only.projects)) return null;
  const parts: string[] = [];
  if (only.projects.mode !== "all" || only.projects.personalChats === false) {
    parts.push(formatProjectsLabel(only.projects, scopes.projects));
  }
  if (only.where.mode !== "everywhere" && (only.where.mode === "only" || only.where.machines.length > 0)) {
    parts.push(formatWhereLabel(only.where, scopes.machines));
  }
  return parts.join(" · ") || null;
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

  // Preserve `#add-mcp-<id>` deeplinks from Settings search / chat cards by opening the vendor's app page!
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

  const isHereActive = (where: typeof DEFAULT_WHERE_SCOPE, projects: typeof DEFAULT_PROJECTS_SCOPE): boolean => {
    const machineOk = whereAllowsMachine(where, scopes.thisMachineKey, false, scopes.thisComputerKeptSeparate);
    if (!machineOk) return false;
    if (scopes.currentProjectKeys.length > 0) {
      return projectsAllowsProject(projects, scopes.currentProjectKeys, false);
    }
    return true;
  };

  // Build the unified list of all connectable apps across all 4 sources.
  const allRows = useMemo<UnifiedRow[]>(() => {
    const rows: UnifiedRow[] = [];

    // 1. Built into DAEX (GitHub, Linear, Jira)
    for (const id of integrations) {
      const summary = summaries[id];
      const statusKind: RowStatusKind = summary.tone === "warn"
        ? "attention"
        : summary.tone === "ok"
          ? "connected"
          : "idle";
      const subtitle = statusKind === "connected"
        && id !== "github"
        && scopes.currentProject
        && !summary.label.toLowerCase().includes(scopes.currentProject.name.toLowerCase())
        ? `${summary.label} · ${scopes.currentProject.name}`
        : statusKind === "connected" && summary.label !== "Connected"
          ? summary.label
          : DESCRIPTIONS[id];
      rows.push({
        key: `builtin:${id}`,
        kind: "builtin",
        name: integrationBrand(id).label,
        description: subtitle,
        category: id === "github" ? "dev" : "productivity",
        popular: id === "github" || id === "linear",
        statusKind,
        statusLabel: statusKind === "attention" ? "Needs attention" : statusKind === "connected" ? "Connected" : undefined,
        activeHere: statusKind === "connected" || statusKind === "attention",
        anchor: settingsEntryById(`integrations.${id}`)?.anchor,
        testId: `integration-tile-${id}`,
        icon: (size) => <IntegrationMark integration={id} size={size} />,
        onClick: () => onOpen(id),
      });
    }

    // 2. All 7 Mac native apps (shown whenever the account has >=1 Mac, on any OS!)
    if (showMacTab) {
      const hostCount = macApps.hosts.length;
      const singleHost = hostCount === 1 ? macApps.hosts[0]! : null;
      const anyReadyHost = macApps.hosts.some((h) => h.phase === "ready");
      const anyUpdateHost = macApps.hosts.some((h) => h.phase === "needs_update");
      const allOffline = macApps.hosts.length > 0 && macApps.hosts.every((h) => h.phase === "offline");
      const allUnsupported = macApps.hosts.length > 0 && macApps.hosts.every((h) => h.phase === "unsupported");

      for (const id of MAC_APP_IDS) {
        const meta = MAC_APPS_META[id];
        const connectedHosts = macApps.hosts.filter((h) => h.statuses.find((s) => s.id === id)?.connected);
        const attentionHosts = connectedHosts.filter((h) => {
          const st = h.statuses.find((s) => s.id === id);
          return st?.access === "needs_full_disk_access" || st?.access === "no_database";
        });
        const statusKind: RowStatusKind = attentionHosts.length > 0
          ? "attention"
          : connectedHosts.length > 0
            ? "connected"
            : !anyReadyHost && (anyUpdateHost || allOffline || allUnsupported)
              ? "unavailable"
              : "idle";

        let description = meta.description;
        if (attentionHosts.length > 0) {
          description = `Needs attention on ${attentionHosts[0]!.name}`;
        } else if (connectedHosts.length === 1) {
          const h = connectedHosts[0]!;
          description = h.isThisMachine ? "On This Mac" : `On ${h.name}`;
        } else if (connectedHosts.length > 1) {
          description = `On ${connectedHosts.length} Macs (${connectedHosts.map((h) => h.name).slice(0, 2).join(", ")})`;
        } else if (!anyReadyHost && anyUpdateHost && singleHost) {
          description = `${singleHost.name} needs an update`;
        } else if (!anyReadyHost && allOffline && singleHost) {
          description = `${singleHost.name} is offline`;
        } else if (singleHost && !singleHost.isThisMachine) {
          description = `Set up on ${singleHost.name}`;
        } else if (hostCount > 1) {
          description = `Set up on ${hostCount} Macs`;
        }

        const statusLabel = attentionHosts.length > 0
          ? "Needs attention"
          : connectedHosts.length > 1
            ? `${connectedHosts.length} Macs`
            : connectedHosts.length === 1
              ? (connectedHosts[0]!.isThisMachine ? "On This Mac" : `On ${connectedHosts[0]!.name}`)
              : !anyReadyHost && anyUpdateHost
                ? "Update needed"
                : !anyReadyHost && allOffline
                  ? "Offline"
                  : !anyReadyHost && allUnsupported
                    ? "On your Mac"
                    : undefined;

        rows.push({
          key: `mac:${id}`,
          kind: "mac",
          name: meta.name,
          description,
          category: "mac",
          popular: id === "messages" || id === "contacts",
          statusKind,
          statusLabel,
          activeHere: connectedHosts.some((h) => h.isThisMachine),
          testId: `integration-mac-${id}`,
          icon: (size) => <MacAppIcon id={id} size={size} />,
          onClick: () => onOpen(`mac-${id}`),
        });
      }
    }

    // Helper for Composio rows (curated + remote catalog)
    const buildComposioRow = (slug: string, name: string, defaultDesc: string, category: CategoryTabId, popular: boolean): UnifiedRow => {
      const list = composioBySlug.get(slug) ?? [];
      const active = list.filter((c) => c.status === "active");
      const problem = list.filter((c) => c.status === "expired" || c.status === "error");
      const waiting = list.filter((c) => c.status === "initializing");

      const statusKind: RowStatusKind = problem.length > 0
        ? "attention"
        : active.length > 0
          ? "connected"
          : waiting.length > 0
            ? "waiting"
            : "idle";

      const statusLabel = statusKind === "attention"
        ? "Needs attention"
        : statusKind === "waiting"
          ? "Waiting…"
          : active.length > 1
            ? `${active.length} accounts`
            : active.length === 1
              ? "Connected"
              : undefined;

      const scopeSubtitle = active.length > 0
        ? summarizeAccountsSubtitle(
            active.map((c) => ({
              label: c.label || c.accountHint || "",
              where: normalizeWhereScope(c.where),
              projects: normalizeProjectsScope(c.projects),
            })),
            scopes,
          )
        : null;

      const activeHere = active.some((c) =>
        isHereActive(normalizeWhereScope(c.where), normalizeProjectsScope(c.projects)),
      );

      return {
        key: `composio:${slug}`,
        kind: "composio",
        name,
        description: scopeSubtitle ?? defaultDesc,
        category,
        popular,
        statusKind,
        statusLabel,
        activeHere,
        testId: `integrations-app-${slug}`,
        icon: (size) => <ComposioAppIcon slug={slug} name={name} size={size} />,
        onClick: () => onOpen(`app-${slug}`),
      };
    };

    // 3. Curated ~65 plug-and-play Composio OAuth apps
    const curatedSlugs = new Set<string>();
    for (const app of COMPOSIO_CURATED_APPS) {
      curatedSlugs.add(app.slug);
      rows.push(buildComposioRow(app.slug, app.name, app.description, app.category as ComposioCuratedCategory, Boolean(app.popular)));
    }

    // 3b. Extra Composio apps from live catalog (shown on search or if connected)
    for (const item of composio.remoteCatalog) {
      if (curatedSlugs.has(item.slug)) continue;
      const list = composioBySlug.get(item.slug) ?? [];
      if (!needle && list.length === 0) continue;
      rows.push(buildComposioRow(item.slug, item.name, item.description || `Connect your ${item.name} account.`, "productivity", false));
    }

    // 4. Direct vendor connections (Sentry, Supabase, Stripe, Notion, Trello, …)
    for (const entry of MCP_CATALOGUE) {
      if (entry.native) continue;
      const list = vendorServersByEntry.get(entry.id) ?? [];
      if (isWeb && list.length === 0) continue;

      const enabledList = list.filter((s) => s.enabled);
      const hasProblem = enabledList.some((server) => {
        const signIn = registry.check?.signIns.get(server.name);
        const heldKeys = registry.check?.heldSecretKeys;
        const missing = heldKeys ? missingMcpSecrets(server, heldKeys) : [];
        return signIn?.state === "expired" || signIn?.state === "needed" || missing.length > 0;
      });
      const statusKind: RowStatusKind = hasProblem
        ? "attention"
        : enabledList.length > 0
          ? "connected"
          : "idle";

      const scopeSubtitle = enabledList.length > 0
        ? summarizeAccountsSubtitle(
            enabledList.map((s) => ({
              label: s.label || (s.name === entry.id ? "" : s.name),
              where: normalizeWhereScope(s.where ?? DEFAULT_WHERE_SCOPE),
              projects: normalizeProjectsScope(s.projects ?? DEFAULT_PROJECTS_SCOPE),
            })),
            scopes,
          )
        : null;

      const statusLabel = statusKind === "attention"
        ? "Needs attention"
        : enabledList.length > 1
          ? `${enabledList.length} accounts`
          : enabledList.length === 1
            ? (isWeb ? "On your computers" : "Connected")
            : undefined;

      const activeHere = enabledList.some((s) =>
        !registry.off.machine.includes(s.name)
        && !registry.off.project.includes(s.name)
        && isHereActive(
          normalizeWhereScope(s.where ?? DEFAULT_WHERE_SCOPE),
          normalizeProjectsScope(s.projects ?? DEFAULT_PROJECTS_SCOPE),
        ),
      );

      rows.push({
        key: `vendor:${entry.id}`,
        kind: "vendor",
        name: entry.name,
        description: scopeSubtitle ?? (isWeb && enabledList.length > 0 ? "Managed on your computers" : entry.description),
        category: mapMcpCategory(entry.category),
        popular: POPULAR_VENDOR_IDS.has(entry.id),
        statusKind,
        statusLabel,
        activeHere,
        anchor: mcpCatalogueAnchor(entry.id),
        testId: `integrations-catalogue-${entry.id}`,
        icon: (size) => <IntegrationMark entry={entry} size={size} />,
        onClick: () => onOpen(`vendor-${entry.id}`),
      });
    }

    // 5. Custom user-added servers not in the catalogue
    for (const server of servers) {
      if (matchMcpCatalogue(server)) continue;
      const where = normalizeWhereScope(server.where ?? DEFAULT_WHERE_SCOPE);
      const projects = normalizeProjectsScope(server.projects ?? DEFAULT_PROJECTS_SCOPE);
      rows.push({
        key: `custom:${server.name}`,
        kind: "vendor",
        name: server.label || server.name,
        description: isWeb ? "Managed on your computers" : "Custom connector",
        category: "dev",
        popular: false,
        statusKind: server.enabled ? "connected" : "idle",
        statusLabel: server.enabled ? (isWeb ? "On your computers" : "Connected") : undefined,
        activeHere: server.enabled
          && !registry.off.machine.includes(server.name)
          && !registry.off.project.includes(server.name)
          && isHereActive(where, projects),
        testId: `integrations-connected-mcp-${server.name}`,
        icon: (size) => <IntegrationMark server={server} size={size} />,
        onClick: () => { if (!isWeb) onOpen("mcp", server.name); },
      });
    }

    return rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    integrations,
    summaries,
    showMacTab,
    macApps.hosts,
    composioBySlug,
    composio.remoteCatalog,
    needle,
    vendorServersByEntry,
    isWeb,
    servers,
    registry.check,
    registry.off.machine,
    registry.off.project,
    scopes,
    onOpen,
  ]);

  const connectedRows = useMemo(
    () => allRows.filter((row) => row.statusKind !== "idle" && row.statusKind !== "unavailable"),
    [allRows],
  );
  const showHereFilter = scopes.machines.length > 2 || connectedRows.length >= 6;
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
              {connectedPreview.map((item) => <span key={item.key}>{item.icon(24)}</span>)}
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
                  onClick={row.onClick}
                >
                  {row.icon(40)}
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
