import React, { useCallback, useMemo } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  CaretLeft,
  Database,
  Gauge,
  GithubLogo,
  Plugs,
  ShieldCheck,
  Terminal,
  UsersThree,
  Warning,
} from "@phosphor-icons/react";
import { ModernPage, SettingsColumn, SettingsSectionRail, type SettingsTone } from "./primitives";
import { GITHUB_BRAND } from "../lanes/githubBrand";
import { LinearMark, LINEAR_BRAND } from "../lanes/linearBrand";
import { JiraMark } from "../lanes/jiraBrand";
import { useMcpRegistry } from "./mcp/useMcpRegistry";
import { MCP_CATALOGUE_SETTINGS_INDEX } from "../../../shared/mcpCatalogueIndex";
import { accountCloudLaunchesAvailable } from "../../state/accountCloudLaunches";
import { useOwnWebComputers } from "../../state/ownComputers";
import { SettingsManagerPage } from "./primitives/SettingsManagerPage";
import { SettingsSection } from "./primitives/SettingsRows";
import { isSettingsProviderId } from "./providers/providerLabels";
import { GeneralPage } from "./general/GeneralPage";
import {
  MachineUnavailableNotice,
  routedPageFor,
  machineRouteNeedsUpdate,
  machineSectionAvailable,
  type MachineSectionKind,
  type PickableSectionKind,
  type SettingsMachinePage,
} from "./SettingsMachinesNav";
import type { MachineScopeLaterDomain } from "../../../shared/machineScope";
import { WebSettingsSection } from "./WebScopePill";
import type { IntegrationsPageId } from "./integrations/IntegrationsHome";
import { useComposioConnections } from "./integrations/useComposioConnections";
import { useAllMacApps } from "./integrations/useAllMacApps";
import { useIntegrationScopes } from "./integrations/useIntegrationScopes";
import { MAC_APP_IDS, type MacAppId } from "../../../shared/types/macAppsIntegration";
import { isIntegrationId } from "./integrations/integrationBrand";

// Each non-default Settings tab loads on demand (wrapped in `startTransition`
// on tab switches so the previous tab stays painted with no blank flash).
// Keeping `ChatSection` (ChatAppearancePreview -> ChatMarkdown), `ProvidersSection`,
// `IntegrationsHome` (132 KB MCP catalogue), `LanesSettingsPage`, etc. lazy
// drops Settings -> General from ~2.5 MB+ of JS down to a fraction of that.
const AccountPage = React.lazy(() => import("../account/AccountPage").then((m) => ({ default: m.AccountPage })));
const AppearanceSection = React.lazy(() => import("./AppearanceSection").then((m) => ({ default: m.AppearanceSection })));
const AppleDevicesSection = React.lazy(() => import("./AppleDevicesSection").then((m) => ({ default: m.AppleDevicesSection })));
const AndroidDevicesSection = React.lazy(() => import("./AndroidDevicesSection").then((m) => ({ default: m.AndroidDevicesSection })));
const ChatSection = React.lazy(() => import("./ChatSection").then((m) => ({ default: m.ChatSection })));
const KeyboardPage = React.lazy(() => import("./keyboard/KeyboardPage").then((m) => ({ default: m.KeyboardPage })));
const BudgetCapSettings = React.lazy(() => import("./BudgetCapEditor").then((m) => ({ default: m.BudgetCapSettings })));
const AdeCliSection = React.lazy(() => import("./AdeCliSection").then((m) => ({ default: m.AdeCliSection })));
const AdeUsageSection = React.lazy(() => import("./AdeUsageSection").then((m) => ({ default: m.AdeUsageSection })));
const KeepAwakeSection = React.lazy(() => import("./KeepAwakeSection").then((m) => ({ default: m.KeepAwakeSection })));
const TerminalShellSection = React.lazy(() => import("./TerminalShellSection").then((m) => ({ default: m.TerminalShellSection })));
const AdeMcpPage = React.lazy(() => import("./AdeMcpPage").then((m) => ({ default: m.AdeMcpPage })));
const SharingSettingsPage = React.lazy(() => import("../laneShare/SharingSettingsPage").then((m) => ({ default: m.SharingSettingsPage })));
const ProjectsSettingsPage = React.lazy(() => import("./projects/ProjectsSettingsPage").then((m) => ({ default: m.ProjectsSettingsPage })));
const BackgroundServiceSection = React.lazy(() => import("./BackgroundServiceSection").then((m) => ({ default: m.BackgroundServiceSection })));
const CaptureGestureSection = React.lazy(() => import("./CaptureGestureSection").then((m) => ({ default: m.CaptureGestureSection })));
const CloudSection = React.lazy(() => import("./CloudSection").then((m) => ({ default: m.CloudSection })));
const NotificationsSection = React.lazy(() => import("./NotificationsSection").then((m) => ({ default: m.NotificationsSection })));
const McpServersSection = React.lazy(() => import("./mcp/McpServersSection").then((m) => ({ default: m.McpServersSection })));
const BrowserLinksSection = React.lazy(() => import("./BrowserLinksSection").then((m) => ({ default: m.BrowserLinksSection })));
const BrowserAgentAccessSection = React.lazy(() => import("./BrowserAgentAccessSection").then((m) => ({ default: m.BrowserAgentAccessSection })));
const BrowserAutoGrantSection = React.lazy(() => import("./BrowserSettingsSection").then((m) => ({ default: m.BrowserAutoGrantSection })));
const BrowserSettingsSection = React.lazy(() => import("./BrowserSettingsSection").then((m) => ({ default: m.BrowserSettingsSection })));
const DiagnosticsSharingSection = React.lazy(() => import("./DiagnosticsSharingSection").then((m) => ({ default: m.DiagnosticsSharingSection })));
const ResetAdeSection = React.lazy(() => import("./ResetAdeSection").then((m) => ({ default: m.ResetAdeSection })));
const DatabaseCopiesSection = React.lazy(() => import("./DatabaseCopiesSection").then((m) => ({ default: m.DatabaseCopiesSection })));
const ProvidersSection = React.lazy(() => import("./ProvidersSection").then((m) => ({ default: m.ProvidersSection })));
const AccountCloudProvidersPanel = React.lazy(() => import("./providers/cloud/AccountCloudProvidersPanel").then((m) => ({ default: m.AccountCloudProvidersPanel })));
const WebMcpServersCard = React.lazy(() => import("./WebAccountCloudCards").then((m) => ({ default: m.WebMcpServersCard })));
const WebSignInSharingCard = React.lazy(() => import("./WebAccountCloudCards").then((m) => ({ default: m.WebSignInSharingCard })));
const ProviderAccountsPanel = React.lazy(() => import("./providers/accounts/ProviderAccountsPanel").then((m) => ({ default: m.ProviderAccountsPanel })));
const PasswordsSection = React.lazy(() => import("./passwords/PasswordsSection").then((m) => ({ default: m.PasswordsSection })));
const ServiceStatusSection = React.lazy(() => import("./health/HealthService").then((m) => ({ default: m.ServiceStatusSection })));
const MachinesPage = React.lazy(() => import("./machines/MachinesPage").then((m) => ({ default: m.MachinesPage })));
const DeletedArchivedPage = React.lazy(() => import("./lanes/LanesSettingsPage").then((m) => ({ default: m.DeletedArchivedPage })));
const LanesSettingsPage = React.lazy(() => import("./lanes/LanesSettingsPage").then((m) => ({ default: m.LanesSettingsPage })));
const StorageSettingsPage = React.lazy(() => import("./lanes/LanesSettingsPage").then((m) => ({ default: m.StorageSettingsPage })));
const PrChatTranscriptsSection = React.lazy(() => import("./PrChatTranscriptsSection").then((m) => ({ default: m.PrChatTranscriptsSection })));
const LocationPage = React.lazy(() => import("./location/LocationPage").then((m) => ({ default: m.LocationPage })));
const IntegrationsHome = React.lazy(() => import("./integrations/IntegrationsHome").then((m) => ({ default: m.IntegrationsHome })));
const ComposioAppPage = React.lazy(() => import("./integrations/ComposioAppPage").then((m) => ({ default: m.ComposioAppPage })));
const VendorMcpAppPageById = React.lazy(() => import("./integrations/VendorMcpAppPage").then((m) => ({ default: m.VendorMcpAppPageById })));
const MacAppDetailPage = React.lazy(() => import("./integrations/MacAppDetailPage").then((m) => ({ default: m.MacAppDetailPage })));
const UnifiedGitHubPage = React.lazy(() => import("./integrations/UnifiedBuiltInPages").then((m) => ({ default: m.UnifiedGitHubPage })));
const UnifiedProjectTrackerPage = React.lazy(() => import("./integrations/UnifiedBuiltInPages").then((m) => ({ default: m.UnifiedProjectTrackerPage })));
import { SettingsMachineScopeProvider, useProvidersPlace } from "./SettingsMachineScope";
import { NoProjectCopyNotice, ProjectCopyBar, ProjectCopyScopeProvider, settingsCopyScope, useProjectCopyPage } from "./ProjectCopyScope";
import {
  SETTINGS_ENTRIES,
  SETTINGS_TAB_IDS,
  isEveryCopySettingsTab,
  isProjectSettingsTab,
  mcpCatalogueIdFromAnchor,
  sectionHasAvailableEntries,
  type SettingsTabId,
} from "./settingsManifest";
import { isWebClientMode } from "../../lib/webClientMode";
import { decodeSettingsHash } from "./settingsHash";
import { CloudMark, ADE_CLOUD_NAME } from "../remoteTargets/cloudBrand";
import { BRAND } from "../../../shared/brand";

/**
 * What each Settings tab renders: its sections as data (`TAB_SECTIONS`), the
 * Providers sub-view router, and `TabContent`, which lays a tab out for one
 * machine. The page around it (`app/SettingsPage.tsx`) owns the nav, search,
 * routing and the machine scope; this file decides nothing about them.
 */

/**
 * Tabs laid out as a list of sections with the in-page rail, even when only
 * one of their sections is left (the rest unavailable on this machine).
 */
const SECTION_LIST_TABS: ReadonlySet<SettingsTabId> = new Set<SettingsTabId>([
  "advanced",
  "behaviour",
]);

/**
 * Every setting on a tab, unreachable ones included. `WebSettingsSection` needs
 * the full list to tell "this section has nowhere to write" apart from "this
 * section was handed no ids".
 */
function settingsEntryIdsForTab(tab: SettingsTabId): string[] {
  return SETTINGS_ENTRIES.filter((entry) => entry.tab === tab).map((entry) => entry.id);
}

// Re-exported: the settings page and older imports read it from here.
export { decodeSettingsHash } from "./settingsHash";

/** `#ai-provider-<id>` — the deeplink form of one provider's page. */
const PROVIDER_ANCHOR_PREFIX = "ai-provider-";

/** `#ai-harnesses` — the deeplink form of the harnesses page. */
const HARNESSES_ANCHOR = "ai-harnesses";

export function providerIdFromHash(hash: string): string | null {
  const raw = decodeSettingsHash(hash);
  if (!raw.startsWith(PROVIDER_ANCHOR_PREFIX)) return null;
  return raw.slice(PROVIDER_ANCHOR_PREFIX.length) || null;
}

/**
 * ADE Web with no computer of the person's own connected (none, or all
 * offline): the providers' ADE Cloud sign-ins live in Settings, read from the
 * account. An offline computer can't answer for them.
 */
function useAccountProvidersInSettings(): boolean {
  const ownOn = useOwnWebComputers().some((machine) => machine.status === "live");
  return !ownOn && isWebClientMode() && accountCloudLaunchesAvailable();
}

/**
 * Settings › ADE Cloud. In ADE Web with no computer of the person's own, the
 * providers' ADE Cloud sign-ins and saved keys show here too: that person has
 * no machine whose Providers page could hold them.
 */
function AdeCloudSettingsPage() {
  const accountProviders = useAccountProvidersInSettings();
  return (
    <SettingsColumn wide>
      <CloudSection />
      {accountProviders ? <div className="mt-8"><AccountCloudProvidersPanel /></div> : null}
      {accountProviders ? (
        <div className="mt-8 adecd-pair">
          <WebSignInSharingCard />
          <WebMcpServersCard />
        </div>
      ) : null}
    </SettingsColumn>
  );
}

/**
 * Agents & Models. One provider's page is a sub-view of this tab rather than a
 * route of its own: `?provider=<id>`, with `#ai-provider-<id>` accepted so the
 * manifest entry for each provider deeplinks straight to it. While a provider
 * is open the tab shows only that page — the budget cap below the provider
 * list is not part of the provider you drilled into. Dictation lives
 * on the chat tab; scheduled work lives on notifications.
 */
function AgentsTabContent() {
  const accountProviders = useAccountProvidersInSettings();
  const place = useProvidersPlace();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const requested = searchParams.get("provider")?.trim() || providerIdFromHash(location.hash);
  const providerId = requested && isSettingsProviderId(requested) ? requested : null;
  const harnessesOpen =
    searchParams.get("harnesses") === "1" || decodeSettingsHash(location.hash) === HARNESSES_ANCHOR;

  const handleProviderChange = useCallback((next: string | null) => {
    const nextParams = new URLSearchParams(searchParams);
    if (next) nextParams.set("provider", next);
    else nextParams.delete("provider");
    nextParams.delete("harnesses");
    // Back from a tool picked in a computer's own list returns to that list.
    if (next && place === "computer") nextParams.set("from", "tools");
    else nextParams.delete("from");
    navigate(
      {
        pathname: location.pathname,
        search: `?${nextParams.toString()}`,
        hash: next ? `#${PROVIDER_ANCHOR_PREFIX}${next}` : "",
      },
      { replace: true },
    );
  }, [location.pathname, navigate, place, searchParams]);

  if (accountProviders) {
    return <AccountCloudProvidersPanel />;
  }

  if (isWebClientMode()) {
    return (
      <WebSettingsSection entryIds={["agents.accounts"]}>
        <WebAiAccountsPage />
      </WebSettingsSection>
    );
  }

  if (providerId) {
    return (
      <WebSettingsSection entryIds={[`agents.provider.${providerId}`]}>
        <ProvidersSection providerParam={providerId} onProviderChange={handleProviderChange} />
      </WebSettingsSection>
    );
  }

  return (
    <ModernPage>
      <WebSettingsSection entryIds={["agents.providers"]}>
        <ProvidersSection
          providerParam={null}
          onProviderChange={handleProviderChange}
          // `#ai-harnesses` deeplinks scroll to the Custom section of this page.
          harnessesParam={harnessesOpen}
        />
      </WebSettingsSection>
    </ModernPage>
  );
}

const MAC_PAGE_PREFIX = "mac-";
const COMPOSIO_PAGE_PREFIX = "app-";
const VENDOR_PAGE_PREFIX = "vendor-";

function isMacAppPageId(value: string | null | undefined): value is `mac-${MacAppId}` {
  if (!value || !value.startsWith(MAC_PAGE_PREFIX)) return false;
  return (MAC_APP_IDS as readonly string[]).includes(value.slice(MAC_PAGE_PREFIX.length));
}

function isComposioAppPageId(value: string | null | undefined): value is `app-${string}` {
  return Boolean(value && value.startsWith(COMPOSIO_PAGE_PREFIX) && value.length > COMPOSIO_PAGE_PREFIX.length);
}

const VENDOR_MCP_IDS: ReadonlySet<string> = new Set(MCP_CATALOGUE_SETTINGS_INDEX.map(([id]) => id));

function isVendorMcpPageId(value: string | null | undefined): value is `vendor-${string}` {
  if (!value || !value.startsWith(VENDOR_PAGE_PREFIX) || value.length <= VENDOR_PAGE_PREFIX.length) return false;
  return VENDOR_MCP_IDS.has(value.slice(VENDOR_PAGE_PREFIX.length));
}

function IntegrationRoute({ onBack, children }: { onBack: () => void; children: React.ReactNode }) {
  return (
    <SettingsColumn wide>
      <div className="ade-ig-route">
        <button type="button" className="ade-ig-back" onClick={onBack}>
          <CaretLeft size={12} weight="bold" /> Connect apps
        </button>
        {children}
      </div>
    </SettingsColumn>
  );
}

function isIntegrationsPageId(value: string | null | undefined): value is IntegrationsPageId {
  return (
    value === "mcp"
    || isIntegrationId(value)
    || isMacAppPageId(value)
    || isComposioAppPageId(value)
    || isVendorMcpPageId(value)
  );
}

/**
 * The Integrations page a settings anchor or `#hash` deeplink belongs to:
 * exact app anchors (`app-<slug>`, `vendor-<id>`, `mac-<id>`), integration
 * anchors (`github-connection`, `jira-projects`, `#github`), and `mcp`.
 */
export function integrationPageForAnchor(anchorOrHash: string): IntegrationsPageId | null {
  const decoded = decodeSettingsHash(anchorOrHash);
  if (isIntegrationsPageId(decoded)) return decoded;
  const head = decoded.split("-")[0] ?? "";
  return isIntegrationsPageId(head) ? head : null;
}

/**
 * The Integrations page the URL has open, or null for the home grid. A hash
 * wins: a settings search result keeps the query string, so a stale
 * `integration=` from the page open before it must not override its target.
 */
export function openIntegrationFromUrl(searchParams: URLSearchParams, hash: string): IntegrationsPageId | null {
  const decoded = decodeSettingsHash(hash);
  const catalogueId = mcpCatalogueIdFromAnchor(decoded);
  if (catalogueId) {
    const entry = MCP_CATALOGUE_SETTINGS_INDEX.find(([id]) => id === catalogueId);
    if (entry) return `vendor-${entry[0]}`;
    return null;
  }
  const param = searchParams.get("integration")?.trim().toLowerCase();
  return integrationPageForAnchor(hash) ?? (isIntegrationsPageId(param) ? param : null);
}

/**
 * Integrations. Unified account-wide "Connect apps" home with zero top-level
 * machine switcher. Sub-views route off `?integration=<id>` (built-in,
 * `app-<slug>`, `vendor-<id>`, `mac-<id>`, `mcp`).
 */
function IntegrationsTabContent({
  standalone,
}: {
  standalone: boolean;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const copy = useProjectCopyPage(settingsCopyScope("integrations"), !standalone);
  const composio = useComposioConnections();
  const scopes = useIntegrationScopes();
  const macApps = useAllMacApps(scopes.machines);
  const registry = useMcpRegistry();
  const requested = openIntegrationFromUrl(searchParams, location.hash);

  const open = useCallback((next: IntegrationsPageId | null, server?: string) => {
    const nextParams = new URLSearchParams(searchParams);
    if (next) nextParams.set("integration", next);
    else nextParams.delete("integration");
    if (server) nextParams.set("mcpServer", server);
    else nextParams.delete("mcpServer");
    navigate({ pathname: location.pathname, search: `?${nextParams.toString()}`, hash: "" }, { replace: true });
  }, [location.pathname, navigate, searchParams]);

  const onBack = useCallback(() => open(null), [open]);

  if (requested && isComposioAppPageId(requested)) {
    return (
      <IntegrationRoute onBack={onBack}>
        <ComposioAppPage slug={requested.slice(COMPOSIO_PAGE_PREFIX.length)} state={composio} scopes={scopes} />
      </IntegrationRoute>
    );
  }

  if (requested && isVendorMcpPageId(requested)) {
    const entryId = requested.slice(VENDOR_PAGE_PREFIX.length);
    if (MCP_CATALOGUE_SETTINGS_INDEX.some(([id]) => id === entryId)) {
      return (
        <IntegrationRoute onBack={onBack}>
          <VendorMcpAppPageById
            entryId={entryId}
            registry={registry}
            scopes={scopes}
            onOpenAdvanced={() => open("mcp")}
          />
        </IntegrationRoute>
      );
    }
  }

  if (requested && isMacAppPageId(requested)) {
    return (
      <IntegrationRoute onBack={onBack}>
        <MacAppDetailPage id={requested.slice(MAC_PAGE_PREFIX.length) as MacAppId} state={macApps} />
      </IntegrationRoute>
    );
  }

  const builtInSection = requested
    ? TAB_SECTIONS.integrations?.find((section) => section.group === requested)
    : undefined;
  if (builtInSection) {
    const entryIds = builtInSection.entryIds === "tab"
      ? settingsEntryIdsForTab("integrations")
      : builtInSection.entryIds;
    return (
      <IntegrationRoute onBack={onBack}>
        <WebSettingsSection entryIds={entryIds}>
          {builtInSection.render({ standalone })}
        </WebSettingsSection>
      </IntegrationRoute>
    );
  }

  return (
    <SettingsColumn wide>
      <IntegrationsHome
        pin={copy.page?.pin ?? null}
        machineOnline={standalone || Boolean(copy.page?.online)}
        integrations={standalone ? ["github"] : undefined}
        composio={composio}
        macApps={macApps}
        registry={registry}
        scopes={scopes}
        onOpen={open}
      />
    </SettingsColumn>
  );
}

/**
 * The web client's whole Providers tab: the connected machine's Claude and
 * Codex logins. Every other provider control signs in or reads files on that
 * machine, which a browser cannot do, so the tab shows only these two panels.
 */
function WebAiAccountsPage() {
  return (
    <SettingsManagerPage
      anchor="ai-accounts"
      title="AI accounts"
      description="Claude and Codex logins on the connected machine. Switching the default only changes new chats; running chats keep their account."
      icon={<UsersThree size={15} weight="duotone" />}
      tone="violet"
    >
      {([["claude", "Claude"], ["codex", "Codex"]] as const).map(([provider, label]) => (
        <SettingsSection key={provider} title={label}>
          <ProviderAccountsPanel provider={provider} providerLabel={label} />
        </SettingsSection>
      ))}
    </SettingsManagerPage>
  );
}

/**
 * One rendered section of a tab, and the manifest settings it holds.
 *
 * `"tab"` means "every entry on this tab", which is what a section that IS the
 * whole tab wants; naming them again would be a second list to keep in sync.
 */
type TabSection = {
  entryIds: readonly string[] | "tab";
  render: (ctx?: { standalone?: boolean }) => React.ReactNode;
  /** For pages under Machines: how the section reaches its machine. */
  machine?: MachineSectionKind;
  /**
   * A `machine` section's domain on the machine route when it came after the
   * route's first version: a machine whose ADE predates it is reached through
   * its copy of this repository, or says to update ADE there.
   */
  machineDomain?: MachineScopeLaterDomain;
  /**
   * A link to this section with no `?machine=` opens the tab's machine rather
   * than This computer: it is about the project tab's own connection (a banner
   * or a PR reporting that machine's GitHub, say). Implied by `bound`.
   */
  linksToTabMachine?: true;
  /** How the section is named in "not available here" notes. */
  title?: string;
  /** The block it sits in on a section-list page (`TAB_GROUPS`). */
  group?: TabGroupId;
};

/**
 * The blocks a section-list page is organised into: a handful per page, each
 * with a title, an icon and one line, and the rail lists these, not the cards.
 * Ten loose cards on General read as a wall; four or five named blocks read
 * as a page.
 */
type TabGroup = {
  title: string;
  description: string;
  icon: React.ReactNode;
  tone: SettingsTone;
};

const TAB_GROUPS = {
  service: {
    title: "Background service",
    description: "The service that runs your lanes, chats and terminals.",
    icon: <Gauge size={15} weight="duotone" />,
    tone: "blue",
  },
  cli: {
    title: "Command line",
    description: `The ${BRAND.CLI} command in your terminal.`,
    icon: <Terminal size={15} weight="duotone" />,
    tone: "slate",
  },
  privacy: {
    title: "Privacy",
    description: `What ${BRAND.NAME} may send, and when.`,
    icon: <ShieldCheck size={15} weight="duotone" />,
    tone: "teal",
  },
  data: {
    title: "Your data",
    description: `The copies ${BRAND.NAME} keeps before an update changes your databases.`,
    icon: <Database size={15} weight="duotone" />,
    tone: "amber",
  },
  danger: {
    title: "Danger zone",
    description: "Can't be undone. Read what it removes before you go on.",
    icon: <Warning size={15} weight="duotone" />,
    tone: "red",
  },
  github: {
    title: "GitHub",
    description: "Pull requests, checks and reviews.",
    icon: <GithubLogo size={15} weight="duotone" color={GITHUB_BRAND.primary} />,
    tone: "slate",
  },
  linear: {
    title: "Linear",
    description: "Issues, and the agent that works them.",
    icon: <span style={{ color: LINEAR_BRAND.primary }}><LinearMark size={15} /></span>,
    tone: "violet",
  },
  jira: {
    title: "Jira",
    description: "Issues and the Jira Cloud site connected for this project.",
    icon: <JiraMark size={15} />,
    tone: "blue",
  },
  cloud: {
    title: ADE_CLOUD_NAME,
    description: `Cloud computers for your lanes, made and signed in from ${BRAND.NAME}.`,
    icon: <CloudMark size={15} brand />,
    tone: "slate",
  },
  mcp: {
    title: "MCP servers",
    description: `Tools every ${BRAND.NAME} agent gets, on every computer.`,
    icon: <Plugs size={15} weight="duotone" />,
    tone: "violet",
  },
} satisfies Record<string, TabGroup>;

type TabGroupId = keyof typeof TAB_GROUPS;

/**
 * What each tab renders, as data rather than as an eleven-arm switch.
 *
 * Every arm was the same shape — a `WebSettingsSection` wrapping one or two
 * section components — so the switch was a table written out longhand, and the
 * `entryIds` list beside each section is the part that actually matters: on the
 * desktop `WebSettingsSection` is a passthrough, and in the browser it uses
 * those ids to drop sections the manifest marks unreachable and head the rest
 * with their scope.
 *
 * `agents` is absent because it is a sub-view router, not a list of sections;
 * `TabContent` handles it directly.
 */
const TAB_SECTIONS: Partial<Record<SettingsTabId, readonly TabSection[]>> = {
  account: [
    {
      entryIds: ["account.profile", "account.computers"],
      // The account page, without its own page chrome.
      render: () => (
        <div id="account-profile" data-settings-anchor="account-profile">
          <AccountPage embedded />
        </div>
      ),
    },
  ],
  // Settings opens here: what needs attention, you, this machine, and ADE
  // with every machine's update. Computer-wide facts are plain IPC to this
  // computer; the project's come through the tab's binding (unpinned), which
  // is the machine that owns the project.
  general: [
    {
      entryIds: ["overview.attention", "overview.glance", "general.about", "general.update-track", "general.auto-updates", "general.update-other-machines"],
      render: () => <SettingsColumn wide><GeneralPage /></SettingsColumn>,
    },
  ],
  // System → Advanced: This computer's service, the ade command, reports and
  // reset. Everything here is plain IPC to the main process ADE runs in, so it
  // is only ever about This computer.
  advanced: [
    {
      entryIds: ["storage.diagnostics"],
      render: () => <ServiceStatusSection />,
      machine: "local",
      title: "Service status",
      group: "service",
    },
    {
      entryIds: ["general.background-service", "general.quit-confirmation"],
      render: () => <BackgroundServiceSection />,
      machine: "local",
      title: "Background service",
      group: "service",
    },
    { entryIds: ["general.ade-cli"], render: () => <AdeCliSection />, machine: "local", title: `${BRAND.NAME} command line`, group: "cli" },
    {
      entryIds: ["general.diagnostics-sharing"],
      render: () => <DiagnosticsSharingSection />,
      machine: "local",
      title: `Send a report to ${BRAND.NAME}`,
      group: "privacy",
    },
    // Files beside this computer's databases: plain IPC, no pin, so `local`.
    {
      entryIds: ["advanced.database-copies"],
      render: () => <DatabaseCopiesSection />,
      machine: "local",
      title: "Database copies",
      group: "data",
    },
    // Last on purpose: the hard reset is its own section at the very bottom,
    // never a routine control.
    {
      entryIds: ["general.reset"],
      render: () => <ResetAdeSection />,
      machine: "local",
      title: `Reset or uninstall ${BRAND.NAME}`,
      group: "danger",
    },
  ],
  // App → Behaviour: what this computer does on its own. A machine's own page
  // (Machines) shows the sections that reach that machine.
  behaviour: [
    // Behaviour is always This computer. `local`, not `routed`: This computer
    // can have no pin (a tab bound to another machine, no checkout here), and
    // with none the section's unpinned calls are plain IPC to this computer.
    // Another machine's keep awake is a row on its Machines page.
    { entryIds: ["general.keep-awake"], render: () => <KeepAwakeSection />, machine: "local", title: "Keep awake" },
    { entryIds: ["general.capture-gesture"], render: () => <CaptureGestureSection />, machine: "local", title: "Capture gesture" },
    // Detected and stored on the machine the terminals run on; every call
    // carries that machine's pin, the machine route when this window's
    // project has no copy there.
    { entryIds: ["behaviour.terminal-shell"], render: () => <TerminalShellSection />, machine: "machine", title: "Terminal shell" },
    // `.ade/local.yaml`, read by the link router of the window bound to that
    // checkout, so it has an effect only on the tab's own machine.
    { entryIds: ["general.link-open-mode"], render: () => <BrowserLinksSection />, machine: "bound", title: "Open links" },
    {
      entryIds: ["general.browser-agent-access"],
      render: () => <BrowserAgentAccessSection />,
      machine: "local",
      title: `${BRAND.NAME} browser access`,
    },
    {
      entryIds: ["general.browser-settings"],
      render: () => <BrowserSettingsSection />,
      machine: "local",
      title: "Browser behaviour",
    },
    {
      entryIds: ["general.browser-auto-grant"],
      render: () => <BrowserAutoGrantSection />,
      machine: "local",
      title: "Agents and permissions",
    },
  ],
  appearance: [{ entryIds: "tab", render: () => <AppearanceSection /> }],
  apple: [{ entryIds: "tab", render: () => <SettingsColumn wide><AppleDevicesSection /></SettingsColumn> }],
  // The SDK and the machine preferences are the computer's: the machine
  // route, so the page shows for every online computer and never waits on a
  // project's drive.
  android: [{ entryIds: "tab", render: () => <SettingsColumn wide><AndroidDevicesSection /></SettingsColumn>, machine: "machine", machineDomain: "android_emulator", title: "Android devices" }],
  chat: [
    {
      entryIds: "tab",
      render: () => <ChatSection />,
    },
  ],
  keyboard: [
    {
      entryIds: "tab",
      render: () => <KeyboardPage />,
      machine: "local",
    },
  ],
  // Project → Lanes, Disk space and Agents act on the copy picked on the page
  // (its pin); every section in them reads that pin.
  "lanes-git": [
    { entryIds: "tab", render: () => <SettingsColumn wide><LanesSettingsPage /></SettingsColumn>, machine: "routed", title: "Lanes" },
  ],
  // Deleted & Archived lists every computer's copy at once, so it has no copy
  // picker: each row carries the address of the machine it came from.
  deleted: [
    { entryIds: "tab", render: () => <SettingsColumn wide><DeletedArchivedPage /></SettingsColumn>, title: "Deleted & Archived" },
  ],
  storage: [
    { entryIds: "tab", render: () => <SettingsColumn wide><StorageSettingsPage /></SettingsColumn>, machine: "routed", title: "Disk space" },
  ],
  "project-agents": [
    { entryIds: ["lanes-git.pr-chat-transcripts"], render: () => <PrChatTranscriptsSection />, machine: "routed", title: "PR chat transcripts" },
    // The spend cap follows the account per repository (every computer, the
    // web and the phone); a folder with no GitHub repository keeps this
    // computer's cap through the picked copy.
    { entryIds: ["agents.budget"], render: () => <BudgetCapSettings />, title: "Spend cap" },
  ],
  // Project → Location: where the picked copy lives (the move runs in this
  // computer's main process, and says so for a copy on another one) and
  // the project's checks, read through the copy's pin.
  location: [
    { entryIds: "tab", render: () => <SettingsColumn wide><LocationPage /></SettingsColumn>, machine: "routed", title: "Location" },
  ],
  // Integrations is an account-wide sub-view router (`IntegrationsTabContent`),
  // kept in `TAB_SECTIONS` so `STANDALONE_TAB_IDS` and search entries resolve.
  integrations: [
    { entryIds: ["integrations.github", "integrations.github-issues-top-bar"], render: () => <UnifiedGitHubPage />, title: "GitHub", group: "github" },
    { entryIds: ["integrations.linear", "integrations.linear-top-bar"], render: (ctx) => <UnifiedProjectTrackerPage kind="linear" standalone={ctx?.standalone ?? false} />, title: "Linear", group: "linear" },
    { entryIds: ["integrations.jira", "integrations.jira-projects", "integrations.jira-top-bar"], render: (ctx) => <UnifiedProjectTrackerPage kind="jira" standalone={ctx?.standalone ?? false} />, title: "Jira", group: "jira" },
    { entryIds: ["mcp.servers", "mcp.found"], render: () => <McpServersSection />, title: "MCP servers", group: "mcp" },
  ],
  // Account-wide: the plan, hours and computers are the account's, so the page
  // asks this desktop's own main process with no pin and carries no machine kind.
  "ade-cloud": [{ entryIds: "tab", render: () => <AdeCloudSettingsPage />, title: ADE_CLOUD_NAME }],
  notifications: [{ entryIds: "tab", render: () => <NotificationsSection /> }],
  // Account-wide: the on/off switch, the computers and the connections live in
  // the account (settings store and vault), so the page asks this desktop's own
  // brain with no pin and carries no machine kind. Any brain on the account
  // answers for all of them; only the Activity log is this computer's.
  "ade-mcp": [{ entryIds: "tab", render: () => <SettingsColumn wide><AdeMcpPage /></SettingsColumn> }],
  // Account-wide lists read through the tab's bound runtime (it asks the
  // account directory); edits of a share go to the machine that holds it.
  sharing: [{ entryIds: "tab", render: () => <SettingsColumn wide><SharingSettingsPage /></SettingsColumn> }],
  // The account's projects. The list is the account's (no pin); each copy's
  // size is read through that copy's own pin (`ProjectsSettingsPage`).
  projects: [{ entryIds: "tab", render: () => <SettingsColumn wide><ProjectsSettingsPage /></SettingsColumn> }],
  // Passwords & Secrets is the account's, read on this computer: its brain
  // answers through `passwords.call`, with or without a project open, and
  // whichever machine the project tab is bound to.
  passwords: [{ entryIds: "tab", render: () => <SettingsColumn wide><PasswordsSection /></SettingsColumn>, machine: "local", title: "Passwords & Secrets" }],
  stats: [{ entryIds: ["stats.usage"], render: () => <AdeUsageSection /> }],
};

/**
 * Providers is about the computer, not the project: every runtime call, the
 * key store, provider accounts, login terminals and auth-status feeds take the
 * machine's pin, which is the copy of this repository on it when there is one
 * and the machine route otherwise (`routedPageFor`). What stays on This
 * computer (opening a config file in the OS) is disabled in place.
 */
const AGENTS_TAB_KIND = "machine" satisfies PickableSectionKind;

/** How a tab whose title picks its machine (Android, Apple devices) reaches one. */
export function settingsTabPickerKind(tab: SettingsTabId): PickableSectionKind {
  const kind = TAB_SECTIONS[tab]?.[0]?.machine;
  return kind === "machine" ? kind : "routed";
}

/**
 * A section that loads with no project: this desktop's own, the account's, or
 * a computer's own settings (the machine route needs no project).
 */
function standaloneSection(section: TabSection): boolean {
  return section.machine === undefined || section.machine === "local" || section.machine === "machine";
}

/**
 * The tabs that still have something to show with no project open.
 *
 * Standalone Settings (the new-project screen's own entry) can reach only the
 * sections that talk straight to this desktop — `machine: "local"`. A tab whose
 * sections all need a project binding (`routed` / `bound`) would render nothing
 * but a "not available here" notice, so it is left out of the nav entirely.
 * Account-style pages carry no machine kind and always render.
 */
export const STANDALONE_TAB_IDS: ReadonlySet<SettingsTabId> = new Set(
  SETTINGS_TAB_IDS.filter((tab) => {
    const sections = TAB_SECTIONS[tab];
    // Providers is a sub-view router, not a section list; it is routed.
    if (!sections) return tab !== "agents";
    return sections.some(standaloneSection);
  }),
);

/** Manifest entries whose links open the tab's own machine page. */
export const BOUND_MACHINE_ENTRY_IDS: ReadonlySet<string> = new Set(
  Object.values(TAB_SECTIONS).flatMap((sections) =>
    (sections ?? []).filter((section) => section.machine === "bound" || section.linksToTabMachine)
      .flatMap((section) => (section.entryIds === "tab" ? [] : [...section.entryIds]))),
);

export function TabContent({
  tab,
  machine,
  standalone = false,
}: {
  tab: SettingsTabId;
  /** The machine the page (or the open project) is on. Null for pages with none. */
  machine: SettingsMachinePage | null;
  /** Standalone Settings (no project) also drops sections with nothing to show. */
  standalone?: boolean;
}) {
  // Deleted & Archived reads every online copy itself: no picker, no one copy.
  if (!standalone && isEveryCopySettingsTab(tab)) return <MachineTabContent tab={tab} machine={null} standalone={false} />;
  // A project page reads one copy of the project, picked on the page.
  if (!standalone && isProjectSettingsTab(tab)) return <ProjectCopyTabContent tab={tab} />;
  return <MachineTabContent tab={tab} machine={machine} standalone={standalone} />;
}

/**
 * Settings › Project: the page names the computer whose copy it reads and
 * offers the other online copies. Every section reads the copy's pin. With no
 * copy online the page says so and calls nothing.
 */
function ProjectCopyTabContent({ tab }: { tab: SettingsTabId }) {
  const copy = useProjectCopyPage(settingsCopyScope(tab));
  if (!copy.page) {
    return <SettingsColumn wide><NoProjectCopyNotice /></SettingsColumn>;
  }
  return (
    <ProjectCopyScopeProvider page={copy.page}>
      {/* Not a SettingsColumn: its bottom padding would push the page down. */}
      <div className="ade-settings-column ade-settings-column--wide ade-copy-scope-column">
        <ProjectCopyBar copy={copy} subject="settings" />
      </div>
      <MachineTabContent tab={tab} machine={copy.page} standalone={false} />
    </ProjectCopyScopeProvider>
  );
}

/**
 * A `machine` or `account` section: rendered under the machine's routed
 * scope (`routedPageFor`), so its pin is the copy of this repository there or
 * else the machine's own route. Keyed on that route: a machine that gains or
 * loses its copy remounts the section on the new route instead of keeping
 * closures and feeds bound to the old one. A machine whose brain is too old
 * for the machine route gets the sentence that says to update it.
 */
function MachineRouted({
  page,
  domain,
  titles,
  children,
}: {
  page: SettingsMachinePage;
  domain?: MachineScopeLaterDomain;
  titles: string[];
  children: React.ReactNode;
}) {
  const routed = useMemo(() => routedPageFor(page, domain), [domain, page]);
  if (!routed) {
    return (
      <MachineUnavailableNotice
        machine={page}
        unavailableTitles={titles}
        needsUpdate={machineRouteNeedsUpdate(page, domain)}
      />
    );
  }
  // Keyed on both routes: a machine that gains or loses its copy of this
  // repository remounts the section, so nothing stays bound to the old copy.
  const projectTarget = routed.projectTarget;
  const projectKey = projectTarget?.kind === "pinned" ? projectTarget.binding.key : projectTarget?.kind ?? "";
  return (
    <SettingsMachineScopeProvider key={`${routed.pin?.key ?? routed.machineId}|${projectKey}`} scope={routed}>
      {children}
    </SettingsMachineScopeProvider>
  );
}

function MachineTabContent({
  tab,
  machine,
  standalone,
}: {
  tab: SettingsTabId;
  machine: SettingsMachinePage | null;
  standalone: boolean;
}) {
  // One computer's providers are its "AI tools" everywhere else.
  const agentsTitles = [useProvidersPlace() === "computer" ? "AI tools" : "Providers"];
  // A machine's own page lists every machine, offline ones included, and says
  // so itself.
  if (tab === "machines") return <SettingsColumn wide><MachinesPage machine={machine} /></SettingsColumn>;
  // Integrations is account-wide and routes between its home and one app's
  // page off `?integration=`. It never waits on a machine picker.
  if (tab === "integrations") return <IntegrationsTabContent standalone={standalone} />;
  if (machine && !machine.online) {
    return <MachineUnavailableNotice machine={machine} />;
  }
  // Providers is the one tab that is not a list of sections: it routes between
  // the grid and one provider's page off `?provider=`.
  if (tab === "agents") {
    const content = (
      <SettingsColumn wide>
        <AgentsTabContent />
      </SettingsColumn>
    );
    if (!machine) return content;
    if (!machineSectionAvailable(AGENTS_TAB_KIND, machine)) {
      return <MachineUnavailableNotice machine={machine} unavailableTitles={agentsTitles} />;
    }
    return <MachineRouted page={machine} titles={agentsTitles}>{content}</MachineRouted>;
  }
  const sections = TAB_SECTIONS[tab];
  if (!sections) return null;
  const shown = (machine
    ? sections.filter((section) => !section.machine || machineSectionAvailable(section.machine, machine))
    : sections
  // Standalone Settings has no project, so a section whose settings are all
  // project-scoped would render an empty card that never loads. Drop it.
  ).filter((section) => !standalone || sectionHasAvailableEntries(
    section.entryIds === "tab" ? settingsEntryIdsForTab(tab) : section.entryIds,
  ));
  // Sections that cannot reach this machine are simply not there: another
  // machine's own settings are on its Machines page, never a note saying
  // "open ADE over there".
  const items = shown.map((section) => {
    const entryIds = section.entryIds === "tab" ? settingsEntryIdsForTab(tab) : section.entryIds;
    return {
      section,
      entryIds,
      node: (
        <WebSettingsSection key={entryIds.join(",")} entryIds={entryIds}>
          {section.machine === "machine" && machine ? (
            <MachineRouted page={machine} domain={section.machineDomain} titles={[section.title ?? "These settings"]}>
              {section.render()}
            </MachineRouted>
          ) : section.render()}
        </WebSettingsSection>
      ),
    };
  });
  // A tab whose one section is the whole page lays itself out.
  if (items.length === 1 && TAB_SECTIONS[tab]!.length === 1 && !SECTION_LIST_TABS.has(tab)) {
    return <>{items[0]!.node}</>;
  }
  // Otherwise the sections are gathered into their named blocks, in the order
  // each block first appears, and the blocks run top to bottom. A sticky rail
  // beside them names each block and scrolls to it.
  const blocks: { id: string; group: TabGroup | null; items: typeof items }[] = [];
  for (const item of items) {
    const groupId = item.section.group ?? null;
    const existing = groupId ? blocks.find((block) => block.id === `settings-group-${groupId}`) : undefined;
    if (existing) {
      existing.items.push(item);
      continue;
    }
    blocks.push({
      // The rail's anchor: named after the block, so it stays put when a
      // section is hidden on another machine.
      id: groupId ? `settings-group-${groupId}` : `settings-section-${item.entryIds[0] ?? tab}`,
      group: groupId ? TAB_GROUPS[groupId] : null,
      items: [item],
    });
  }
  const railEntries = blocks.flatMap((block) => {
    const title = block.group?.title ?? block.items[0]?.section.title;
    return title ? [{ id: block.id, title, icon: block.group?.icon }] : [];
  });
  const list = (
    <div className="ade-settings-flow">
      {blocks.map((block) => (
        <section
          key={block.id}
          id={block.id}
          className="ade-settings-group-block"
          // The settings search hides a block whose cards all filtered out.
          data-settings-group={block.group?.title ?? block.id}
          data-tone={block.group?.tone}
        >
          {block.group ? (
            // A quiet mono label on a hairline: the sections under it carry
            // their own headings, so the block only needs to name the group.
            <header className="ade-settings-group-head" title={block.group.description}>
              <h2 className="ade-settings-group-title">{block.group.title}</h2>
            </header>
          ) : null}
          {block.items.map((item) => (
            <div key={item.entryIds.join(",")} className="ade-settings-flow-item">
              {item.node}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
  return (
    <SettingsColumn wide>
      {/* A rail of one is noise, and without one the grid would squeeze the
          list into the rail's column. */}
      {railEntries.length >= 2 ? (
        <div className="ade-settings-layout">
          <SettingsSectionRail entries={railEntries} />
          {list}
        </div>
      ) : list}
    </SettingsColumn>
  );
}

