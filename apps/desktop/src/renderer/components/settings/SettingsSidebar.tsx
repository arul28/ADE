import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { Icon as PhosphorIcon } from "@phosphor-icons/react";
import {
  ArrowLeft,
  Bell,
  ChartBar,
  ChatCircle,
  ClockCounterClockwise,
  Cloud,
  Desktop,
  DeviceMobile,
  FolderSimple,
  GearSix,
  GitBranch,
  Globe,
  HardDrives,
  Keyboard,
  MagnifyingGlass,
  MapPin,
  Palette,
  Password,
  PuzzlePiece,
  ShareNetwork,
  Sparkle,
  UserCircle,
  UsersThree,
  Wrench,
  X,
} from "@phosphor-icons/react";
import { HelpMenu } from "../onboarding/HelpMenu";
import { settingsReturnRoute } from "../app/projectSidebar/settingsReturnRoute";
import { useAppStore } from "../../state/appStore";
import {
  SETTINGS_GROUPS,
  isMachineSettingsTab,
  searchSettingsEntries,
  settingsTabLabel,
  type SettingEntry,
  type SettingsTab,
  type SettingsTabId,
} from "./settingsManifest";
import { SettingsRowIcon, type SettingsTone } from "./primitives/SettingsRows";
import "./settingsSidebar.css";

const TAB_ICONS: Record<SettingsTabId, PhosphorIcon> = {
  general: GearSix,
  "ade-cloud": Cloud,
  "ade-mcp": ShareNetwork,
  account: UserCircle,
  stats: ChartBar,
  notifications: Bell,
  appearance: Palette,
  keyboard: Keyboard,
  chat: ChatCircle,
  agents: Sparkle,
  integrations: PuzzlePiece,
  passwords: Password,
  browser: Globe,
  projects: FolderSimple,
  location: MapPin,
  "lanes-git": GitBranch,
  sharing: UsersThree,
  deleted: ClockCounterClockwise,
  machines: Desktop,
  storage: HardDrives,
  apple: DeviceMobile,
  android: DeviceMobile,
  advanced: Wrench,
};

/** Each page's colour, from the tones settings rows already use, so a page is found by shape and colour. */
const TAB_TONES: Record<SettingsTabId, SettingsTone> = {
  general: "slate",
  "ade-cloud": "blue",
  "ade-mcp": "violet",
  account: "blue",
  stats: "orange",
  notifications: "red",
  appearance: "pink",
  keyboard: "slate",
  chat: "green",
  agents: "violet",
  integrations: "amber",
  passwords: "amber",
  browser: "teal",
  projects: "blue",
  location: "blue",
  "lanes-git": "green",
  sharing: "teal",
  deleted: "slate",
  machines: "blue",
  storage: "teal",
  apple: "slate",
  android: "green",
  advanced: "slate",
};

/** Tour targets kept stable across page moves. */
const TOUR_IDS: Partial<Record<SettingsTabId, string>> = {
  agents: "backgroundJobs",
  "lanes-git": "laneTemplates",
};

const MAX_RESULTS = 30;

/** Up and Down move through the rows; from the search box, Down enters them. */
function moveFocus(event: React.KeyboardEvent<HTMLElement>): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const stops = [...event.currentTarget.querySelectorAll<HTMLElement>("input, [data-settings-nav-row]")];
  const index = stops.indexOf(document.activeElement as HTMLElement);
  const next = stops[index + (event.key === "ArrowDown" ? 1 : -1)];
  if (index < 0 || !next) return;
  event.preventDefault();
  next.focus();
}

/**
 * The settings sidebar: the way back, a search over every setting, and the
 * pages. Typing swaps the pages for the settings that match.
 */
export function SettingsSidebar({
  tabs,
  activeTab,
  standalone,
  hasProjectSidebar,
  onOpen,
}: {
  tabs: readonly SettingsTab[];
  activeTab: SettingsTabId;
  /** Standalone Settings carries its own Back on the page. */
  standalone: boolean;
  /** The project sidebar's footer already has Help. */
  hasProjectSidebar: boolean;
  /** `machineId: null` opens the page on every computer. */
  onOpen: (tab: SettingsTabId, anchor?: string, machineId?: null) => void;
}) {
  const navigate = useNavigate();
  // The same key the project sidebar uses to remember where you were.
  const routeKey = useAppStore((s) => {
    if (s.projectBinding?.key) return s.projectBinding.key;
    return s.project?.rootPath ? `local:${s.project.rootPath}` : null;
  });
  const [query, setQuery] = useState("");
  const search = useDeferredValue(query).trim();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const searching = search.length > 0;
  // A link can open a page whose row is further down the list.
  useEffect(() => {
    navRef.current?.querySelector("[aria-current]")?.scrollIntoView?.({ block: "nearest" });
  }, [activeTab, searching]);
  // `tabs` changes when what this client can reach does (a project opens,
  // DAEX Cloud turns on), so results follow it.
  const results = useMemo(
    () => (search
      ? searchSettingsEntries(search).filter((entry) => tabs.some((tab) => tab.id === entry.tab)).slice(0, MAX_RESULTS)
      : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [search, tabs],
  );
  // Both of these pages open on every computer, whichever machine's page is open.
  const openEntry = (entry: SettingEntry) => onOpen(entry.tab, entry.anchor, entry.tab === "agents" || entry.tab === "machines" ? null : undefined);

  const activeFamily = tabs.find((tab) => tab.id === activeTab)?.family;
  // Pages of one family share a row, named by the family.
  const rows = tabs.filter((tab, index) => !tab.family || tabs.findIndex((other) => other.family === tab.family) === index);

  return (
    <div className="ade-settings-nav" onKeyDown={moveFocus}>
      <div className="ade-settings-nav-top">
        {standalone ? null : (
          <button
            type="button"
            className="ade-settings-nav-back"
            title="Back to where you were"
            onClick={() => navigate(settingsReturnRoute(routeKey))}
          >
            <ArrowLeft size={14} />
            Back
          </button>
        )}
        {hasProjectSidebar ? null : <HelpMenu className="ade-settings-nav-help" iconSize={14} />}
      </div>
      <label className="ade-settings-nav-search">
        <MagnifyingGlass size={14} aria-hidden />
        <input
          ref={inputRef}
          type="text"
          value={query}
          placeholder="Search settings"
          aria-label="Search settings"
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && query) {
              event.stopPropagation();
              setQuery("");
            }
            if (event.key === "Enter" && results[0]) openEntry(results[0]);
          }}
        />
        {query ? (
          <button type="button" aria-label="Clear search" onClick={() => { setQuery(""); inputRef.current?.focus(); }}>
            <X size={12} />
          </button>
        ) : null}
      </label>

      <nav ref={navRef} aria-label="Settings sections" data-ph-unmask="" className="ade-settings-nav-list">
        {search ? (
          results.length > 0 ? results.map((entry) => (
            <button
              key={entry.id}
              type="button"
              data-settings-nav-row=""
              className="ade-settings-nav-result"
              onClick={() => openEntry(entry)}
            >
              <span>{entry.label}</span>
              <small>{settingsTabLabel(entry.tab)}</small>
            </button>
          )) : <p className="ade-settings-nav-empty">No settings found</p>
        ) : SETTINGS_GROUPS.map((group) => {
          const groupRows = rows.filter((tab) => tab.group === group.id);
          // A group with nothing reachable in it is not drawn (the hosted web
          // client drops whole pages whose writes have nowhere to land).
          if (groupRows.length === 0) return null;
          return (
            <div key={group.id} className="ade-settings-nav-group" role="group" aria-label={group.label ?? undefined}>
              {group.label ? <h2>{group.label}</h2> : null}
              {groupRows.map((tab) => {
                const Icon = TAB_ICONS[tab.id];
                const selected = tab.id === activeTab || (tab.family != null && tab.family === activeFamily);
                return (
                  <button
                    key={tab.id}
                    type="button"
                    data-settings-nav-row=""
                    data-tour={`settings.${TOUR_IDS[tab.id] ?? tab.id}`}
                    aria-current={selected ? "page" : undefined}
                    className="ade-settings-nav-row"
                    // Providers and Your computers open on every computer.
                    onClick={() => onOpen(tab.id, undefined, isMachineSettingsTab(tab.id) ? null : undefined)}
                  >
                    <SettingsRowIcon icon={<Icon size={14} weight="bold" />} tone={TAB_TONES[tab.id]} />
                    <span>{tab.family ?? tab.label}</span>
                  </button>
                );
              })}
            </div>
          );
        })}
      </nav>
    </div>
  );
}
