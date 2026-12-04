import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, HardDrives } from "@phosphor-icons/react";
import { RemoteSettingsBanner } from "../settings/RemoteContextBadge";
import { ADE_CLOUD_PLACE_ID, ProvidersPlaceProvider, SettingsMachineScopeProvider, type ProvidersPlace } from "../settings/SettingsMachineScope";
import { useSettingsMachinePage } from "../settings/SettingsMachinesNav";
import { SettingsMachinesContext, settingsMachineNames, type ProviderPageLink, type SettingsMachinesValue } from "../settings/machines/settingsMachinesContext";
import { settingsProviderLabel } from "../settings/providers/providerLabels";
import { BRAND } from "../../../shared/brand";
import { MachinePicker, reachableMachines } from "../settings/ProvidersMachinePicker";
import { useProjectMachines, type ProjectMachine } from "../../state/projectMachines";
import { Banner } from "../ui/notice";
import { SettingsSidebar } from "../settings/SettingsSidebar";
import { useAdeCloudEnabled } from "../../state/cloudAccess";
import {
  SETTINGS_ENTRIES,
  availableSettingsTabs,
  resolveSettingsHash,
  resolveSettingsTab,
  clearWebMachineBindingResolver,
  setWebMachineBindingResolver,
  setStandaloneSettingsResolver,
  clearStandaloneSettingsResolver,
  type SettingsTabId,
  DEFAULT_SETTINGS_TAB,
  isAccountOnlyTab,
  isMachineSelectableSettingsTab,
  isMachineSettingsTab,
  isMostlyAccountTab,
  isProjectSettingsTab,
  isThisComputerOnlyTab,
  legacyTabAnchor,
} from "../settings/settingsManifest";
import { isWebClientMode } from "../../lib/webClientMode";
import { useAppStore } from "../../state/appStore";
import { THIS_MACHINE_ID, THIS_MACHINE_NAME } from "../../../shared/machineIdentity";
import { COLORS, SANS_FONT } from "../lanes/laneDesignTokens";
import { ProjectSidebarSlot, useHasProjectSidebar } from "./projectSidebar/ProjectSidebarSlot";
import {
  BOUND_MACHINE_ENTRY_IDS,
  STANDALONE_TAB_IDS,
  TabContent,
  decodeSettingsHash,
  providerIdFromHash,
  settingsTabPickerKind,
} from "../settings/settingsTabContent";
import { isIntegrationId } from "../settings/integrations/integrationBrand";

/**
 * The settings shell. Tabs, ordering, deep links, and search all resolve
 * through `settingsManifest.ts` — this file renders, it does not decide.
 *
 * Sections mount per tab; a section that isn't on the active tab isn't
 * rendered. Several of them (Providers, Storage, Usage) open IPC on mount, so
 * rendering every tab at once would make opening settings expensive.
 */

/** Tabs whose content sits in the centred `SettingsColumn`. */
const CENTERED_COLUMN_TABS: ReadonlySet<SettingsTabId> = new Set<SettingsTabId>([
  "general",
  "machines",
  "advanced",
  "appearance",
  "chat",
  "keyboard",
  "apple",
  "android",
  "notifications",
  "stats",
  "sharing",
  "projects",
  "passwords",
  "browser",
  "ade-mcp",
  "ade-cloud",
  "agents",
  "lanes-git",
  "deleted",
  "storage",
  "location",
  "integrations",
]);


/** Whether anything on this tab needs a machine to write to. */
function tabHasMachineSettings(tab: SettingsTabId): boolean {
  return SETTINGS_ENTRIES.some((entry) => entry.tab === tab && entry.web === "machine");
}

/**
 * What sits where the machine-scoped sections would be when the hosted client
 * has no project tab open. Saying nothing would read as "this tab is just
 * short" — the sections are absent for a reason the user can act on.
 */
function WebNoMachineNotice() {
  return (
    <Banner
      layout="inline"
      style={{ marginBottom: 20 }}
      model={{
        id: "settings-web-no-machine",
        tone: "neutral",
        icon: <HardDrives size={13} weight="regular" />,
        title: "Connect to a project to edit machine settings.",
      }}
    />
  );
}

/**
 * One-shot highlight for the card a search or deep link just landed on.
 *
 * Static, so it lives at module scope rather than being rebuilt per render.
 */
const FLASH_STYLES = (
  <style>{`
    @keyframes ade-settings-flash {
      0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--color-accent) 55%, transparent); }
      100% { box-shadow: 0 0 0 10px transparent; }
    }
    .ade-settings-flash {
      animation: ade-settings-flash 1.2s ease-out;
    }
    @media (prefers-reduced-motion: reduce) {
      .ade-settings-flash {
        animation: none;
        outline: 2px solid var(--color-accent);
        outline-offset: 2px;
      }
    }
  `}</style>
);


/** The params of one provider's page (`ProviderPageLink`, and the Custom providers link). */
const PROVIDER_PAGE_PARAMS = ["provider", "harnesses", "from", "add", "account"] as const;

export function SettingsPage({
  active = true,
  standalone = false,
  onClose,
}: { active?: boolean; standalone?: boolean; onClose?: () => void } = {}) {
  const location = useLocation();
  const navigate = useNavigate();
  // Read-only: every write to the settings URL goes through `navigate` so the
  // hash survives alongside the search params.
  const [searchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  // Machines pages exist once per machine; `?machine=<id>` picks which. Absent
  // means This computer. The hosted web client has no "This computer", so it
  // keeps the single bound-machine view it always had.
  const machineParam = searchParams.get("machine");
  const machinesEnabled = !isWebClientMode();
  // Machine-level settings are for the person's own computers; ADE Cloud has its own place.
  const { machines, thisMachineDeviceName, settled: machinesSettled, listed: machinesListed } = useProjectMachines(active && machinesEnabled, { ownOnly: true });
  // With no `?machine=`, a link to a setting about the tab's own machine
  // (GitHub, Linear, link opening) lands on that machine; anything else lands
  // on This computer. For a tab open on this computer the two agree.
  const linkedEntryId = location.hash ? resolveSettingsHash(decodeSettingsHash(location.hash))?.id ?? null : null;
  const defaultMachineId = linkedEntryId && BOUND_MACHINE_ENTRY_IDS.has(linkedEntryId)
    ? (machines.find((machine) => machine.isActiveBinding)?.machineId ?? THIS_MACHINE_ID)
    : THIS_MACHINE_ID;
  const selectedMachine: ProjectMachine | null = machinesEnabled
    ? (machines.find((machine) => machine.machineId === (machineParam ?? defaultMachineId)) ?? machines[0] ?? null)
    : null;
  // Machine-scoped settings write to the machine the active project tab is
  // bound to, so on web they exist only while one is open. The manifest is what
  // nav, search and the palette all consult, and it has no store of its own —
  // it reads this binding through the resolver, refreshed here because this is
  // the surface that re-renders when the binding changes.
  const machineBound = useAppStore((state) => state.projectBinding) != null;
  // Installed during render because `isSettingAvailable` is consulted mid-render
  // (nav, search, the palette) and an effect would install it a render too late.
  // The effect exists only to take it back down on unmount, and only if it is
  // still ours — the module global outlives this component otherwise.
  const machineBoundRef = useRef(false);
  machineBoundRef.current = machineBound;
  // One stable function identity for this component's whole life, so the
  // unmount cleanup can tell its own resolver from the other surface's.
  const resolverRef = useRef<() => boolean>();
  if (!resolverRef.current) resolverRef.current = () => machineBoundRef.current;
  setWebMachineBindingResolver(resolverRef.current);
  useEffect(() => {
    const installed = resolverRef.current!;
    return () => clearWebMachineBindingResolver(installed);
  }, []);
  const webMachineSectionsHidden = isWebClientMode() && !machineBound;
  // Standalone Settings, opened from the new-project screen. Installed during
  // render like the web resolver, because the manifest answers
  // `isSettingAvailable` mid-render. Only the standalone page installs one, and
  // its unmount clears only its own: the project page's unmount can land in
  // the same commit as the standalone page's first render.
  const standaloneResolverRef = useRef<() => boolean>(() => true);
  if (standalone) setStandaloneSettingsResolver(standaloneResolverRef.current);
  useEffect(() => {
    if (!standalone) return undefined;
    const installed = standaloneResolverRef.current;
    return () => clearStandaloneSettingsResolver(installed);
  }, [standalone]);
  // Tabs the web client cannot serve still resolve — a deeplink or palette
  // entry naming one should land somewhere real rather than on an empty page,
  // so it falls through to the first tab this renderer does serve.
  // ADE Cloud's settings exist only with access (`isSettingAvailable`), so a
  // tab of only those is in the list once the yes arrives, never before.
  const cloudEnabled = useAdeCloudEnabled();
  const tabs = useMemo(
    () => {
      const all = availableSettingsTabs();
      // With no project open its pages have nothing to show.
      return standalone ? all.filter((tab) => STANDALONE_TAB_IDS.has(tab.id) && !isProjectSettingsTab(tab.id)) : all;
    },
    // `machineBound` and `cloudEnabled` are read by the manifest's resolvers,
    // not here: the list has to be recomputed when they change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [machineBound, standalone, cloudEnabled],
  );
  // Explicit, so reordering the sidebar cannot move where Settings opens.
  const defaultTab = tabs.some((tab) => tab.id === DEFAULT_SETTINGS_TAB)
    ? DEFAULT_SETTINGS_TAB
    : tabs[0]?.id ?? DEFAULT_SETTINGS_TAB;
  // A `#hash` names one specific setting, so it is strictly more precise than
  // the `?tab=` next to it. When the two disagree — an older link that still
  // says `?tab=general#github-connection` after GitHub moved to Integrations —
  // follow the hash, which is the tab that actually contains the card we were
  // asked to show. Without this the URL lands on the named tab and the scroll
  // effect below silently no-ops, which is exactly how the GitHub App banner
  // used to dump people on General.
  const hashEntryTab = useMemo(() => {
    if (!location.hash) return null;
    return resolveSettingsHash(decodeSettingsHash(location.hash))?.tab ?? null;
  }, [location.hash]);
  const requestedTab = hashEntryTab ?? resolveSettingsTab(tabParam);
  const resolvedTab = requestedTab && tabs.some((tab) => tab.id === requestedTab)
    ? requestedTab
    : requestedTab
      ? defaultTab
      : null;

  const [section, setSection] = useState<SettingsTabId>(resolvedTab ?? defaultTab);
  // The machine the open page is about. Providers and Machines follow
  // `?machine=`; This computer's own pages (General, Appearance, Browser,
  // Apple devices, Advanced) are always This computer, whatever it says.
  const thisMachine = machines.find((machine) => machine.machineId === THIS_MACHINE_ID) ?? null;
  const pageMachine: ProjectMachine | null = isThisComputerOnlyTab(section)
    ? (thisMachine ?? selectedMachine)
    : selectedMachine;
  const contentRef = useRef<HTMLDivElement | null>(null);
  const openProvider = searchParams.get("provider")?.trim() || providerIdFromHash(location.hash);

  // Follow ?tab= when it changes underneath us (deeplinks, palette, tours).
  useEffect(() => {
    if (!active) return;
    if (resolvedTab && resolvedTab !== section) setSection(resolvedTab);
  }, [active, resolvedTab, section]);

  // Rewrite a legacy ?tab= to its canonical id, so the URL a user copies out
  // of the address bar is the one we would have generated.
  useEffect(() => {
    if (!active) return;
    if (!tabParam || !resolvedTab || tabParam === resolvedTab) return;
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set("tab", resolvedTab);
    // A legacy tab that was one integration's page (`?tab=github`,
    // `?tab=mcp`) opens that page, unless the link already names one.
    const legacyIntegration = tabParam.trim().toLowerCase().replace(/^mcp-servers$/, "mcp");
    if (resolvedTab === "integrations" && !location.hash && !nextParams.has("integration")
      && (legacyIntegration === "mcp" || isIntegrationId(legacyIntegration))) {
      nextParams.set("integration", legacyIntegration);
    }
    // A legacy tab that was one card's page (`?tab=archive`) lands on that
    // card on its new page, unless the link already names a card.
    const legacyAnchor = location.hash ? null : legacyTabAnchor(tabParam);
    // Navigate rather than setSearchParams: the latter drops the hash, which
    // would throw away the very anchor that selected this tab and leave the
    // scroll effect below with nothing to scroll to.
    navigate(
      { pathname: location.pathname, search: `?${nextParams.toString()}`, hash: legacyAnchor ? `#${legacyAnchor}` : location.hash },
      { replace: true },
    );
  }, [active, location.hash, location.pathname, navigate, resolvedTab, searchParams, tabParam]);

  // ADE Cloud was an Integrations page (`?integration=cloud`); it is its own tab now. Kept for old links from outside the app.
  useEffect(() => {
    if (!active) return;
    if (searchParams.get("integration")?.trim().toLowerCase() !== "cloud") return;
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set("tab", "ade-cloud");
    nextParams.delete("integration");
    navigate({ pathname: location.pathname, search: `?${nextParams.toString()}`, hash: location.hash }, { replace: true });
  }, [active, location.hash, location.pathname, navigate, searchParams]);

  // `?integration=github|linear|jira|cli` with no tab predates the manifest.
  // GitHub, Linear and Jira are the Integrations tab's own sub-pages now, so
  // their links only gain the tab; the CLI moved to its own setting.
  useEffect(() => {
    if (!active || tabParam) return;
    const integration = searchParams.get("integration")?.trim().toLowerCase() ?? "";
    if (isIntegrationId(integration)) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.set("tab", "integrations");
      navigate({ pathname: location.pathname, search: `?${nextParams.toString()}`, hash: location.hash }, { replace: true });
      return;
    }
    if (integration !== "cli") return;
    const entry = resolveSettingsHash("ade-cli");
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set("tab", entry?.tab ?? "integrations");
    nextParams.delete("integration");
    navigate(
      {
        pathname: location.pathname,
        search: `?${nextParams.toString()}`,
        hash: entry ? `#${entry.anchor}` : "",
      },
      { replace: true },
    );
  }, [active, location.hash, location.pathname, navigate, searchParams, tabParam]);

  // `machineId`: a machine for Providers or Machines; null clears it (the
  // sidebar opens both on every computer);
  // undefined keeps whatever the URL has.
  const navigateToTab = useCallback((next: SettingsTabId, hash?: string, machineId?: string | null, page?: ProviderPageLink) => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set("tab", next);
    // A provider's page belongs to the link that opened it.
    for (const name of PROVIDER_PAGE_PARAMS) nextParams.delete(name);
    if (page?.provider) nextParams.set("provider", page.provider);
    if (page?.from) nextParams.set("from", page.from);
    if (page?.addAccount) nextParams.set("add", "1");
    // So does one integration's page; a setting on one opens it by its hash.
    nextParams.delete("integration");
    nextParams.delete("mcpServer");
    // The machine travels with Machines pages only. Account and Project pages
    // have no machine, and a stale one in the URL would mislead the next link.
    // Appearance describes this computer's own screen, so it never carries one.
    const targetMachine = isMachineSelectableSettingsTab(next)
      ? (machineId === undefined ? nextParams.get("machine") : machineId)
      : null;
    // On Machines and Providers, This computer's own page needs its id;
    // elsewhere it is the default and stays out of the URL.
    // ADE Cloud is a place of Providers only, not a machine of any other page.
    if (targetMachine === ADE_CLOUD_PLACE_ID && next !== "agents") nextParams.delete("machine");
    else if (targetMachine && (next === "machines" || next === "agents" || targetMachine !== THIS_MACHINE_ID)) nextParams.set("machine", targetMachine);
    else nextParams.delete("machine");
    React.startTransition(() => {
      setSection(next);
      navigate(
        { pathname: location.pathname, search: `?${nextParams.toString()}`, hash: hash ? `#${hash}` : "" },
        { replace: true },
      );
    });
  }, [location.pathname, navigate, searchParams]);

  // Scroll a hash target into view once its tab is mounted. Resolving through
  // the manifest means a hash whose anchor has since moved still lands.
  useEffect(() => {
    if (!active || !location.hash) return;
    const entry = resolveSettingsHash(decodeSettingsHash(location.hash));
    if (!entry || entry.tab !== section) return;
    // A provider's page is the whole view: it opens at the top (the effect
    // below), not scrolled to its own anchor under the title.
    if (openProvider && entry.anchor === `ai-provider-${openProvider}`) return;
    let flashTimer: ReturnType<typeof setTimeout> | null = null;
    let observer: MutationObserver | null = null;
    let giveUpTimer: ReturnType<typeof setTimeout> | null = null;
    const stopWaiting = () => {
      observer?.disconnect();
      observer = null;
      if (giveUpTimer) clearTimeout(giveUpTimer);
      giveUpTimer = null;
    };
    const land = (card: HTMLElement) => {
      card.scrollIntoView({ block: "start", behavior: "smooth" });
      // Scrolling to a card is not the same as pointing at it. On a page of
      // near-identical rows the user still has to find which one the search
      // meant, and on a short page nothing scrolls at all, so the result looks
      // like it did nothing. One flash answers both.
      card.classList.add("ade-settings-flash");
      flashTimer = setTimeout(() => card.classList.remove("ade-settings-flash"), 1_200);
    };
    const frame = window.requestAnimationFrame(() => {
      const card = document.getElementById(entry.anchor);
      if (card) {
        land(card);
        return;
      }
      // A card shown only after its data loads (the provider sign-ins) is not
      // there yet: wait a few seconds for it to appear.
      const root = contentRef.current;
      if (!root) return;
      observer = new MutationObserver(() => {
        const late = document.getElementById(entry.anchor);
        if (!late) return;
        stopWaiting();
        land(late);
      });
      observer.observe(root, { childList: true, subtree: true });
      giveUpTimer = setTimeout(stopWaiting, 5_000);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      stopWaiting();
      if (flashTimer) clearTimeout(flashTimer);
    };
  }, [active, section, location.hash, location.key, openProvider]);

  // A new tab, or a provider's page (on any machine or on ADE Cloud), opens at
  // the top, not wherever the last view was scrolled — unless the URL hash
  // targets a specific section on this tab (which scrolls directly there).
  useEffect(() => {
    const hashEntry = location.hash ? resolveSettingsHash(decodeSettingsHash(location.hash)) : null;
    if (hashEntry && hashEntry.tab === section) return;
    contentRef.current?.scrollTo({ top: 0 });
  }, [section, openProvider, location.hash]);

  // Providers with no machine is about every computer; `?machine=` is one
  // computer's own tools, and `?machine=ade-cloud` is ADE Cloud's. A machine
  // this window doesn't know is never shown as another one.
  const adeCloudPlace = section === "agents" && machinesEnabled && cloudEnabled && machineParam === ADE_CLOUD_PLACE_ID;
  const machineNamed = machineParam != null && machines.some((machine) => machine.machineId === machineParam);
  const oneMachine = machines.every((machine) => machine.isThisMachine);
  const providersPlace: ProvidersPlace = section !== "agents" || !machinesEnabled
    ? "only"
    : adeCloudPlace
      ? "ade-cloud"
      : oneMachine ? "only" : machineNamed ? "computer" : "everywhere";
  // The machines are still being read: the page waits for the one it names,
  // and for the first list, so "one computer" is never a guess.
  const machinePending = section === "agents" && machinesEnabled && !adeCloudPlace
    && ((oneMachine && !machinesListed)
      || (!machinesSettled && machineParam != null && machineParam !== ADE_CLOUD_PLACE_ID && !machineNamed));

  const hasProjectSidebar = useHasProjectSidebar();

  // The machine a page acts on, as the section components see it: the picked
  // machine for Providers and a machine's own page, This computer for its own
  // pages, and the machine that owns the open project (the tab's binding) for
  // a Project page. The rest (Account, Chat…) have none.
  const projectMachine = machines.find((machine) => machine.isActiveBinding) ?? null;
  const scopeMachine = isMachineSettingsTab(section) || isThisComputerOnlyTab(section)
    ? pageMachine
    : isProjectSettingsTab(section) ? projectMachine : null;
  const pageScope = useSettingsMachinePage(scopeMachine);
  // These pages name their machine themselves (Providers, a machine's page,
  // This computer's pages), so the remote banner stands down.
  const namesOwnMachine = isMachineSettingsTab(section) || isThisComputerOnlyTab(section);

  const activeTab = tabs.find((tab) => tab.id === section)
    ?? tabs.find((tab) => tab.id === defaultTab)
    ?? tabs[0];
  // A provider detail (or Harnesses) is a sub-view of the Providers tab. The
  // shell header owns the back affordance so it sits on the title row rather
  // than floating below it.
  // One machine's page on Machines is a sub-view too: Back returns to the list.
  const machineDetailOpen = section === "machines" && machineNamed;
  const subViewOpen = Boolean(openProvider)
    || searchParams.get("harnesses") === "1"
    || machineDetailOpen
    || providersPlace === "computer"
    || providersPlace === "ade-cloud";
  const closeSubView = () => {
    const next = new URLSearchParams(searchParams);
    for (const name of PROVIDER_PAGE_PARAMS) next.delete(name);
    if (section === "machines") next.delete("machine");
    // One computer's AI tools, and DAEX Cloud's, go back to what opened them:
    // that provider's page, the list of tools, or (a computer) its page.
    const from = searchParams.get("from");
    if ((providersPlace === "computer" || providersPlace === "ade-cloud") && openProvider && from === "provider") {
      next.set("provider", openProvider);
      next.delete("machine");
    } else if (providersPlace === "computer" && (!openProvider || from !== "tools")) {
      next.set("tab", "machines");
      setSection("machines");
    } else if (providersPlace === "ade-cloud" && !openProvider) {
      next.delete("machine");
    }
    const search = next.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : "", hash: "" }, { replace: true });
  };
  // Android and Apple devices name their machine in the title.
  // How the tab reaches a machine (`settingsTabPickerKind`).
  const titlePickerKind = settingsTabPickerKind(section);
  const titlePicker = (section === "android" || section === "apple") && machinesEnabled && !standalone
    && reachableMachines(machines, titlePickerKind).length > 1;
  // General and Machines list the machines this page already reads.
  const machinesValue = useMemo<SettingsMachinesValue>(() => ({
    machines,
    thisMachineName: thisMachineDeviceName,
    machineNames: settingsMachineNames(machines, thisMachineDeviceName),
    openMachine: (machineId, tab = "machines", page) => navigateToTab(tab, undefined, machineId, page),
    openTab: (tab, anchor) => {
      const resolved = resolveSettingsTab(tab);
      if (resolved) navigateToTab(resolved, anchor);
    },
  }), [machines, thisMachineDeviceName, navigateToTab]);
  const sidebar = (
    <SettingsSidebar
      tabs={tabs}
      // A computer's AI tools are part of that computer's page.
      activeTab={providersPlace === "computer" ? "machines" : section}
      standalone={standalone}
      hasProjectSidebar={hasProjectSidebar}
      onOpen={navigateToTab}
    />
  );
  // Pages of one family share a sidebar row; the title line switches between them.
  const family = activeTab.family ? tabs.filter((tab) => tab.family === activeTab.family) : [];
  const pageTitle = activeTab.family ?? activeTab.label;

  return (
    <div style={{ display: "flex", height: "100%", overflow: "hidden" }}>
      {hasProjectSidebar ? (
        // Inside a project the pages are listed in the project sidebar.
        <ProjectSidebarSlot active={active}>{sidebar}</ProjectSidebarSlot>
      ) : (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            width: 232,
            flexShrink: 0,
            background: "var(--shell-sidebar-bg)",
            borderRight: "1px solid var(--shell-sidebar-border)",
          }}
        >
          {sidebar}
        </div>
      )}

      <div ref={contentRef} style={{ flex: 1, overflow: "auto", background: COLORS.pageBg, padding: 24 }}>
        {/* The remote banner contrasts a remote machine against this desktop.
            A browser has no "this one", and every section already states its
            own scope, so web gets the per-section lines instead. */}
        {FLASH_STYLES}
        {/* Computer pages name their own machine below; the remote banner is
            for You and Project pages, which follow the tab's binding. Account-
            only pages follow no binding, so they get none; nor do pages whose
            settings mostly follow the account (Chat), where it would mislead. */}
        {isWebClientMode() || namesOwnMachine || isAccountOnlyTab(section) || isMostlyAccountTab(section)
          ? null
          : <RemoteSettingsBanner />}
        {webMachineSectionsHidden && tabHasMachineSettings(section) ? <WebNoMachineNotice /> : null}

        {/* Pages built on the centred settings column get a page wrapper of the
            same measure, so the title and search line up with the content. */}
        <div className={CENTERED_COLUMN_TABS.has(section) ? "ade-settings-page--column" : undefined}>
        <header className="ade-settings-page-header" style={{ marginBottom: 20 }} data-ph-unmask="">
          {/* One fixed title row on every page: back, title and what the page
              switches between share a 32px line, so the title sits at the same
              height whichever page is open. Its one-line description goes under it. */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 16,
              flexWrap: "wrap",
              rowGap: 8,
              minHeight: 32,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
              {/* Standalone Settings has no project to return to but the
                  new-project screen, so it carries its own Back. */}
              {standalone && onClose ? (
                <button
                  type="button"
                  aria-label="Back to new project"
                  onClick={onClose}
                  style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 28, height: 28, border: "none", background: "transparent", color: COLORS.textMuted, cursor: "pointer", flexShrink: 0, marginLeft: -6 }}
                >
                  <ArrowLeft size={18} weight="bold" />
                </button>
              ) : null}
              {subViewOpen ? (
                <button
                  type="button"
                  aria-label="Back"
                  onClick={closeSubView}
                  style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 28, height: 28, border: "none", background: "transparent", color: COLORS.textMuted, cursor: "pointer", flexShrink: 0, marginLeft: -6 }}
                >
                  <ArrowLeft size={18} weight="bold" />
                </button>
              ) : null}
              <h1
                style={{
                  margin: 0,
                  fontFamily: SANS_FONT,
                  fontSize: 20,
                  lineHeight: "32px",
                  fontWeight: 600,
                  letterSpacing: "-0.02em",
                  color: COLORS.textPrimary,
                  whiteSpace: "nowrap",
                }}
              >
                {providersPlace === "computer" && pageMachine
                  ? (
                    <>
                      {(openProvider ? settingsProviderLabel(openProvider) : null) ?? "AI tools"} on{" "}
                      <span data-ph-mask="">{pageMachine.isThisMachine ? "this computer" : machinesValue.machineNames.get(pageMachine.machineId) ?? pageMachine.machineName}</span>
                    </>
                  )
                  : providersPlace === "ade-cloud" ? `${activeTab.label} on ${BRAND.CLOUD_NAME}`
                    : titlePicker ? `${pageTitle} on` : pageTitle}
              </h1>
              {titlePicker ? (
                <span style={{ marginLeft: 8 }} data-ph-mask="">
                  <MachinePicker
                    variant="title"
                    kind={titlePickerKind}
                    machines={machines}
                    selectedId={pageMachine?.machineId ?? THIS_MACHINE_ID}
                    thisMachineName={thisMachineDeviceName}
                    onPick={(machineId) => navigateToTab(section, undefined, machineId)}
                  />
                </span>
              ) : null}
            </div>

            {family.length > 1 ? (
              <div className="kit-seg" data-case="sentence" role="group" aria-label={pageTitle}>
                {family.map((tab) => (
                  <button key={tab.id} type="button" aria-pressed={tab.id === section} onClick={() => navigateToTab(tab.id)}>
                    {tab.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          {/* No scope badge. The sidebar already files each page under where
              it saves; the description is the page's one hint. */}
          {activeTab.description ? (
            <p style={{ margin: "2px 0 0", fontFamily: SANS_FONT, fontSize: 12, color: COLORS.textMuted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {activeTab.description}
            </p>
          ) : null}
        </header>

        <SettingsMachinesContext.Provider value={machinesValue}>
        <div style={{ display: "flex", flexDirection: "column", gap: 32 }}>
          {pageScope ? (
            // Keyed by machine so nothing one machine loaded can linger into,
            // or be saved onto, the next machine's page.
            <SettingsMachineScopeProvider key={pageScope.machineId} scope={pageScope}>
              <ProvidersPlaceProvider place={providersPlace}>
                {machinePending ? null : (
                  <React.Suspense fallback={<div className="h-32 w-full animate-pulse rounded-lg bg-muted/20" />}>
                    <TabContent tab={section} machine={pageScope} standalone={standalone} />
                  </React.Suspense>
                )}
              </ProvidersPlaceProvider>
            </SettingsMachineScopeProvider>
          ) : (
            <React.Suspense fallback={<div className="h-32 w-full animate-pulse rounded-lg bg-muted/20" />}>
              <TabContent tab={section} machine={null} standalone={standalone} />
            </React.Suspense>
          )}
        </div>
        </SettingsMachinesContext.Provider>
        </div>
      </div>
    </div>
  );
}
