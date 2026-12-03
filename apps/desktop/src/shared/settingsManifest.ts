/**
 * The settings registry — single source of truth for the settings page nav,
 * the Cmd-K palette, legacy route resolution, settings chips in a chat, and
 * `ade settings find`.
 *
 * Before this existed, each of those read from its own hand-maintained list
 * and they drifted. It lives in `shared/` so the CLI and the brain read the
 * same entries as the settings page. What the RENDERER can reach (web client,
 * platform, standalone settings) is decided in
 * `renderer/components/settings/settingsManifest.ts`, which re-exports this.
 *
 * Adding a setting here makes it navigable, searchable, and deep-linkable at
 * once. `settingsManifest.test.ts` asserts the anchors and aliases stay live.
 */

import { MCP_CATALOGUE } from "./mcpCatalogue";
import { PROVIDER_DISPLAY_NAME } from "./providers";

/**
 * The scope vocabulary lives in `shared/types/settingsScope.ts`.
 * `shared/accountSettingsScope.ts` decides which key a setting files under in
 * the account store and needs `SettingScope` to do it.
 */
import { SCOPE_COPY, type SettingScope, type SettingWebScope } from "./types/settingsScope";
import { BRAND } from "./brand";
import { brandSearchQueries } from "./brandSearch";
export type { SettingScope, SettingWebScope } from "./types/settingsScope";

export const SETTINGS_TAB_IDS = [
  // Settings opens here: you, this machine, ADE and its updates on every
  // machine, and anything that needs attention. Replaces Overview.
  "general",
  "account",
  "stats",
  // Lanes you shared with other accounts, lanes shared with you, and the
  // rights a new share starts from.
  "sharing",
  // Every project on the account and its copies on each computer.
  "projects",
  "chat",
  "agents",
  // GitHub, Linear, Jira and the MCP servers, on one page. It took in the
  // MCP servers tab; that id aliases here.
  "integrations",
  "marketplace",
  // ADE Cloud: the account's plan, hours, disk, cloud lanes and the sign-ins
  // they use. Its entries keep their `integrations.ade-cloud*` ids, so every
  // link made while it was an Integrations page still lands.
  "ade-cloud",
  "ade-mcp",
  "notifications",
  "appearance",
  "behaviour",
  "apple",
  // The Android SDK belongs to one machine, so the page follows `?machine=`.
  "android",
  "keyboard",
  // Passwords & Secrets: the account's logins, codes, passkeys and secrets
  // (a project's secrets too), read on this computer.
  "passwords",
  // Project → Lanes keeps the id `lanes-git` so every link ever shipped to it
  // still lands.
  "lanes-git",
  "project-agents",
  // Project → Deleted & Archived: what you deleted or archived, from every
  // computer at once (no copy picker), to bring back.
  "deleted",
  // Project → Disk space (was Storage & cleanup): the space and the cleanup
  // rules. `?tab=storage` was Health's id; it lands here.
  "storage",
  "location",
  // Every machine on one page; a machine opens the sections that work for it.
  "machines",
  // The background service, the ade command, reports and reset.
  "advanced",
] as const;

export type SettingsTabId = (typeof SETTINGS_TAB_IDS)[number];

/**
 * The sidebar, top to bottom:
 *
 *  - **General** on its own: Settings opens here.
 *  - **You**: the account and its usage.
 *  - **App**: how ADE behaves for you — chat, providers, MCP, notifications,
 *    and this computer's appearance and habits.
 *  - **Project**: the open project. Its pages always act on the machine that
 *    owns the project (the tab's binding), and are not shown with no project.
 *  - **System**: every machine on one page, and the advanced pages.
 *
 * Another machine is reached from Machines or the Providers picker, never by
 * a copy of every page per machine. The ids `overview` and `machines` predate
 * these labels and stay as they are.
 */
export type SettingsGroupId = "overview" | "account" | "app" | "project" | "machines";

export type SettingsTab = {
  id: SettingsTabId;
  label: string;
  /**
   * One line under the tab title. Optional, and deliberately absent on pages
   * whose own contents already say what they are — a caption that restates the
   * title is scaffolding, not information.
   */
  description?: string;
  /**
   * Which sidebar group this page sits in, and therefore where it saves.
   *
   * A page's group must agree with its entries' scopes. `settingsManifest.test`
   * asserts that, because a page filed under "This computer" whose settings
   * actually sync to the account is precisely the lie this overhaul exists to
   * remove.
   */
  group: SettingsGroupId;
};

export type SettingsGroup = {
  id: SettingsGroupId;
  /** Null means "use the repository's own name", resolved by the renderer. */
  label: string | null;
  /**
   * The scope this group's pages save at. No longer drawn as a badge — it
   * feeds `groupScopeHint`, the sidebar heading's hover line.
   */
  scope: SettingScope;
};

/**
 * Render order: broadest reach to narrowest.
 */
export const SETTINGS_GROUPS: readonly SettingsGroup[] = [
  // General is one row above the groups, with no heading of its own.
  { id: "overview", label: "General", scope: "machine" },
  { id: "account", label: "You", scope: "account" },
  { id: "app", label: "App", scope: "account" },
  { id: "project", label: "Project", scope: "account-repo" },
  { id: "machines", label: "System", scope: "machine" },
] as const;

/**
 * Pages about one machine that another machine can be picked for, with
 * `?machine=<id>`: Providers and Android devices (their pickers) and Machines
 * (a machine's own page).
 * Absent means This computer.
 */
export const MACHINE_SETTINGS_TAB_IDS: readonly SettingsTabId[] = ["agents", "android", "apple", "machines"];

export function isMachineSettingsTab(tab: SettingsTabId): boolean {
  return MACHINE_SETTINGS_TAB_IDS.includes(tab);
}

/**
 * The open project's pages. Each reads one copy of the project, picked on the
 * page (the tab's copy by default), and names the computer it is on. They
 * never follow the Settings machine picker.
 */
export const PROJECT_SETTINGS_TAB_IDS: readonly SettingsTabId[] = ["lanes-git", "project-agents", "deleted", "storage", "location", "integrations"];

export function isProjectSettingsTab(tab: SettingsTabId): boolean {
  return PROJECT_SETTINGS_TAB_IDS.includes(tab);
}

/**
 * Project pages that read every online copy of the project at once, in one
 * list (Deleted & Archived), so they pick no one copy and show no picker.
 */
export const EVERY_COPY_SETTINGS_TAB_IDS: readonly SettingsTabId[] = ["deleted"];

export function isEveryCopySettingsTab(tab: SettingsTabId): boolean {
  return EVERY_COPY_SETTINGS_TAB_IDS.includes(tab);
}

/**
 * Pages about This computer and only it: its screen (Appearance), its habits
 * (Behaviour), its simulators (Apple devices), its service (Advanced) and its
 * overview (General). Another machine's own settings are on its Machines page.
 */
export const THIS_COMPUTER_ONLY_TAB_IDS: readonly SettingsTabId[] = ["general", "appearance", "behaviour", "keyboard", "passwords", "advanced"];

export function isThisComputerOnlyTab(tab: SettingsTabId): boolean {
  return THIS_COMPUTER_ONLY_TAB_IDS.includes(tab);
}

/**
 * You pages that follow no machine at all: the account's own data, read
 * through this desktop's brain. They show no "settings for <remote>" banner.
 */
export const ACCOUNT_ONLY_TAB_IDS: readonly SettingsTabId[] = ["ade-mcp", "ade-cloud", "sharing", "projects"];

export function isAccountOnlyTab(tab: SettingsTabId): boolean {
  return ACCOUNT_ONLY_TAB_IDS.includes(tab);
}

/**
 * A page where most settings follow the account (Chat, Notifications), so a
 * "settings for <remote>" banner would claim the opposite of the truth. The
 * few machine cards on such a page name their own machine.
 */
export function isMostlyAccountTab(tab: SettingsTabId): boolean {
  let account = 0;
  let machine = 0;
  for (const entry of SETTINGS_ENTRIES) {
    if (entry.tab !== tab) continue;
    if (entry.scope === "account" || entry.scope === "account-repo") account += 1;
    else machine += 1;
  }
  return account > machine;
}

/** A page that follows the picked machine (`?machine=`): Providers and Machines. */
export function isMachineSelectableSettingsTab(tab: SettingsTabId): boolean {
  return isMachineSettingsTab(tab);
}

export const SETTINGS_TABS: readonly SettingsTab[] = [
  // ── General: where Settings opens ──────────────────────────────────────
  // No description: the page is you, this machine and ADE, at a glance.
  { id: "general", label: "General", group: "overview" },

  // ── You ─────────────────────────────────────────────────────────────────
  // No description: the page opens on your name and email.
  { id: "account", label: "Account", group: "account" },
  { id: "stats", label: "Usage", description: "Spend and pacing across your providers and machines.", group: "account" },
  { id: "sharing", label: "Sharing", description: "Lanes you share with other people, and lanes they share with you.", group: "account" },
  { id: "projects", label: "Projects", description: "Every project on your account, and its copy on each computer.", group: "account" },

  // ── App ─────────────────────────────────────────────────────────────────
  { id: "chat", label: "Chat", description: "How the chat transcript reads, and what the composer does.", group: "app" },
  // No description. The page is a list of named providers with their status,
  // under one picker for the machine they run on.
  { id: "agents", label: "Providers", group: "app" },
  // GitHub, Linear, Jira, connected apps (Composio), This Mac apps, and custom
  // connectors on one unified page.
  { id: "integrations", label: "Integrations", description: `Connect apps and services your ${BRAND.NAME} chats, bots, and devices use.`, group: "app" },
  { id: "marketplace", label: "Marketplace", description: "Browse Git catalogs and manage skills, prompts, themes, and custom providers on this computer.", group: "app" },
  // Shown only to an account ADE Cloud lets in: every entry on it is an ADE
  // Cloud entry, and those exist only with access (`isSettingAvailable`).
  { id: "ade-cloud", label: `${BRAND.CLOUD_NAME}`, description: "Your plan and what it has left, cloud computers and lanes, the sizes, and the sign-ins your cloud computers use.", group: "app" },
  // One MCP server for the account: one URL reaches every computer you
  // include. The id stays `ade-mcp`, so links from when it was a Computer page
  // still land here.
  { id: "ade-mcp", label: `${BRAND.NAME} MCP`, description: `Let AI apps like claude.ai, ChatGPT and Cursor use ${BRAND.NAME} on your computers.`, group: "app" },
  { id: "notifications", label: "Notifications", description: `What ${BRAND.NAME} tells you about running work, and where.`, group: "app" },
  // Appearance is per computer: each screen has its own theme, fonts and
  // terminal, and none of it follows the account.
  { id: "appearance", label: "Appearance", description: `How ${BRAND.NAME} looks on this computer: theme, fonts and terminal.`, group: "app" },
  { id: "behaviour", label: "Behaviour", description: `Sleep, screen capture, links, and the ${BRAND.NAME} browser on this computer.`, group: "app" },
  // Apple devices is per computer: each Mac has its own simulators and its own
  // network. Values are filed under this device's account scope so the brain
  // on this computer can read the remote streaming cap (see accountSettingsSync).
  { id: "apple", label: "Apple devices", description: "Xcode, simulators, runtimes and their disk space on each Mac, plus simulator display and recordings.", group: "app" },
  // Android devices follows the picked machine: each machine has its own SDK.
  { id: "android", label: "Android devices", description: "The Android SDK, emulator display, recording overlays, and remote streaming, on each machine.", group: "app" },
  // Keys are read by the window you type into, and each computer has its own
  // keyboard and OS shortcuts, so the page is per computer.
  { id: "keyboard", label: "Keyboard", description: "Shortcuts and Quick slots on this computer.", group: "app" },
  // The account's vault, synced to every computer, read on this one (where
  // "this computer only" secrets also show).
  { id: "passwords", label: "Passwords & Secrets", description: "Logins, codes, passkeys and API keys, on every computer you sign in to. Agents use them but never see them.", group: "app" },

  // ── Project: the open project, on the machine that owns it ──────────────
  { id: "lanes-git", label: "Lanes", description: "How new lanes start, and every lane in this project.", group: "project" },
  { id: "project-agents", label: "Agents", description: "What agents keep about this project and what they may spend: PR chat transcripts and the spend cap.", group: "project" },
  { id: "deleted", label: "Deleted & Archived", description: "Lanes and chats you deleted or archived, on every computer.", group: "project" },
  { id: "storage", label: "Disk space", description: `The space this project takes, and what ${BRAND.NAME} cleans up on its own.`, group: "project" },
  { id: "location", label: "Location", description: "Where this project lives, and anything that needs fixing there.", group: "project" },

  // ── System ──────────────────────────────────────────────────────────────
  // No description: the page is the machines themselves.
  { id: "machines", label: "Machines", group: "machines" },
  { id: "advanced", label: "Advanced", description: "The background service, the ade command, reports and reset.", group: "machines" },
] as const;

/**
 * One sentence saying what a group's placement means, shown on hover.
 *
 * The group name alone says where a setting lives but not what that costs or
 * buys, and "This computer" is exactly the label a user reads as a warning when
 * it is meant as a fact.
 *
 * The wording is not written here. It is `SCOPE_COPY`, looked up through the
 * group's own scope — three hand-written copies of this sentence had already
 * drifted into disagreeing about what "repo" means.
 */
export function groupScopeHint(group: SettingsGroupId): string {
  const scope = SETTINGS_GROUPS.find((entry) => entry.id === group)?.scope ?? "account";
  const copy = SCOPE_COPY[scope];
  return `Stored in: ${copy.storedIn}. Affects: ${copy.affects}`;
}

/**
 * Where Settings opens, and where an unrecognised `?tab=` lands.
 *
 * Named rather than positional. It used to be `tabs[0]`, so reordering the
 * sidebar silently moved the default landing page — the kind of change that is
 * invisible in review and obvious to a user who opens Settings every day.
 */
export const DEFAULT_SETTINGS_TAB: SettingsTabId = "general";

/**
 * Where `/account` lands inside a project. The standalone account page is
 * kept for surfaces with no project (welcome, projectless chats).
 */
export const ACCOUNT_SETTINGS_ROUTE = "/settings?tab=account";

export type SettingEntry = {
  /** Stable dotted id, `<tab>.<slug>`. Used by tests and telemetry, not URLs. */
  id: string;
  /** Human label — what the palette shows and what the card is titled. */
  label: string;
  /** Extra search terms. The label is always matched; don't repeat its words. */
  keywords: string[];
  tab: SettingsTabId;
  /** DOM id of the card, so `?tab=<tab>#<anchor>` lands on it. */
  anchor: string;
  scope: SettingScope;
  /** How the setting behaves in the hosted web client. */
  web: SettingWebScope;
  /** Group heading the card sits under, within its tab. */
  group: string;
  /**
   * Only the hosted web client renders this card. The desktop reaches the same
   * controls another way (provider accounts live on each provider's page), so
   * its nav, search and palette must not offer an anchor it never draws.
   */
  webOnly?: true;
  /** Only macOS has this capability; elsewhere nav, search and the palette never offer it. */
  macOnly?: true;
};

/** A catalogue tile's anchor on the Integrations home: `#add-mcp-<entry id>`. */
const MCP_CATALOGUE_ANCHOR_PREFIX = "add-mcp-";

export function mcpCatalogueAnchor(entryId: string): string {
  return `${MCP_CATALOGUE_ANCHOR_PREFIX}${entryId}`;
}

/** The settings entry of a catalogue quick setup: `ade://settings/integrations.mcp-<id>`. */
export function mcpCatalogueSettingsEntryId(entryId: string): string {
  return `integrations.mcp-${entryId}`;
}

/** The catalogue entry id an anchor or hash names, or null. */
export function mcpCatalogueIdFromAnchor(anchorOrHash: string): string | null {
  const anchor = anchorOrHash.replace(/^#/, "");
  return anchor.startsWith(MCP_CATALOGUE_ANCHOR_PREFIX) ? anchor.slice(MCP_CATALOGUE_ANCHOR_PREFIX.length) || null : null;
}

/**
 * Every setting ADE exposes. Order within a tab is the render order.
 */
export const SETTINGS_ENTRIES: readonly SettingEntry[] = [
  {
    id: "marketplace.library",
    label: "Marketplace",
    keywords: ["skills", "prompts", "themes", "catalog", "git", "install", "library", "custom providers", "harnesses"],
    tab: "marketplace",
    anchor: "marketplace-library",
    scope: "machine",
    web: "hidden",
    group: "Marketplace",
  },
  // ── Account ──────────────────────────────────────────────────────────────
  {
    id: "account.profile",
    label: "Account",
    keywords: ["profile", "sign in", "sign out", "log out", "email", "avatar", "macs", "computers", "identity"],
    tab: "account",
    anchor: "account-profile",
    scope: "account",
    web: "account",
    group: "Account",
  },
  // Desktop only: a browser can't read a computer's Tailscale or change its relay.
  {
    id: "account.privateNetwork",
    label: "Connections",
    keywords: ["tailscale", "tailnet", "magicdns", "https", "certificates", "relay", "ade relay", "turn off relay", "private", "network", "routes", "connection"],
    tab: "account",
    anchor: "account-private-network",
    scope: "account",
    web: "hidden",
    group: "Account",
  },
  {
    id: "account.computers",
    label: "Your computers",
    keywords: ["computers", "machines", "macs", "reconnect", "this computer", "account directory"],
    tab: "account",
    anchor: "account-computers",
    scope: "account",
    web: "account",
    group: "Account",
  },

  // ── Sharing ──────────────────────────────────────────────────────────────
  // Desktop only: the owner's share actions are user-only runtime actions the
  // web client has no channel for.
  {
    id: "sharing.by-me",
    label: "Lanes you shared",
    keywords: ["share", "sharing", "guest", "invite", "revoke", "remove access", "stop sharing", "collaborate", "access", "people with access", "shared by me"],
    tab: "sharing",
    anchor: "sharing-by-me",
    scope: "account",
    web: "hidden",
    group: "Sharing",
  },
  {
    id: "sharing.with-me",
    label: "Lanes shared with you",
    keywords: ["share", "sharing", "guest", "leave", "invited", "accept", "decline", "shared with me"],
    tab: "sharing",
    anchor: "sharing-with-me",
    scope: "account",
    web: "hidden",
    group: "Sharing",
  },
  {
    id: "sharing.defaults",
    label: "Default access",
    keywords: ["share", "sharing", "rights", "default rights", "preset", "default", "watch", "comment", "suggest", "collaborate"],
    tab: "sharing",
    anchor: "sharing-defaults",
    scope: "account",
    web: "hidden",
    group: "Sharing",
  },

  // ── Projects ─────────────────────────────────────────────────────────────
  // The account's list; each copy's size is read from its own machine.
  {
    id: "projects.list",
    label: "Your projects",
    keywords: ["projects", "repositories", "repos", "copies", "computers", "folders", "where", "disk", "size", "space", "remove", "main copy", "last used"],
    tab: "projects",
    anchor: "projects-list",
    scope: "account",
    web: "account",
    group: "Projects",
  },

  // ── Connected apps (Composio + unified catalogue) ────────────────────────
  {
    id: "integrations.apps",
    label: "Connect apps",
    keywords: [
      "apps", "composio", "gmail", "google", "calendar", "drive", "slack", "discord",
      "instagram", "linkedin", "youtube", "outlook", "microsoft", "zoom", "hubspot",
      "salesforce", "trello", "messages", "contacts", "notes", "reminders", "mail", "location",
      "permissions", "read", "write", "delete", "where", "connector",
    ],
    tab: "integrations",
    anchor: "connect-apps",
    scope: "account",
    web: "account",
    group: "Apps",
  },

  // ── MCP servers ──────────────────────────────────────────────────────────
  // Hidden on the hosted web client: a browser has no account-settings or
  // vault bridge, and the checks and the import read files on a computer.
  {
    id: "mcp.servers",
    label: "MCP servers",
    keywords: ["mcp", "model context protocol", "tools", "server", "stdio", "http", "sse", "context7", "registry", "header", "env", "secret", "token"],
    tab: "integrations",
    anchor: "mcp-servers",
    scope: "account",
    web: "hidden",
    group: "In your account",
  },
  {
    id: "mcp.found",
    label: "Import MCP servers from this computer",
    keywords: ["mcp", "import", "claude", "codex", "cursor", "opencode", "droid", "found", "config", "mcp.json", "config.toml"],
    tab: "integrations",
    anchor: "mcp-found",
    scope: "account",
    web: "hidden",
    group: "Found on this computer",
  },
  // One per quick setup on the Integrations home, so "posthog" finds PostHog.
  // Its tile carries the anchor; landing on it opens the server's add dialog
  // (or its row, once added). GitHub, Linear and Jira are their own entries.
  // Named only by brand: "mcp server" in 70 labels would bury MCP servers
  // itself in `ade settings find`.
  ...MCP_CATALOGUE.filter((entry) => !entry.native).map((entry): SettingEntry => ({
    id: mcpCatalogueSettingsEntryId(entry.id),
    label: entry.name,
    keywords: [entry.publisher],
    tab: "integrations",
    anchor: mcpCatalogueAnchor(entry.id),
    scope: "account",
    web: "hidden",
    group: "MCP servers",
  })),

  // ── General ──────────────────────────────────────────────────────────────
  // Settings opens here. Its cards read this computer over plain IPC and the
  // open project through the tab's binding, which a browser has neither of.
  // The ids keep `overview.` and `general.`: deeplinks and telemetry hold them.
  {
    id: "overview.attention",
    label: "Needs attention",
    keywords: ["problems", "issues", "fix", "health", "doctor", "broken", "warnings", "errors", "check"],
    tab: "general",
    anchor: "needs-attention",
    scope: "machine",
    web: "hidden",
    group: "Overview",
  },
  {
    id: "overview.glance",
    label: "You and this machine",
    keywords: ["summary", "status", "version", "disk", "free space", "lanes", "usage", "sign in", "dashboard"],
    tab: "general",
    anchor: "at-a-glance",
    scope: "machine",
    web: "hidden",
    group: "Overview",
  },

  {
    id: "general.portable-settings",
    label: "Import settings and export settings",
    keywords: ["backup", "preferences", "file", "portable", "restore"],
    tab: "general",
    anchor: "portable-settings",
    scope: "machine",
    web: "browser",
    group: "General",
  },

  // ── General › ADE, and System → Advanced ─────────────────────────────────
  {
    id: "general.background-service",
    label: "Background service",
    keywords: ["background", "service", "brain", "stop", "quit", "agents", "login item", "daemon", "runtime"],
    tab: "advanced",
    anchor: "background-service",
    scope: "machine",
    // Stopping the service is a desktop action on this computer.
    web: "hidden",
    group: "Background service",
  },
  {
    id: "general.quit-confirmation",
    label: "Ask before quitting",
    keywords: ["quit", "close", "exit", "confirm", "background", "agents", "don't ask again"],
    tab: "advanced",
    anchor: "quit-confirmation",
    scope: "machine",
    // The question is asked by the desktop app when it quits.
    web: "hidden",
    group: "Background service",
  },
  {
    id: "storage.diagnostics",
    label: "Service status",
    keywords: ["diagnostics", "debug", "health", "troubleshoot", "slow", "failed", "memory", "repair", "restart", "brain", "service"],
    tab: "advanced",
    anchor: "diagnostics",
    scope: "machine",
    web: "hidden",
    group: "Background service",
  },
  {
    id: "general.about",
    label: `${BRAND.NAME} version`,
    keywords: ["version", "build", "license", "logs", "support", "about", "about ade", "update", "restart"],
    tab: "general",
    anchor: "about",
    scope: "machine",
    web: "hidden",
    group: "Version and updates",
  },
  {
    id: "general.update-track",
    label: "Update track",
    keywords: ["stable", "beta", "track", "channel", "prerelease", "switch", "builds"],
    tab: "general",
    anchor: "update-track",
    scope: "machine",
    // Switching installs a build on this computer.
    web: "hidden",
    group: "Version and updates",
  },
  {
    id: "general.auto-updates",
    label: "Automatic updates",
    keywords: ["update", "upgrade", "release", "channel", "version", "track", "stable", "beta", "update track"],
    tab: "general",
    anchor: "auto-updates",
    scope: "machine",
    web: "hidden",
    group: "Version and updates",
  },
  {
    id: "general.update-other-machines",
    label: "Updates on every machine",
    keywords: ["update", "upgrade", "version", "machines", "computers", "remote", "update all", "restart"],
    tab: "general",
    anchor: "update-other-machines",
    scope: "machine",
    // A browser cannot ask a machine to update itself.
    web: "hidden",
    group: "Version and updates",
  },
  {
    id: "general.ade-cli",
    label: `${BRAND.NAME} command line`,
    keywords: ["cli", "terminal", "install", "path", "shell"],
    tab: "advanced",
    anchor: "ade-cli",
    scope: "machine",
    web: "hidden",
    group: "Command line",
  },
  {
    id: "general.diagnostics-sharing",
    // Not plain "Diagnostics": `storage.diagnostics` already owns that label,
    // and two identically named search hits pointing at different tabs is a
    // coin flip for whoever is looking for the report button.
    label: `Send a report to ${BRAND.NAME}`,
    keywords: ["diagnostics", "crash", "report", "report issue", "error", "send", "support"],
    tab: "advanced",
    anchor: "diagnostics-sharing",
    scope: "machine",
    // The report is built on this machine by the desktop app; a browser cannot build one.
    web: "hidden",
    group: "Privacy",
  },
  {
    id: "advanced.database-copies",
    label: "Database copies",
    keywords: ["database", "backup", "copy", "snapshot", "restore", "go back", "downgrade", "previous version", "bak", "data"],
    tab: "advanced",
    anchor: "database-copies",
    scope: "machine",
    // Files on this computer, listed and deleted by the desktop app here.
    web: "hidden",
    group: "Database copies",
  },
  {
    id: "general.reset",
    label: `Reset or uninstall ${BRAND.NAME}`,
    keywords: ["reset", "uninstall", "remove", "wipe", "start over", "fresh install", "broken"],
    tab: "advanced",
    anchor: "reset-ade",
    scope: "machine",
    web: "hidden",
    group: "Reset",
  },

  // ── System → Machines ────────────────────────────────────────────────────
  {
    id: "machines.list",
    label: "Machines",
    keywords: ["computers", "machines", "remote", "status", "version", "track", "disk", "service", "online", "offline", "mac studio", "windows"],
    tab: "machines",
    anchor: "machines-list",
    scope: "machine",
    // A browser has no list of machines of its own to show.
    web: "hidden",
    group: "Machines",
  },

  // ── App → Behaviour ──────────────────────────────────────────────────────
  {
    id: "general.keep-awake",
    label: "Keep this computer awake",
    keywords: ["sleep", "awake", "lid", "idle", "power", "battery", "caffeinate", "pmset"],
    tab: "behaviour",
    anchor: "keep-awake",
    scope: "machine",
    // A browser holds no power lock and cannot read the machine's sleep
    // settings, so the write would resolve against nothing.
    web: "hidden",
    group: "Sleep",
  },
  {
    id: "behaviour.terminal-shell",
    label: "Default terminal shell",
    keywords: ["shell", "terminal", "zsh", "bash", "fish", "powershell", "pwsh", "cmd", "git bash", "default shell"],
    tab: "behaviour",
    anchor: "terminal-shell",
    scope: "machine",
    // Read and saved through the machine's runtime, which a hosted tab drives too.
    web: "machine",
    group: "Terminal",
  },
  {
    id: "general.capture-gesture",
    label: "Capture with a key gesture",
    keywords: ["screenshot", "capture", "screen", "gesture", "command", "ctrl", "window", "cto", "shortcut"],
    tab: "behaviour",
    anchor: "capture-gesture",
    scope: "machine",
    // A browser tab cannot watch the keyboard outside itself or read another
    // window's pixels, and the setting drives a native helper that only the
    // desktop main process can run.
    web: "hidden",
    group: "Screen capture",
  },
  {
    id: "general.link-open-mode",
    label: "Open links",
    keywords: ["browser", "external", "system browser", "in-app", "click", "url", "hyperlink"],
    tab: "behaviour",
    anchor: "link-open-mode",
    scope: "machine-repo",
    // The built-in browser is an Electron surface with a machine-local profile;
    // a hosted tab has neither, and its own browser already owns link handling.
    web: "hidden",
    group: "Links",
  },
  {
    id: "general.browser-agent-access",
    label: `Agents can use the ${BRAND.NAME} browser`,
    keywords: ["browser", "agent", "approve", "approval", "allow", "block", "lane", "chat", "permission", "consent", "signed in"],
    tab: "behaviour",
    anchor: "browser-agent-access",
    scope: "machine",
    // The ADE browser and its signed-in profile live in the desktop main
    // process; a hosted tab has neither.
    web: "hidden",
    group: `${BRAND.NAME} browser`,
  },
  {
    id: "general.browser-settings",
    label: "Tabs, downloads and search",
    // No "browser" here on purpose: the access entry already owns that word in
    // search, and a second match reordered the command palette's thread results.
    keywords: [
      "tabs", "tab limit", "downloads", "download folder", "save", "directory",
      "search engine", "address bar", "google", "duckduckgo", "bing", "kagi",
      "certificate", "https", "self-signed", "trusted",
    ],
    tab: "behaviour",
    anchor: "browser-settings",
    scope: "machine",
    web: "hidden",
    group: `${BRAND.NAME} browser`,
  },
  {
    id: "general.browser-auto-grant",
    label: "Agents and site permissions",
    keywords: ["camera", "microphone", "location", "geolocation", "permission", "auto", "approve"],
    tab: "behaviour",
    anchor: "browser-auto-grant",
    scope: "machine",
    web: "hidden",
    group: `${BRAND.NAME} browser`,
  },

  // ── Project → Location ───────────────────────────────────────────────────
  {
    id: "general.project-location",
    label: "Project location",
    keywords: ["move", "relocate", "drive", "disk", "external", "folder", "path", "space", "storage"],
    tab: "location",
    anchor: "project-location",
    scope: "machine",
    web: "hidden",
    group: "Location",
    // Moving needs macOS's copy and drive tools.
    macOnly: true,
  },

  {
    id: "storage.project-health",
    label: "Project checks",
    keywords: ["issues", "problems", "fix", "check", "moved", "paths", "doctor", "broken", "health", "dependencies", "venv", "trust", "git links"],
    tab: "location",
    anchor: "project-health",
    scope: "machine-repo",
    web: "hidden",
    group: "Checks",
  },

  // ── Appearance ───────────────────────────────────────────────────────────
  {
    id: "appearance.theme",
    label: "Theme",
    keywords: ["dark", "light", "dark mode", "light mode", "color", "accent", "import", "export", "vscode", "palette", "corners", "shadow", "backdrop", "scanlines", "serif", "monospace"],
    tab: "appearance",
    anchor: "theme",
    scope: "machine",
    web: "browser",
    group: "Theme",
  },
  {
    id: "appearance.background",
    label: "Background",
    keywords: ["wallpaper", "picture", "image", "photo", "scene", "shuffle", "gradient", "background"],
    tab: "appearance",
    anchor: "background",
    scope: "machine",
    web: "browser",
    group: "Background",
  },
  {
    id: "appearance.schedule",
    label: "Schedule",
    keywords: ["schedule", "time of day", "day", "night", "automatic", "dark at night", "light during the day", "switch"],
    tab: "appearance",
    anchor: "schedule",
    scope: "machine",
    web: "browser",
    group: "Background",
  },
  {
    id: "appearance.chat-font-size",
    label: "Chat font size",
    keywords: ["text size", "typography", "zoom", "bigger", "smaller"],
    tab: "chat",
    anchor: "chat-font-size",
    scope: "account",
    web: "browser",
    group: "Transcript",
  },
  {
    id: "appearance.transcript-density",
    label: "Transcript density",
    keywords: ["compact", "comfortable", "spacious", "spacing"],
    tab: "chat",
    anchor: "transcript-density",
    scope: "account",
    web: "browser",
    group: "Transcript",
  },
  {
    id: "appearance.chat-tint",
    label: "Runtime color",
    keywords: ["chat tint", "tint", "color", "colored mode", "runtime color"],
    tab: "chat",
    anchor: "chat-tint",
    scope: "account",
    web: "browser",
    group: "Transcript",
  },
  {
    id: "appearance.chat-corners",
    label: "Chat corners",
    keywords: ["radius", "rounded", "sharp", "soft", "geometry"],
    tab: "chat",
    anchor: "chat-corners",
    scope: "account",
    web: "browser",
    group: "Transcript",
  },
  {
    id: "appearance.code-block-copy",
    label: "Code block copy button",
    keywords: ["copy", "snippet", "float", "top", "bottom"],
    tab: "chat",
    anchor: "code-block-copy-position",
    scope: "account",
    web: "browser",
    group: "Transcript",
  },
  {
    id: "appearance.message-minimap",
    label: "Message minimap",
    keywords: ["minimap", "gutter", "tick", "jump", "navigate"],
    tab: "chat",
    anchor: "user-message-minimap",
    scope: "account",
    web: "browser",
    group: "Transcript",
  },
  {
    id: "appearance.drafts",
    label: "Drafts button",
    keywords: ["bookmark", "stash", "composer", "save prompt"],
    tab: "chat",
    anchor: "drafts-button",
    scope: "account",
    web: "browser",
    group: "Composer",
  },
  {
    id: "appearance.launch-prompt",
    label: "Copy prompts to clipboard",
    keywords: ["clipboard", "launch", "prompt", "new chat"],
    tab: "chat",
    anchor: "chat-launch-clipboard",
    scope: "account",
    web: "browser",
    group: "Composer",
  },
  {
    id: "chat.fast-mode",
    label: "Fast mode",
    keywords: ["fast", "speed", "ultra", "ultrafast", "priority", "service tier", "spend", "cost", "account"],
    tab: "chat",
    anchor: "fast-mode",
    // One row in the account store, so every computer signed into this account
    // gets the same answer. Off by default.
    scope: "account",
    // The hosted web client has no account-settings store, but its chat adapter
    // carries this one row over the sync host (`chat.*FastModeEnabled`), so the
    // switch works there too.
    web: "account",
    group: "Speed & spend",
  },
  {
    id: "chat.prompt-suggestions",
    label: "Next prompt suggestions",
    keywords: ["suggest", "suggestion", "next prompt", "autocomplete", "tab", "follow up", "placeholder", "composer", "codex"],
    tab: "chat",
    anchor: "prompt-suggestions-codex",
    // Follows the account per repository (an `ai.chat.*` row).
    scope: "account-repo",
    // The setting is the host's project configuration, which the hosted client cannot write.
    web: "hidden",
    group: "Composer",
  },
  {
    id: "keyboard.shortcuts",
    label: "Keyboard shortcuts",
    keywords: ["keyboard", "shortcut", "keybinding", "hotkey", "rebind", "chord", "key", "reset"],
    tab: "keyboard",
    anchor: "keyboard-shortcuts",
    // This computer's renderer storage (lib/keybindingStore.ts); the hosted client keeps its own in the browser.
    scope: "machine",
    web: "browser",
    group: "Shortcuts",
  },
  {
    id: "keyboard.quick-prompt",
    label: "Quick prompt",
    keywords: ["quick prompt", "global shortcut", "hotkey", "option space", "ctrl shift space", "floating", "new chat", "anywhere", "spotlight", "launcher"],
    tab: "keyboard",
    anchor: "quick-prompt",
    // A key for the whole computer, registered by this desktop's main process
    // and saved in its own state file. A browser tab cannot take a key outside itself.
    scope: "machine",
    web: "hidden",
    group: "Quick prompt",
  },
  {
    id: "keyboard.quick-slots",
    label: "Quick slots",
    keywords: ["keyboard", "shortcut", "chord", "slots", "leader", "one to nine", "composer", "actions"],
    tab: "keyboard",
    anchor: "quick-slots",
    // A renderer preference (localStorage), like the theme; it follows the browser profile.
    scope: "machine",
    web: "browser",
    group: "Quick slots",
  },
  {
    id: "keyboard.model-profiles",
    label: "Model profiles",
    keywords: ["model", "profile", "thinking", "effort", "quick slot", "preset", "composer"],
    tab: "keyboard",
    anchor: "model-profiles",
    scope: "machine",
    web: "browser",
    group: "Quick slots",
  },
  {
    id: "chat.smart-decisions",
    label: "Smart decisions (Jev)",
    keywords: ["jev", "opencode", "turn end", "question", "classifier", "bonus"],
    tab: "chat",
    anchor: "smart-decisions",
    // Follows the account per repository (an `ai.chat.*` row).
    scope: "account-repo",
    web: "hidden",
    group: "Agent behavior",
  },
  {
    id: "chat.smart-chat-status",
    label: "Waiting on you",
    keywords: ["jev", "needs you", "question", "waiting", "cli", "status line", "turn end"],
    tab: "chat",
    anchor: "smart-chat-status",
    // Follows the account per repository (an `ai.chat.*` row).
    scope: "account-repo",
    web: "hidden",
    group: "Agent behavior",
  },
  {
    id: "chat.smart-plain-terminals",
    label: "Also check plain terminals",
    keywords: ["jev", "terminal", "shell", "waiting", "prompt", "privacy"],
    tab: "chat",
    anchor: "smart-plain-terminals",
    // Follows the account per repository (an `ai.chat.*` row).
    scope: "account-repo",
    web: "hidden",
    group: "Agent behavior",
  },
  {
    id: "chat.smart-settle-nudge",
    label: "Settle finished chats",
    keywords: ["jev", "settle", "done", "finished", "idle"],
    tab: "chat",
    anchor: "smart-settle-nudge",
    // Follows the account per repository (an `ai.chat.*` row).
    scope: "account-repo",
    web: "hidden",
    group: "Agent behavior",
  },
  {
    id: "chat.model-hint",
    label: "Model and effort hint",
    keywords: ["jev", "model hint", "effort", "suggest", "model", "opencode", "composer"],
    tab: "chat",
    anchor: "model-hint",
    // Follows the account per repository (an `ai.chat.*` row).
    scope: "account-repo",
    web: "hidden",
    group: "Agent behavior",
  },
  {
    id: "chat.smart-palette",
    label: "⌘K suggestions",
    keywords: ["jev", "command palette", "cmd k", "suggested", "commands"],
    tab: "chat",
    anchor: "smart-palette",
    // Follows the account per repository (an `ai.chat.*` row).
    scope: "account-repo",
    web: "hidden",
    group: "Agent behavior",
  },
  {
    id: "chat.smart-lane-emoji",
    label: "Lane emoji",
    keywords: ["jev", "emoji", "lane", "icon"],
    tab: "chat",
    anchor: "smart-lane-emoji",
    // Follows the account per repository (an `ai.chat.*` row).
    scope: "account-repo",
    web: "hidden",
    group: "Agent behavior",
  },
  {
    id: "chat.jev-zen-credit",
    label: "Use my OpenCode Zen credit",
    keywords: ["jev", "opencode", "zen", "sign in", "credit", "balance"],
    tab: "chat",
    anchor: "jev-zen-credit",
    // Stays on this computer: it spends this computer's own Zen sign-in.
    scope: "machine-repo",
    web: "hidden",
    group: "Agent behavior",
  },
  {
    id: "chat.claude-mods",
    label: "Show what Claude mods draw",
    keywords: ["mods", "plugins", "claude code", "band", "status line", "pane", "toast"],
    tab: "chat",
    anchor: "claude-mods",
    // Follows the account per repository (an `ai.chat.*` row).
    scope: "account-repo",
    // The setting is the host's project configuration, which the hosted client cannot write.
    web: "hidden",
    group: "Agent behavior",
  },
  {
    id: "appearance.preview",
    label: "Chat preview",
    keywords: ["preview", "sample", "example", "what it looks like"],
    tab: "chat",
    anchor: "appearance-preview",
    scope: "account",
    web: "browser",
    group: "Preview",
  },
  {
    id: "appearance.interface-font",
    label: "Interface font",
    keywords: ["font", "typeface", "geist", "system", "sans", "typography"],
    tab: "appearance",
    anchor: "interface-font",
    scope: "machine",
    web: "browser",
    group: "Interface",
  },
  {
    id: "appearance.code-font",
    label: "Code font",
    keywords: ["font", "monospace", "mono", "code", "jetbrains", "geist mono"],
    tab: "appearance",
    anchor: "code-font",
    scope: "machine",
    web: "browser",
    group: "Interface",
  },
  {
    id: "appearance.reduce-motion",
    label: "Reduce motion",
    keywords: ["animation", "motion", "transitions", "accessibility"],
    tab: "appearance",
    anchor: "reduce-motion",
    scope: "machine",
    web: "browser",
    group: "Interface",
  },
  {
    id: "appearance.focus-grid-chats",
    label: "Focus grid chats per page",
    keywords: ["focus", "grid", "tiles", "columns", "layout", "work", "screen size"],
    tab: "appearance",
    anchor: "focus-grid-chats",
    scope: "machine",
    web: "browser",
    group: "Interface",
  },
  {
    id: "appearance.terminal",
    label: "Terminal text",
    keywords: ["terminal", "font", "monospace", "size", "line height", "scrollback", "shell"],
    tab: "appearance",
    anchor: "terminal-text",
    scope: "machine",
    web: "browser",
    group: "Terminal",
  },
  {
    id: "appearance.apple-realistic-body",
    label: "Realistic body",
    keywords: ["apple", "simulator", "ios", "3d", "body", "mesh", "apple.realisticBody"],
    tab: "apple",
    anchor: "apple-realistic-body",
    scope: "machine",
    web: "browser",
    group: "Apple Development",
  },
  {
    id: "appearance.apple-tap-rings",
    label: "Tap rings in recordings",
    keywords: ["apple", "simulator", "ios", "recording", "overlay", "tap", "apple.recordingOverlays.tapRings"],
    tab: "apple",
    anchor: "apple-tap-rings",
    scope: "machine",
    web: "browser",
    group: "Apple Development",
  },
  {
    id: "appearance.apple-typed-badges",
    label: "Typed text in recordings",
    keywords: ["apple", "simulator", "ios", "recording", "overlay", "badge", "keyboard", "apple.recordingOverlays.keyBadges"],
    tab: "apple",
    anchor: "apple-typed-badges",
    scope: "machine",
    web: "browser",
    group: "Apple Development",
  },
  {
    id: "apple.auto-record",
    label: "Record agent input",
    keywords: ["apple", "simulator", "ios", "recording", "auto", "proof", "agent", "apple.autoRecordAgentInput"],
    tab: "apple",
    anchor: "apple-auto-record",
    scope: "machine",
    web: "browser",
    group: "Apple Development",
  },
  {
    id: "appearance.apple-remote-bitrate",
    label: "Remote viewer bitrate cap",
    keywords: ["apple", "simulator", "ios", "stream", "bitrate", "kbit", "remote", "apple.remoteBitrateKbpsCap"],
    tab: "apple",
    anchor: "apple-remote-bitrate",
    scope: "machine",
    web: "browser",
    group: "Apple Development",
  },
  {
    id: "appearance.apple-recordings-warn",
    label: "Recordings storage warning",
    keywords: ["apple", "simulator", "ios", "recording", "storage", "disk", "warn", "apple.recordingsWarnBytes"],
    tab: "apple",
    anchor: "apple-recordings-warn",
    scope: "machine",
    web: "browser",
    group: "Apple Development",
  },
  {
    id: "apple.xcode",
    label: "Xcode",
    keywords: ["apple", "xcode", "version", "update", "xcode-select", "developer folder", "command line tools", "first launch"],
    tab: "apple",
    anchor: "apple-xcode",
    scope: "machine",
    web: "machine",
    group: "Apple Development",
  },
  {
    id: "apple.disk-space",
    label: "Simulator and Xcode disk space",
    keywords: ["apple", "disk", "space", "storage", "cleanup", "free", "simulator", "xcode", "gb"],
    tab: "apple",
    anchor: "apple-space",
    scope: "machine",
    web: "machine",
    group: "Apple Development",
  },
  {
    id: "apple.simulators",
    label: "Simulators",
    keywords: ["apple", "ios", "iphone", "ipad", "simulator", "simulators", "coresimulator", "delete", "leftover"],
    tab: "apple",
    anchor: "apple-simulators",
    scope: "machine",
    web: "machine",
    group: "Apple Development",
  },
  {
    id: "apple.runtimes",
    label: "Simulator runtimes",
    keywords: ["apple", "ios", "runtime", "runtimes", "simulator", "remove", "replaced"],
    tab: "apple",
    anchor: "apple-runtimes",
    scope: "machine",
    web: "machine",
    group: "Apple Development",
  },
  {
    id: "apple.build-data",
    label: "Xcode build data",
    keywords: ["apple", "xcode", "deriveddata", "derived data", "build", "cache", "cleanup", "delete"],
    tab: "apple",
    anchor: "apple-build-data",
    scope: "machine",
    web: "machine",
    group: "Apple Development",
  },
  {
    id: "android.sdk",
    label: "Android SDK",
    keywords: ["android", "emulator", "avd", "sdk", "install", "licence", "license", "android cli", "adb", "platform-tools", "system image"],
    tab: "android",
    anchor: "android-sdk",
    scope: "machine",
    // The web client gets Android in P2 (plan §6).
    web: "hidden",
    group: "Android devices",
  },
  {
    id: "android.emulators",
    label: "Emulators",
    keywords: ["android", "emulator", "emulators", "avd", "disk", "space", "delete", "storage"],
    tab: "android",
    anchor: "android-emulators",
    scope: "machine",
    web: "hidden",
    group: "Android devices",
  },
  {
    id: "android.realistic-body",
    label: "Realistic body",
    keywords: ["android", "emulator", "3d", "body", "bare screen", "android.realisticBody"],
    tab: "android",
    anchor: "android-realistic-body",
    scope: "machine",
    // How the Android pane draws the device in this window, like Apple's.
    web: "browser",
    group: "Android Development",
  },
  {
    id: "android.tap-rings",
    label: "Tap rings in recordings",
    keywords: ["android", "emulator", "recording", "overlay", "tap", "tapRings"],
    tab: "android",
    anchor: "android-tap-rings",
    scope: "machine",
    // Kept by the machine that runs the emulator, written through the runtime.
    web: "machine",
    group: "Recording overlays",
  },
  {
    id: "android.typed-badges",
    label: "Typed text in recordings",
    keywords: ["android", "emulator", "recording", "overlay", "badge", "keyboard", "keyBadges"],
    tab: "android",
    anchor: "android-typed-badges",
    scope: "machine",
    // Kept by the machine that runs the emulator, written through the runtime.
    web: "machine",
    group: "Recording overlays",
  },
  {
    id: "android.auto-record",
    label: "Record agent input",
    keywords: ["android", "emulator", "recording", "auto", "auto-record", "no-record", "proof", "agent", "autoRecordAgentInput"],
    tab: "android",
    anchor: "android-auto-record",
    scope: "machine",
    // Kept by the machine that runs the emulator, written through the runtime.
    web: "machine",
    group: "Automatic recording",
  },
  {
    id: "android.remote-bitrate",
    label: "Remote viewer bitrate cap",
    keywords: ["android", "emulator", "stream", "bitrate", "kbit", "remote", "remoteBitrateKbpsCap"],
    tab: "android",
    anchor: "android-remote-bitrate",
    scope: "machine",
    // Kept by the machine that runs the emulator, written through the runtime.
    web: "machine",
    group: "Remote streaming",
  },
  {
    id: "android.recordings-warn",
    label: "Recordings storage warning",
    keywords: ["android", "emulator", "recording", "storage", "disk", "warn", "recordingsWarnBytes"],
    tab: "android",
    anchor: "android-recordings-warn",
    scope: "machine",
    // Kept by the machine that runs the emulator, written through the runtime.
    web: "machine",
    group: "Recordings storage",
  },

  // ── Agents & Models ──────────────────────────────────────────────────────
  {
    id: "agents.providers",
    label: "AI connections",
    // Provider accounts and stored API keys are PANELS on each provider's page,
    // not pages of their own, so they own no anchor and cannot be entries here
    // (anchors are unique per entry). Their words live on the page that leads
    // to both, because before this "accounts" and "api keys" matched nothing in
    // ⌘K and the only way in was already knowing which provider to open.
    keywords: [
      "provider", "api key", "api keys", "keys", "byok", "stored key", "token", "openrouter",
      "anthropic", "openai", "claude", "codex", "auth", "model",
      "account", "accounts", "provider accounts", "second account", "another account",
      "multiple accounts", "instance", "switch account", "default account", "smart balance",
      "endpoint", "base url", "custom provider",
    ],
    tab: "agents",
    anchor: "ai-providers",
    scope: "machine",
    web: "hidden",
    group: "Connections",
  },
  // The web client hides every provider page (sign-in, keys and permissions
  // run on the machine itself), but the machine's Claude and Codex logins are
  // managed over sync, so the browser gets them as one card of its own.
  {
    id: "agents.accounts",
    label: "AI accounts",
    keywords: [
      "account", "accounts", "claude", "codex", "sign in", "login", "second account",
      "default account", "switch account", "smart balance",
    ],
    tab: "agents",
    anchor: "ai-accounts",
    scope: "machine",
    web: "machine",
    group: "Connections",
    webOnly: true,
  },
  // One entry per provider, so ⌘K, settings search, and deeplinks land on the
  // provider's own page rather than the top of the list. The keywords carry the
  // brand names a user actually types — "anthropic", "factory", "xai" — none of
  // which appear in the labels.
  {
    id: "agents.provider.claude",
    label: "Claude Code",
    keywords: ["anthropic", "claude", "provider", "sign in", "api key", "model", "permission", "account", "accounts", "instance"],
    tab: "agents",
    anchor: "ai-provider-claude",
    scope: "machine",
    web: "hidden",
    group: "Connections",
  },
  {
    id: "agents.provider.codex",
    label: "Codex CLI",
    keywords: ["openai", "chatgpt", "codex", "provider", "sign in", "api key", "model", "permission", "account", "accounts", "instance"],
    tab: "agents",
    anchor: "ai-provider-codex",
    scope: "machine",
    web: "hidden",
    group: "Connections",
  },
  {
    id: "agents.provider.cursor",
    label: "Cursor",
    keywords: ["cursor", "provider", "oauth", "sign in", "api key", "model", "permission"],
    tab: "agents",
    anchor: "ai-provider-cursor",
    scope: "machine",
    web: "hidden",
    group: "Connections",
  },
  {
    id: "agents.provider.droid",
    label: "Droid",
    keywords: ["factory", "droid", "provider", "sign in", "api key", "model", "permission"],
    tab: "agents",
    anchor: "ai-provider-droid",
    scope: "machine",
    web: "hidden",
    group: "Connections",
  },
  {
    id: "agents.provider.muse",
    label: PROVIDER_DISPLAY_NAME.muse,
    keywords: ["muse", "meta", "muse code", "spark", "provider", "sign in", "api key", "model", "permission"],
    tab: "agents",
    anchor: "ai-provider-muse",
    scope: "machine",
    web: "hidden",
    group: "Connections",
  },
  {
    id: "agents.provider.pi",
    label: "Pi",
    keywords: ["pi", "earendil", "provider", "sign in", "model", "permission"],
    tab: "agents",
    anchor: "ai-provider-pi",
    scope: "machine",
    web: "hidden",
    group: "Connections",
  },
  {
    id: "agents.provider.opencode",
    label: "OpenCode",
    keywords: [
      "opencode", "provider", "sign in", "api key", "model", "permission",
      // The vendors OpenCode is still the only route to. Qwen, Moonshot/Kimi,
      // xAI/Grok, and GitHub Copilot moved to their own entries below, where a
      // user typing the brand now lands on the provider's own page.
      "openrouter", "groq", "together", "deepseek", "mistral", "google", "gemini",
      "ollama", "lm studio",
    ],
    tab: "agents",
    anchor: "ai-provider-opencode",
    scope: "machine",
    web: "hidden",
    group: "Connections",
  },
  {
    id: "agents.provider.qwen",
    label: "Qwen Code",
    keywords: ["qwen", "alibaba", "qwen code", "acp", "provider", "sign in", "api key", "openai", "base url", "model", "permission"],
    tab: "agents",
    anchor: "ai-provider-qwen",
    scope: "machine",
    web: "hidden",
    group: "Connections",
  },
  {
    id: "agents.provider.kimi",
    label: "Kimi",
    keywords: ["kimi", "moonshot", "moonshotai", "kimi code", "acp", "provider", "sign in", "model", "permission"],
    tab: "agents",
    anchor: "ai-provider-kimi",
    scope: "machine",
    web: "hidden",
    group: "Connections",
  },
  {
    id: "agents.provider.grok",
    label: "Grok",
    keywords: ["grok", "xai", "x.ai", "acp", "provider", "sign in", "api key", "model", "permission"],
    tab: "agents",
    anchor: "ai-provider-grok",
    scope: "machine",
    web: "hidden",
    group: "Connections",
  },
  {
    id: "agents.provider.copilot",
    label: "GitHub Copilot",
    keywords: ["copilot", "github", "github copilot", "acp", "provider", "sign in", "model", "permission"],
    tab: "agents",
    anchor: "ai-provider-copilot",
    scope: "machine",
    web: "hidden",
    group: "Connections",
  },
  {
    id: "agents.provider.devin",
    label: "Devin",
    keywords: ["devin", "windsurf", "cognition", "acp", "provider", "sign in", "api key", "model"],
    tab: "agents",
    anchor: "ai-provider-devin",
    scope: "machine",
    web: "hidden",
    group: "Connections",
  },
  {
    id: "agents.provider.antigravity",
    label: "Antigravity",
    keywords: ["antigravity", "agy", "gemini", "google", "acp", "provider", "sign in", "api key", "model"],
    tab: "agents",
    anchor: "ai-provider-antigravity",
    scope: "machine",
    web: "hidden",
    group: "Connections",
  },
  {
    // The id and anchor keep the old word: they are storage and deeplinks, and
    // renaming them would break every saved link. Only the label is copy.
    id: "agents.harnesses",
    label: "Custom providers",
    // "harness"/"harnesses"/"preset" stay as keywords: older docs and
    // screenshots used them, and someone may still search for them.
    // "body"/"brain" were internal shorthand that leaked into the wizard copy
    // and have been removed from it; searching for them should not teach a
    // vocabulary the product no longer speaks.
    keywords: ["custom", "custom provider", "harness", "harnesses", "preset", "model", "account", "profile", "combination", "subagent", "launch", "logo"],
    tab: "agents",
    anchor: "ai-harnesses",
    scope: "account",
    // A custom setup names a provider account and a stored key, both of which
    // are machine-local facts the hosted client cannot read or write.
    web: "hidden",
    group: "Connections",
  },
  {
    id: "agents.scheduled-work",
    label: "Pause all scheduled work",
    keywords: ["background work", "jobs", "cron", "wakeup", "loop", "schedule", "pause"],
    tab: "notifications",
    anchor: "scheduled-work",
    // `.ade/local.yaml` of the project on the machine that runs its chats.
    scope: "machine-repo",
    web: "hidden",
    group: "Scheduled work",
  },
  {
    id: "agents.budget",
    label: "Spend cap",
    keywords: ["budget", "cost", "limit", "dollars", "spend", "cap", "block", "warn"],
    tab: "project-agents",
    anchor: "budget-cap",
    // The account's, per repository (`shared/spendCap.ts`); a folder with no
    // GitHub repository keeps this computer's cap.
    scope: "account-repo",
    web: "account",
    group: "Budget",
  },
  {
    id: "agents.dictation",
    label: "Voice input",
    keywords: ["dictation", "microphone", "speech", "whisper", "transcribe"],
    tab: "chat",
    anchor: "voice-input",
    scope: "account",
    web: "hidden",
    group: "Voice",
  },
  {
    id: "chat.continue-after-restart",
    label: "Continue chats after restarts",
    keywords: ["resume", "restart", "update", "crash", "reboot", "pick up", "continue", "auto resume"],
    tab: "chat",
    // The same anchor it had under Notifications › Scheduled work, so links
    // made then still land: a `#hash` names the card and wins over `?tab=`.
    anchor: "continue-after-restart",
    // `~/.ade/continue-after-restart.json`: one value per machine, read by
    // that machine's brain when it decides a resume.
    scope: "machine",
    web: "hidden",
    group: "Restarts",
  },
  {
    id: "chat.voice-conversations",
    label: "Voice conversations",
    keywords: ["voice", "talk", "speak", "realtime", "codex voice", "personality", "call", "conversation"],
    tab: "chat",
    anchor: "voice-conversations",
    scope: "account",
    web: "hidden",
    group: "Voice",
  },

  // ── Lanes, Deleted & Archived, Disk space, Agents ───────────────────────
  // Project → Lanes holds the lanes and how new ones start; Project → Deleted
  // & archived what can be brought back; Project → Disk space the space and
  // cleanups; Project → Agents what agents keep about the project. Entry ids keep their old namespaces (`storage.*`,
  // `archive.*`, `lanes-git.pr-chat-transcripts`): deeplinks and telemetry
  // hold them.
  {
    id: "lanes-git.lanes",
    label: "Your lanes",
    keywords: ["lanes", "stale", "merged", "done", "archive", "bulk", "clean up", "worktree", "dirty", "unpushed", "running"],
    tab: "lanes-git",
    anchor: "lane-list",
    scope: "machine-repo",
    web: "hidden",
    group: "Lanes",
  },
  {
    id: "storage.usage",
    label: "Storage",
    keywords: ["space", "size", "clean", "reclaim", "gb", "free", "disk", "storage", "usage", "clean up safely"],
    tab: "storage",
    anchor: "storage",
    scope: "machine-repo",
    web: "hidden",
    group: "Storage",
  },
  {
    id: "storage.chat-history",
    label: "Chat & terminal history",
    keywords: ["compress", "gzip", "transcripts", "old chats", "archived chats", "settled chats", "cold storage", "shrink", "db compression", "history size"],
    tab: "storage",
    anchor: "storage-chat-history",
    scope: "machine-repo",
    web: "hidden",
    group: "Storage",
  },
  {
    id: "storage.deleted-lane-chats",
    label: "Chats from deleted lanes",
    keywords: ["deleted chats", "leftover chats", "orphaned transcripts", "remove old chats", "where are my chats", "jsonl", "transcripts folder", "lost chats", "reminder"],
    tab: "storage",
    anchor: "storage-deleted-chats",
    scope: "machine-repo",
    web: "hidden",
    group: "Storage",
  },
  {
    id: "storage.provider-history",
    label: "Provider history on this machine",
    keywords: ["claude sessions", "codex sessions", ".claude", ".codex", "opencode", "droid", "cursor", "copilot", "grok", "session files", "cleanupPeriodDays", "provider storage", "agent history size"],
    tab: "storage",
    anchor: "storage-provider-history",
    scope: "machine-repo",
    web: "hidden",
    group: "Storage",
  },
  {
    id: "archive.items",
    label: "Archived lanes, chats, and shells",
    keywords: ["archive", "archived", "restore", "unarchive", "delete", "cleanup", "old", "lanes", "chats", "shells"],
    tab: "deleted",
    anchor: "archive",
    scope: "machine-repo",
    web: "machine",
    group: "Archive",
  },
  {
    id: "storage.recentlyDeleted",
    label: "Recently deleted",
    keywords: [
      "recently deleted chats", "deleted lanes", "restore lane", "saved work", "uncommitted",
      "deleted chats", "recently deleted", "recover chat", "restore chat", "undo delete", "undelete",
      "reopen chat", "trash", "bin", "recycle", "deleted", "lost chat", "chat history", "bring back",
    ],
    tab: "deleted",
    anchor: "recently-deleted",
    scope: "machine-repo",
    web: "machine",
    group: "Archive",
  },
  {
    id: "storage.cleanups",
    label: "Cleanup history",
    keywords: ["cleanup", "freed", "maintenance", "journal", "reclaimed", "storage doctor", "search index", "vacuum", "duplicate transcripts", "database size"],
    tab: "storage",
    anchor: "storage-cleanups",
    scope: "machine-repo",
    web: "hidden",
    group: "Cleanups",
  },
  {
    id: "storage.dev-tools",
    label: "Outside this project",
    keywords: ["xcode", "deriveddata", "simulator", "runtime", "emulator", "avd", "android", "disk", "space", "developer tools"],
    tab: "storage",
    anchor: "storage-dev-tools",
    scope: "machine-repo",
    web: "hidden",
    group: "Storage",
  },
  {
    id: "storage.lane-rules",
    label: "Archive idle lanes",
    keywords: ["archive", "archive lanes automatically", "automatic cleanup", "auto archive", "idle", "inactivity", "cleanup", "rules", "worktree", "retention", "lane storage rules", "days", "never"],
    tab: "storage",
    anchor: "lane-storage-rules",
    scope: "machine-repo",
    web: "hidden",
    group: "Cleanups",
  },
  {
    id: "storage.archived-lanes",
    label: "Free up space and delete archived lanes",
    keywords: ["archived lanes", "archived", "free up space", "reclaim", "remove folder", "worktree", "delete after", "delete archived lanes", "auto delete", "local branch", "ask me", "automatically", "retention", "days"],
    tab: "storage",
    anchor: "archived-lanes",
    scope: "machine-repo",
    web: "hidden",
    group: "Cleanups",
  },
  {
    id: "storage.lane-build-output",
    label: "Remove build output from idle lanes",
    keywords: ["node_modules", "dist", "build", "target", ".next", "build output", "clean build output", "idle", "disk space", "free space", "cleanup", "reinstall"],
    tab: "storage",
    anchor: "lane-build-output",
    scope: "machine-repo",
    web: "hidden",
    group: "Cleanups",
  },
  {
    id: "storage.session-lifecycle",
    label: "Settle chats when the lane's PR merges",
    keywords: ["session lifecycle", "auto-settle", "auto settle", "settle", "settled", "chats", "session", "pr merges", "merged", "cleanup"],
    tab: "storage",
    anchor: "session-lifecycle",
    scope: "machine",
    web: "hidden",
    group: "Cleanups",
  },
  {
    id: "storage.project-files",
    label: "Project files",
    // DAEX-TRACKED-ADE: the `.ade` words find the page for a project that keeps `.ade/`.
    keywords: [".daex", ".daex folder", "daex folder", "fix .daex folder", ".ade", ".ade folder", "ade folder", "fix .ade folder", "folder", "repair", "session logs", "config", "local.yaml", "icon", "name", "repository", "root"],
    tab: "storage",
    anchor: "project",
    scope: "machine-repo",
    web: "hidden",
    group: "Storage",
  },
  {
    id: "lanes-git.new-lane-start",
    label: "New lanes start from",
    keywords: [
      "auto-create", "auto create", "new lane", "start", "base", "branch", "default branch", "main",
      "primary", "another branch", "develop", "on", "remote", "local", "fetch", "latest", "local copy",
      "uncommitted", "changes", "copy",
    ],
    tab: "lanes-git",
    anchor: "new-lane-start",
    scope: "account-repo",
    web: "machine",
    group: "New lanes",
  },
  {
    id: "lanes-git.new-lane-branch-pattern",
    label: "Branch names",
    keywords: [
      "branch name", "branch naming", "branch prefix", "prefix", "daex/", "ade/", "pattern", "naming scheme",
      "naming convention", "user", "username", "slug", "feature/", "rename branch",
    ],
    tab: "lanes-git",
    anchor: "new-lane-branch-pattern",
    scope: "account-repo",
    web: "machine",
    group: "New lanes",
  },
  {
    id: "lanes-git.lane-templates",
    label: "Lane templates",
    keywords: ["template", "new lane template", "scaffold", "preset", "default lane", "setup", "install", "script", "auto-create"],
    tab: "lanes-git",
    anchor: "lane-templates",
    scope: "account-repo",
    web: "hidden",
    group: "New lanes",
  },
  {
    id: "lanes-git.pr-chat-transcripts",
    label: "PR chat transcripts",
    keywords: ["pull request", "transcript", "attach", "review"],
    tab: "project-agents",
    anchor: "pr-chat-transcripts",
    // Follows the account per repository (`projectConfigAccountLayer.ts`).
    scope: "account-repo",
    web: "machine",
    group: "Pull requests",
  },

  // ── Integrations ─────────────────────────────────────────────────────────
  {
    id: "integrations.github-reminders",
    label: "GitHub reminders",
    keywords: ["snooze", "dismiss", "reminders", "github", "show again"],
    tab: "integrations",
    anchor: "github-reminders",
    scope: "machine-repo",
    web: "hidden",
    group: "GitHub",
  },
  {
    id: "integrations.github",
    label: "GitHub",
    keywords: ["git", "pr", "pull request", "token", "pat", "app", "auth", "webhook"],
    tab: "integrations",
    anchor: "github-connection",
    scope: "machine",
    web: "hidden",
    group: "GitHub",
  },
  {
    id: "integrations.linear",
    label: "Linear",
    keywords: ["issue", "ticket", "oauth", "sync", "workflow"],
    tab: "integrations",
    anchor: "linear-connection",
    scope: "machine",
    web: "hidden",
    group: "Linear",
  },
  {
    id: "integrations.jira",
    label: "Jira",
    keywords: ["issue", "ticket", "atlassian", "api token", "jira cloud"],
    tab: "integrations",
    anchor: "jira-connection",
    scope: "machine",
    web: "hidden",
    group: "Jira",
  },
  {
    id: "integrations.ade-cloud",
    label: `${BRAND.CLOUD_NAME}`,
    keywords: [
      "cloud", "machine", "box", "vm", "linux", "sandbox", "ade cloud",
      // The machines themselves live in Your computers; the page header opens it.
      "sleep", "wake", "resize", "back up", "backup", "delete box", "hours", "credits", "plan", "extra hours", "extra credits", "billing", "suspended",
    ],
    tab: "ade-cloud",
    anchor: "cloud-connection",
    // The account's cloud machines. On the web the page reads them through a connected computer
    // and pays through the account server (`webclient/adapter/cloud.ts`).
    scope: "account",
    web: "account",
    group: `${BRAND.CLOUD_NAME}`,
  },
  {
    id: "integrations.ade-cloud-sign-ins",
    label: `Sign-ins on ${BRAND.CLOUD_NAME}`,
    keywords: ["sign in", "sign-in", "login", "api key", "token", "claude", "codex", "cursor", "droid", "grok", "copilot", "devin", "muse", "openrouter", "new machine", "cloud machine"],
    tab: "ade-cloud",
    anchor: "cloud-sign-ins",
    // The provider sign-ins ADE Cloud uses: one line and one off switch (Settings › Providers › ADE Cloud has the rest).
    scope: "account",
    web: "account",
    group: `${BRAND.CLOUD_NAME}`,
  },
  {
    id: "integrations.ade-cloud-spending",
    label: `${BRAND.CLOUD_NAME} lanes and computers`,
    keywords: ["machines", "computers", "cloud lanes", "disk", "free up space", "clear caches", "delete lane", "change size", "sleep", "awake", "idle"],
    tab: "ade-cloud",
    anchor: "cloud-lanes",
    // Every lane and every computer the account pays for, read from the server.
    scope: "account",
    web: "account",
    group: `${BRAND.CLOUD_NAME}`,
  },
  {
    id: "ade-cloud.plans",
    label: `${BRAND.CLOUD_NAME} plans and billing`,
    keywords: ["plan", "plans", "upgrade", "plus", "pro", "max", "free", "price", "billing", "extra hours", "extra credits", "credits", "manage billing", "subscription", "invoice", "cancel"],
    tab: "ade-cloud",
    anchor: "cloud-plan",
    // The plans side by side and extra hours; the account's Stripe subscription.
    scope: "account",
    web: "account",
    group: `${BRAND.CLOUD_NAME}`,
  },
  {
    id: "ade-cloud.invite",
    label: `Invite friends to ${BRAND.CLOUD_NAME}`,
    keywords: ["invite", "invite friends", "referral", "refer", "free hours", "free credits", "invite code", "earn hours", "earn credits"],
    tab: "ade-cloud",
    anchor: "cloud-invite",
    // The account's invite link and code box; the Work sidebar's invite pill lands here.
    scope: "account",
    web: "account",
    group: `${BRAND.CLOUD_NAME}`,
  },
  {
    id: "ade-cloud.sizes",
    label: `${BRAND.CLOUD_NAME} sizes`,
    keywords: ["size", "sizes", "small", "medium", "large", "x-large", "cpu", "memory", "ram", "disk", "docker", "android", "default size", "tier"],
    tab: "ade-cloud",
    anchor: "cloud-sizes",
    // The size new cloud lanes start on: an account setting.
    scope: "account",
    web: "account",
    group: `${BRAND.CLOUD_NAME}`,
  },
  {
    id: "integrations.ade-cloud-agent-limits",
    label: `What agents may spend on ${BRAND.CLOUD_NAME}`,
    keywords: ["agent limits", "unattended", "full-auto", "automation", "machines a day", "largest size", "budget", "ask me", "balanced", "hands-off"],
    tab: "ade-cloud",
    anchor: "cloud-agent-limits",
    // What unattended agents may spend alone, and the optional cap, in the account vault.
    scope: "account",
    web: "account",
    group: `${BRAND.CLOUD_NAME}`,
  },
  {
    id: "integrations.jira-projects",
    label: "Jira projects for this project",
    keywords: ["jira", "project", "issue tracker", "binding", "default"],
    tab: "integrations",
    anchor: "jira-projects",
    scope: "account-repo",
    web: "hidden",
    group: "Jira",
  },
  {
    id: "integrations.jira-top-bar",
    label: "Show Jira in the top bar",
    keywords: ["jira", "issues", "top bar", "header", "hide", "button"],
    tab: "integrations",
    anchor: "jira-top-bar",
    scope: "machine",
    web: "hidden",
    group: "Jira",
  },
  {
    id: "integrations.linear-top-bar",
    label: "Show Linear in the top bar",
    keywords: ["linear", "issues", "top bar", "header", "hide", "button"],
    tab: "integrations",
    anchor: "linear-top-bar",
    scope: "machine",
    web: "hidden",
    group: "Linear",
  },
  {
    id: "integrations.github-issues-top-bar",
    label: "Show GitHub issues in the top bar",
    keywords: ["github", "issues", "top bar", "header", "hide", "button", "count"],
    tab: "integrations",
    anchor: "github-issues-top-bar",
    scope: "machine",
    web: "hidden",
    group: "GitHub",
  },
  // ── Notifications ───────────────────────────────────────────────────────
  {
    id: "notifications.events",
    label: "Events",
    keywords: ["activity", "policy",
      "notification", "alert", "turn complete", "question", "ci", "check",
      "review", "conflict", "desktop", "phone", "push", "silent", "matrix",
      "per project", "per machine", "per phone", "project", "computer", "iphone",
      "message", "daex notify", "ade notify", "automation", "goal", "background service",
    ],
    tab: "notifications",
    anchor: "notification-events",
    scope: "account",
    web: "account",
    group: "Events",
  },
  {
    id: "notifications.pull-requests",
    label: "Pull request notifications",
    keywords: ["pull request", "pr", "ci", "review", "merge"],
    tab: "notifications",
    anchor: "pull-request-notifications",
    scope: "account",
    web: "account",
    group: "Events",
  },
  {
    id: "notifications.focus-suppression",
    label: `Quiet while ${BRAND.NAME} is focused`,
    keywords: ["focus", "quiet", "suppress", "do not disturb", "dnd", "mute"],
    tab: "notifications",
    anchor: "focus-suppression",
    scope: "account",
    web: "account",
    group: "Delivery",
  },
  {
    id: "notifications.quiet-hours",
    label: "Quiet hours",
    keywords: ["schedule", "night", "silent", "window", "sleep"],
    tab: "notifications",
    anchor: "quiet-hours",
    scope: "account",
    web: "account",
    group: "Delivery",
  },
  {
    id: "notifications.phone",
    label: "Phone notifications",
    keywords: ["ios", "mobile", "push", "apns", "device"],
    tab: "notifications",
    anchor: "phone-notifications",
    scope: "account",
    web: "account",
    group: "Delivery",
  },
  {
    id: "notifications.live-activities",
    label: "Live Activities",
    keywords: ["lock screen", "dynamic island", "ios", "widget"],
    tab: "notifications",
    anchor: "live-activities",
    scope: "account",
    web: "account",
    group: "Delivery",
  },
  {
    id: "notifications.escalation",
    label: "Escalate to phone",
    keywords: ["delay", "desktop first", "handoff", "escalation"],
    tab: "notifications",
    anchor: "phone-escalation",
    scope: "account",
    web: "account",
    group: "Delivery",
  },
  {
    id: "notifications.completion-sound",
    label: "Completion chime",
    keywords: ["sound", "audio", "chime", "bell", "volume", "done"],
    tab: "notifications",
    anchor: "agent-completion-sound",
    scope: "account",
    web: "browser",
    group: "Sound",
  },

  // ── Activity ─────────────────────────────────────────────────────────────
  {
    id: "activity.sounds",
    label: "Activity sounds",
    keywords: ["sound", "audio", "cue", "chime", "attention"],
    tab: "notifications",
    anchor: "activity-sounds",
    scope: "account",
    web: "account",
    group: "Sound",
  },
  {
    id: "activity.hide-details",
    label: "Hide previews",
    keywords: ["privacy", "redact", "private", "content", "summary", "preview"],
    tab: "notifications",
    anchor: "activity-hide-details",
    scope: "account",
    web: "account",
    group: "Privacy and badges",
  },
  {
    id: "activity.dock-badge",
    label: "Dock badge counts",
    keywords: ["dock", "app", "badge", "count", "this mac", "all machines", "account"],
    tab: "notifications",
    anchor: "activity-dock-badge",
    scope: "account",
    web: "hidden",
    group: "Privacy and badges",
  },
  {
    id: "activity.machines",
    label: "Machines",
    keywords: ["activity", "notify", "machine", "mute", "silence", "mac", "device", "per-machine"],
    tab: "notifications",
    anchor: "activity-machines",
    scope: "account",
    web: "account",
    group: "Machines",
  },

  // ── Passwords & Secrets ──────────────────────────────────────────────────
  // The account's vault. Scope `account`: it is the same on every computer.
  {
    id: "passwords.logins",
    label: "Saved logins",
    keywords: ["password", "login", "sign in", "site", "username", "vault", "credential", "authenticator", "2fa"],
    tab: "passwords",
    anchor: "passwords-logins",
    scope: "account",
    web: "hidden",
    group: "Passwords & Secrets",
  },
  {
    id: "passwords.secrets",
    label: "Saved secrets",
    keywords: ["secret", "secrets", "api key", "token", "env", ".env", "environment", "variable", "project", "vault", "credential", "keychain"],
    tab: "passwords",
    anchor: "passwords-secrets",
    scope: "account",
    web: "hidden",
    group: "Passwords & Secrets",
  },
  {
    id: "passwords.activity",
    label: "Password activity",
    keywords: ["activity", "history", "used", "filled", "sign in", "audit"],
    tab: "passwords",
    anchor: "passwords-activity",
    scope: "account",
    web: "hidden",
    group: "Passwords & Secrets",
  },
  // The web client opens no vault: its Passwords page only says where to see
  // and change them (`WEB_PASSWORDS_SENTENCE`). This entry puts the page in
  // the web nav; the desktop never offers it.
  {
    id: "passwords.web",
    label: "Passwords & Secrets",
    keywords: ["password", "passwords", "secret", "secrets", "login", "vault", "api key", "token"],
    tab: "passwords",
    anchor: "passwords-web",
    scope: "account",
    web: "account",
    group: "Passwords & Secrets",
    webOnly: true,
  },

  // ── Stats ────────────────────────────────────────────────────────────────
  {
    id: "stats.usage",
    label: "Usage & spend",
    keywords: ["cost", "tokens", "pacing", "budget", "stats", "usage"],
    tab: "stats",
    anchor: "ade-usage",
    scope: "account",
    web: "machine",
    group: "Usage",
  },
  // ── ADE MCP: the account's one MCP server ────────────────────────────
  {
    id: "ade-mcp.server",
    label: `${BRAND.NAME} MCP: let AI apps use ${BRAND.NAME}`,
    keywords: ["mcp", "ade mcp", "remote", "server", "url", "address", "connector", "oauth", "relay", "ai apps", "turn on"],
    tab: "ade-mcp",
    anchor: "ade-mcp",
    scope: "account",
    // Granting an outside app your computers is done from a desktop, never
    // from a browser tab.
    web: "hidden",
    group: `${BRAND.NAME} MCP`,
  },
  {
    id: "ade-mcp.connect",
    label: `Connect an AI app to ${BRAND.NAME}`,
    keywords: ["mcp", "connect", "setup", "custom connector", "claude.ai", "chatgpt", "claude code", "codex", "grok", "grok bot", "cursor", "vs code", "copilot", "gemini", "perplexity", "le chat", "windsurf", "zed", "goose", "opencode", "amp", "factory", "raycast", "xai api", "openai api"],
    tab: "ade-mcp",
    anchor: "ade-mcp-connect",
    scope: "account",
    web: "hidden",
    group: `${BRAND.NAME} MCP`,
  },
  {
    id: "ade-mcp.computers",
    label: "Computers AI apps can reach",
    keywords: ["mcp", "machines", "computers", "include", "leave out", "exclude", "online", "answering", "not answering", "offline"],
    tab: "ade-mcp",
    anchor: "ade-mcp-computers",
    scope: "account",
    web: "hidden",
    group: `${BRAND.NAME} MCP`,
  },
  {
    id: "ade-mcp.connections",
    label: "Connected AI apps and tokens",
    keywords: ["mcp", "token", "api key", "header", "bearer", "revoke", "disconnect", "read only", "read & write", "access", "apps"],
    tab: "ade-mcp",
    anchor: "ade-mcp-connections",
    scope: "account",
    web: "hidden",
    group: `${BRAND.NAME} MCP`,
  },
] as const;

/**
 * Legacy `?tab=` values → the tab that now owns them. Every id ADE has ever
 * shipped in a URL, a tour step, or a deeplink stays resolvable; dropping one
 * silently lands the user on the wrong page.
 */
export const LEGACY_TAB_ALIASES: Readonly<Record<string, SettingsTabId>> = {
  // Former top-level tabs.
  ai: "agents",
  providers: "agents",
  "background-jobs": "agents",
  automations: "agents",
  "lane-templates": "lanes-git",
  "ade-usage": "stats",
  usage: "stats",
  // Project → Secrets became part of Passwords & Secrets.
  secret: "passwords",
  secrets: "passwords",
  // Overview became General (Settings opens there), and Computer → ADE
  // service split in two: its version and updates are on General, the
  // service, the ade command, reports and reset on System → Advanced. A
  // `#hash` on an old link still lands on its own card.
  overview: "general",
  service: "advanced",
  // Health (once tab id `storage`, now Disk space's id) was split up
  // too: its space, cleanups and sessions are on Project → Disk space,
  // its lanes on Project → Lanes, its project checks on Project → Location,
  // its service on System → Advanced, and its summary is General.
  disk: "storage",
  space: "storage",
  cleanup: "storage",
  cleanups: "storage",
  health: "general",
  diagnostics: "advanced",
  // Archive and Recently deleted left Storage & cleanup for Deleted & Archived.
  archive: "deleted",
  archived: "deleted",
  "recently-deleted": "deleted",
  trash: "deleted",
  // Swept into General before; now each has a real home.
  workspace: "location",
  project: "location",
  "project-location": "location",
  context: "advanced",
  // MCP servers moved into Integrations.
  mcp: "integrations",
  "mcp-servers": "integrations",
  sync: "account",
  devices: "account",
  "multi-device": "account",
  github: "integrations",
  linear: "integrations",
  jira: "integrations",
  "computer-use": "behaviour",
  behavior: "behaviour",
  onboarding: "general",
  help: "general",
  tours: "general",
  home: "general",
  // The per-machine pages under Computer are gone: each machine is on
  // System → Machines, and its own settings open from there.
  computer: "machines",
  computers: "machines",
  "this-computer": "machines",
  "ade-service": "advanced",
  about: "general",
  updates: "general",
  lanes: "lanes-git",
  "session-lifecycle": "storage",
  // The Attention center became the Activity pane, and Activity's settings
  // joined Notifications on one page.
  attention: "notifications",
  activity: "notifications",
};

/**
 * Legacy `?tab=` values that named one card's page. With no `#hash` of its
 * own, such a link scrolls to that card on its new page instead of landing on
 * the top of it: `?tab=archive` opens Project → Deleted & Archived at the archive.
 */
export const LEGACY_TAB_ANCHORS: Readonly<Record<string, string>> = {
  // Project → Secrets is now the Secrets view of Passwords & Secrets.
  secret: "passwords-secrets",
  secrets: "passwords-secrets",
  storage: "storage",
  disk: "storage",
  space: "storage",
  archive: "archive",
  archived: "archive",
  "recently-deleted": "recently-deleted",
  trash: "recently-deleted",
  diagnostics: "diagnostics",
  "session-lifecycle": "session-lifecycle",
  "project-location": "project-location",
};

export function legacyTabAnchor(value: string | null | undefined): string | null {
  const raw = value?.trim().toLowerCase() ?? "";
  return raw ? (LEGACY_TAB_ANCHORS[raw] ?? null) : null;
}

/**
 * Legacy `#hash` values → the entry that now owns them, for hashes whose
 * anchor changed. Hashes that still match a live anchor need no entry here.
 */
export const LEGACY_HASH_ALIASES: Readonly<Record<string, string>> = {
  github: "integrations.github",
  linear: "integrations.linear",
  "ai-providers": "agents.providers",
  secrets: "passwords.secrets",
  diagnostics: "storage.diagnostics",
  "agent-completion-sound": "notifications.completion-sound",
  "voice-input": "agents.dictation",
  "chat-launch-clipboard": "appearance.launch-prompt",
  "github-connection": "integrations.github",
  "linear-connection": "integrations.linear",
  "pr-chat-transcripts": "lanes-git.pr-chat-transcripts",
  // `session-lifecycle` is still a live anchor (Project → Disk space → Rules → Chats).
  // Reset ADE lived inside the About card (#1410) before it got its own section.
  "about.reset": "general.reset",
  "auto-updates": "general.auto-updates",
  // Overview's two cards became General.
  overview: "overview.attention",
  // Moved out of Notifications when Activity got its own tab.
  "attention-sounds": "activity.sounds",
  "hide-previews": "activity.hide-details",
  // Ready machines were removed (Cloud 5): a new lane gets its own computer. Their old link opens the lanes and computers.
  "cloud-ready": "integrations.ade-cloud-spending",
};

/** ADE Cloud's settings: they do not exist for an account not on its access list. */
export const ADE_CLOUD_SETTINGS_GROUP = `${BRAND.CLOUD_NAME}`;

export function isAdeCloudSettingEntry(entry: Pick<SettingEntry, "group">): boolean {
  return entry.group === ADE_CLOUD_SETTINGS_GROUP;
}

const ENTRIES_BY_ID = new Map(SETTINGS_ENTRIES.map((entry) => [entry.id, entry]));
const ENTRIES_BY_ANCHOR = new Map(SETTINGS_ENTRIES.map((entry) => [entry.anchor, entry]));

export function isSettingsTabId(value: string): value is SettingsTabId {
  return (SETTINGS_TAB_IDS as readonly string[]).includes(value);
}

export function settingsEntryById(id: string): SettingEntry | null {
  return ENTRIES_BY_ID.get(id) ?? null;
}

/**
 * Resolve any `?tab=` value — current or legacy — to a live tab.
 * Returns null for values we've never shipped, so the caller can fall back.
 */
export function resolveSettingsTab(value: string | null | undefined): SettingsTabId | null {
  const raw = value?.trim().toLowerCase() ?? "";
  if (!raw) return null;
  if (isSettingsTabId(raw)) return raw;
  return LEGACY_TAB_ALIASES[raw] ?? null;
}

/**
 * Resolve a `#hash` to the entry that owns it, following legacy aliases.
 * Used to scroll to the right card even when the anchor has since moved.
 */
export function resolveSettingsHash(hash: string | null | undefined): SettingEntry | null {
  const raw = hash?.trim().replace(/^#/, "").toLowerCase() ?? "";
  if (!raw) return null;
  const direct = ENTRIES_BY_ANCHOR.get(raw);
  if (direct) return direct;
  const aliased = LEGACY_HASH_ALIASES[raw];
  return aliased ? (ENTRIES_BY_ID.get(aliased) ?? null) : null;
}

/**
 * The tab a `/settings` route opens on, resolved the way `SettingsPage`
 * resolves it: a `#hash` names one card and wins over `?tab=`, and a missing or
 * unknown tab opens on `DEFAULT_SETTINGS_TAB`.
 */
export function settingsTabForRoute(route: string): SettingsTabId {
  const url = new URL(route, "http://settings.invalid");
  let hash = url.hash;
  try {
    hash = decodeURIComponent(hash);
  } catch {
    // A malformed escape is literal text, as it is on the settings page.
  }
  const linked = resolveSettingsHash(hash);
  if (linked) return linked.tab;
  return resolveSettingsTab(url.searchParams.get("tab")) ?? DEFAULT_SETTINGS_TAB;
}

/**
 * Whether a route is a machine-scoped settings page: Providers or Machines
 * (a picked machine), or one of This computer's own pages (Advanced,
 * Appearance, Behaviour, Apple devices). Those describe one computer, so a
 * project must never remember one as its place to return to. General is
 * where Settings opens, as Overview was, so it is remembered like Overview.
 */
export function isMachineScopedSettingsRoute(route: string): boolean {
  const pathname = route.split(/[?#]/, 1)[0] ?? "";
  if (pathname !== "/settings" && !pathname.startsWith("/settings/")) return false;
  const tab = settingsTabForRoute(route);
  return isMachineSettingsTab(tab) || (isThisComputerOnlyTab(tab) && tab !== "general");
}

/** The route a palette entry or deeplink should navigate to. */
/**
 * The scope for one card's anchor, or null when the anchor is not a manifest
 * entry.
 *
 * This is what makes the scope chip honest. It used to be hand-typed at each
 * call site, so the manifest's answer and the screen's answer were two
 * different facts that drifted — two shipping rows told the user "only this
 * computer" for settings that reached every machine they owned. One source
 * makes that class of defect unrepresentable rather than merely fixed.
 */
export function settingsScopeForAnchor(anchor: string): SettingScope | null {
  return ENTRIES_BY_ANCHOR.get(anchor)?.scope ?? null;
}

export function settingsEntryPath(entry: SettingEntry, machineId?: string): `/${string}` {
  const machine = machineId && isMachineSelectableSettingsTab(entry.tab) ? `&machine=${encodeURIComponent(machineId)}` : "";
  return `/settings?tab=${entry.tab}${machine}#${entry.anchor}`;
}

/**
 * The route for a setting named by its manifest id — the form every in-app CTA
 * (banners, callouts, empty states) should use.
 *
 * Hand-written `/settings?tab=general#github-connection` strings were the bug
 * this replaces: when GitHub moved from General to Integrations, the tab in
 * those literals kept pointing at General while the anchor moved, so the
 * "Authorize" banner landed on General and scrolled nowhere. Deriving the whole
 * route from the manifest means a setting can never move out from under a CTA
 * again. Unknown ids fall back to the settings root rather than throwing.
 *
 * `machineId`: the computer a Computer page is about.
 */
export function settingsRouteFor(entryId: string, machineId?: string): `/${string}` {
  const entry = ENTRIES_BY_ID.get(entryId);
  return entry ? settingsEntryPath(entry, machineId) : "/settings";
}

export function settingsTabLabel(tab: SettingsTabId): string {
  return SETTINGS_TABS.find((candidate) => candidate.id === tab)?.label ?? tab;
}

/**
 * Score an entry against a search query. Returns null when it doesn't match.
 * Lower is better: label prefix beats label substring beats keyword hit.
 * The word "ade" also searches as "daex" (`brandSearchQueries`).
 */
export function scoreSettingsEntry(entry: SettingEntry, query: string): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  let best: number | null = null;
  for (const variant of brandSearchQueries(q)) {
    const score = scoreSettingsEntryFor(entry, variant);
    if (score !== null && (best === null || score < best)) best = score;
  }
  return best;
}

function scoreSettingsEntryFor(entry: SettingEntry, q: string): number | null {
  const label = entry.label.toLowerCase();
  if (label.startsWith(q)) return 0;
  if (label.includes(q)) return 1;
  if (entry.group.toLowerCase().includes(q)) return 2;
  if (entry.keywords.some((keyword) => keyword.toLowerCase().includes(q))) return 3;
  return null;
}


/** The group heading a path starts with. Project pages say "Project", not the repo name. */
function groupLabel(group: SettingsGroupId): string {
  return SETTINGS_GROUPS.find((candidate) => candidate.id === group)?.label ?? group;
}

function tabGroup(tab: SettingsTabId): SettingsGroupId {
  return SETTINGS_TABS.find((candidate) => candidate.id === tab)?.group ?? "account";
}

/**
 * Where a setting sits, as the sidebar names it: `Computer › Studio › Providers ›
 * AI connections`, `You › Notifications › Quiet hours`. A card titled like its
 * page (`MCP servers` on MCP servers) is named once. `machineName` goes after
 * "Computer" and only on a Computer page; the other groups have no machine.
 *
 * This is what a settings chip shows. It is read from the manifest, never from
 * an agent's text, so a chip cannot claim to be somewhere it is not.
 */
export function settingsEntryLabelPath(entry: SettingEntry, machineName?: string | null): string[] {
  const group = tabGroup(entry.tab);
  const parts = [groupLabel(group)];
  const machine = machineName?.trim();
  if (isMachineSelectableSettingsTab(entry.tab) && machine) parts.push(machine);
  const tabLabel = settingsTabLabel(entry.tab);
  if (group !== "overview" || tabLabel !== parts[0]) parts.push(tabLabel);
  if (entry.label.trim().toLowerCase() !== tabLabel.toLowerCase()) parts.push(entry.label);
  return parts;
}

/** `settingsEntryLabelPath` as one line, the way chips, cards and `ade settings find` print it. */
export function settingsEntryLabel(entry: SettingEntry, machineName?: string | null): string {
  return settingsEntryLabelPath(entry, machineName).join(" › ");
}

/**
 * A Computer page that follows the picked machine, so a chip names and opens
 * the chat's machine. Appearance and Apple devices are only ever This
 * computer's (`THIS_COMPUTER_ONLY_TAB_IDS`).
 */
export function isComputerSettingsEntry(entry: SettingEntry): boolean {
  return isMachineSelectableSettingsTab(entry.tab);
}

// Words a question carries that say nothing about which setting: "how do I
// change my provider settings" is a search for "provider".
const FIND_STOP_WORDS = new Set([
  "a", "an", "and", "are", "can", "change", "do", "does", "edit", "for", "find", "how", "i", "in", "is", "it",
  "manage", "me", "my", "of", "on", "or", "set", "setting", "settings", "the", "to", "turn", "up", "where",
  "which", "with", "you", "your", "off", "configure", "ade", "daex", "page", "option", "options",
]);

// The words people use for what the manifest calls something else.
const FIND_SYNONYMS: Record<string, string> = {
  login: "sign in",
  logins: "sign in",
  signin: "sign in",
  logout: "sign out",
  key: "api key",
  keys: "api key",
  sleep: "awake",
  publish: "transcript",
  share: "transcript",
  sharing: "transcript",
  // "DAEX Cloud" (or the old "ADE Cloud") is a product, not the stop word
  // "ade" plus "cloud": alone, "cloud" is a fragment of Cloudflare and
  // Cloudinary and finds them first.
  "daex-cloud": "daex cloud",
};

function findWords(query: string): string[] {
  return query
    .toLowerCase()
    .replace(/\b(?:ade|daex)[\s-]+cloud\b/g, "daex-cloud")
    .split(/[^a-z0-9.+-]+/)
    .map((word) => word.replace(/^[.+-]+|[.+-]+$/g, ""))
    .filter((word) => word.length > 1 && !FIND_STOP_WORDS.has(word))
    .map((word) => FIND_SYNONYMS[word] ?? word);
}

/** `providers` finds `provider`, `notifications` finds `notification`. */
function wordHits(haystack: string, word: string): boolean {
  // "pr" and "ui" are words, not fragments: inside "provider" they mean nothing.
  if (word.length <= 3) return wholeWordHits(haystack, word);
  if (haystack.includes(word)) return true;
  return word.length > 3 && word.endsWith("s") && haystack.includes(word.slice(0, -1));
}

function wholeWordHits(haystack: string, word: string): boolean {
  return ` ${haystack.replace(/[^a-z0-9]+/g, " ")} `.includes(` ${word.replace(/[^a-z0-9]+/g, " ")} `);
}

type FindRow = { entry: SettingEntry; label: string; tab: string; group: string; keywords: string };

let findRows: FindRow[] | null = null;

function findIndex(): FindRow[] {
  findRows ??= SETTINGS_ENTRIES.map((entry) => ({
    entry,
    label: entry.label.toLowerCase(),
    tab: settingsTabLabel(entry.tab).toLowerCase(),
    group: entry.group.toLowerCase(),
    keywords: entry.keywords.join(" ").toLowerCase(),
  }));
  return findRows;
}

/**
 * Settings for a question in plain words, best first — what `ade settings
 * find` prints. Unlike `scoreSettingsEntry` (one phrase, for the palette), each
 * word is matched on its own and filler words are dropped, so "how do I manage
 * my providers" finds Providers. A word few settings mention ("dark") counts
 * for more than one many do ("mode"). Every entry is searched: whether a
 * client can show it is that client's call, and its chip says so.
 */
export function findSettingsEntries(
  query: string,
  limit = 3,
  excluded?: (entry: SettingEntry) => boolean,
): SettingEntry[] {
  const words = findWords(query);
  if (words.length === 0) return [];
  const rows = excluded ? findIndex().filter((row) => !excluded(row.entry)) : findIndex();
  const rarity = new Map<string, number>();
  for (const word of words) {
    const count = rows.filter((row) => wordHits(`${row.label} ${row.tab} ${row.group} ${row.keywords}`, word)).length;
    rarity.set(word, count === 0 ? 0 : 1 + Math.log(rows.length / count));
  }
  const scored: Array<{ entry: SettingEntry; matched: number; score: number; index: number }> = [];
  rows.forEach((row, index) => {
    let score = 0;
    let matched = 0;
    for (const word of words) {
      // A word that IS the page's name ("providers") names the page; then a
      // word in the card's own title, its page, its section, its search terms.
      const hit = row.tab === word || row.tab === `${word}s` ? 10
        // The whole word in the title beats it inside another word: "cloud"
        // is ADE Cloud's before it is Cloudflare's.
        : wholeWordHits(row.label, word) ? 9
          : wordHits(row.label, word) ? 8
            : wordHits(row.tab, word) ? 5
              : wordHits(row.group, word) ? 3
                : wordHits(row.keywords, word) ? 2
                  : 0;
      if (hit > 0) matched += 1;
      score += hit * (rarity.get(word) ?? 0);
    }
    // Most of the question has to land on the card, not one stray word.
    if (matched === 0 || matched * 2 < words.length) return;
    scored.push({ entry: row.entry, matched, score, index });
  });
  // More of the question beats a louder part of it; within a page, the
  // manifest's order is the page's order, so its first card leads.
  scored.sort((left, right) => right.matched - left.matched || right.score - left.score || left.index - right.index);
  // A card that answers fewer of the words than the best one is noise: "pr
  // chat transcripts" is one card, not three.
  const best = scored[0]?.matched ?? 0;
  return scored.filter((row) => row.matched === best).slice(0, Math.max(1, limit)).map((row) => row.entry);
}
