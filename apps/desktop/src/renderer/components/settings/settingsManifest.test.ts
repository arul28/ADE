/* @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MCP_CATALOGUE_ENTRIES } from "../../../shared/mcpCatalogueEntries";
import { MCP_CATALOGUE_SETTINGS_INDEX } from "../../../shared/mcpCatalogueIndex";
import { isMacPlatform } from "../../lib/platform";
import {
  availableSettingsEntries,
  clearStandaloneSettingsResolver,
  setStandaloneSettingsResolver,
  setWebMachineBindingResolver,
  SETTINGS_TABS,
  settingsTabLabel,
  LEGACY_HASH_ALIASES,
  LEGACY_TAB_ALIASES,
  LEGACY_TAB_ANCHORS,
  SETTINGS_ENTRIES,
  SETTINGS_TAB_IDS,
  resolveSettingsHash,
  resolveSettingsTab,
  searchSettingsEntries,
  type SettingsTabId,
  settingsScopeForAnchor,
  settingsEntryPath,
  settingsGroupsForTab,
  settingsRouteFor,
  isAdeCloudSettingEntry,
} from "./settingsManifest";

/**
 * The manifest is the only thing keeping the nav, the Cmd-K palette, and every
 * legacy deeplink in agreement. These tests are the mitigation for the main
 * regression risk of the settings rewrite: a legacy route that silently
 * resolves to the wrong page is invisible in review but very visible to users.
 */
describe("settings manifest", () => {
  it("gives every tab at least one setting", () => {
    for (const tab of SETTINGS_TABS) {
      const entries = SETTINGS_ENTRIES.filter((entry) => entry.tab === tab.id);
      expect(entries, `tab "${tab.id}" has no settings`).not.toHaveLength(0);
    }
  });

  it("keeps entry ids and anchors unique", () => {
    const ids = SETTINGS_ENTRIES.map((entry) => entry.id);
    const anchors = SETTINGS_ENTRIES.map((entry) => entry.anchor);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(anchors).size).toBe(anchors.length);
  });

  // An entry id is a stable key — tests and telemetry hold on to it — while a
  // page is where the row happens to live today. When the Settings overhaul
  // moved rows between pages it kept the ids, so this list is the set that no
  // longer sits under its original namespace. Add to it when a row moves;
  // never rename an id to make this pass.
  const RE_HOMED_ENTRY_IDS: Record<string, SettingsTabId> = {
    "appearance.chat-font-size": "chat",
    "appearance.transcript-density": "chat",
    "appearance.chat-tint": "chat",
    "appearance.chat-corners": "chat",
    "appearance.code-block-copy": "chat",
    "appearance.message-minimap": "chat",
    "appearance.drafts": "chat",
    "appearance.launch-prompt": "chat",
    "appearance.preview": "chat",
    "agents.dictation": "chat",
    "agents.scheduled-work": "notifications",
    // The spend cap is the project's (it follows the account per repository);
    // its id and anchor keep the old namespace for deeplinks.
    "agents.budget": "project-agents",
    // The Activity settings now sit on Notifications, but their ids keep the
    // `activity.` namespace and their anchors are still what old deeplinks use.
    "activity.sounds": "notifications",
    "activity.hide-details": "notifications",
    "activity.dock-badge": "notifications",
    "activity.machines": "notifications",
    // The Apple device rows follow the account, so they moved off Appearance to
    // their own Apple devices tab. Their ids and anchors keep the old namespace
    // because telemetry and deeplinks hold on to them.
    "appearance.apple-realistic-body": "apple",
    "appearance.apple-tap-rings": "apple",
    "appearance.apple-typed-badges": "apple",
    "appearance.apple-remote-bitrate": "apple",
    "appearance.apple-recordings-warn": "apple",
    // The MCP server rows live on the Integrations tab; their ids keep the
    // `mcp.` namespace that old deeplinks and telemetry hold on to.
    "mcp.servers": "integrations",
    "mcp.found": "integrations",
    // Overview became General; its cards keep the `overview.` ids.
    "overview.attention": "general",
    "overview.glance": "general",
    // The old General was split into System → Advanced and Behaviour, and
    // Project → Location; Health into Project → Lanes, Location and Advanced.
    // Their ids and anchors are what deeplinks and telemetry hold.
    "general.background-service": "advanced",
    "general.quit-confirmation": "advanced",
    "general.ade-cli": "advanced",
    "general.diagnostics-sharing": "advanced",
    "general.reset": "advanced",
    "general.keep-awake": "behaviour",
    "general.capture-gesture": "behaviour",
    "general.link-open-mode": "behaviour",
    "general.browser-agent-access": "behaviour",
    "general.browser-settings": "behaviour",
    "general.browser-auto-grant": "behaviour",
    "general.project-location": "location",
    "storage.project-health": "location",
    "storage.diagnostics": "advanced",
    // Storage & cleanup was split: the Archive and Recently deleted rows moved
    // to Deleted & Archived and keep their ids for old links and telemetry.
    "archive.items": "deleted",
    "storage.recentlyDeleted": "deleted",
    "lanes-git.pr-chat-transcripts": "project-agents",
    // ADE Cloud left Integrations for its own tab; the ids stay so old links land.
    "integrations.ade-cloud": "ade-cloud",
    "integrations.ade-cloud-sign-ins": "ade-cloud",
    "integrations.ade-cloud-spending": "ade-cloud",
    "integrations.ade-cloud-agent-limits": "ade-cloud",
  };

  it("namespaces every entry id under its tab, except the rows that deliberately moved", () => {
    for (const entry of SETTINGS_ENTRIES) {
      const expectedTab = RE_HOMED_ENTRY_IDS[entry.id];
      if (expectedTab) {
        expect(entry.tab, `${entry.id} moved to ${expectedTab}`).toBe(expectedTab);
        continue;
      }
      expect(entry.id.startsWith(`${entry.tab}.`), `${entry.id} is not under ${entry.tab}`).toBe(true);
    }
  });

  it("routes every entry to its own tab and anchor", () => {
    for (const entry of SETTINGS_ENTRIES) {
      expect(settingsEntryPath(entry)).toBe(`/settings?tab=${entry.tab}#${entry.anchor}`);
    }
  });

  it("builds a live route for every id in-app CTAs link to", () => {
    // The banners, callouts and empty states across the app now name settings
    // by manifest id instead of hand-writing `?tab=...#anchor`. If a setting is
    // renamed or dropped, this list is where it fails — loudly — instead of a
    // CTA quietly dumping the user on the settings root.
    const ctaIds = [
      "integrations.github",
      "integrations.linear",
      "agents.providers",
      "agents.dictation",
      "appearance.launch-prompt",
      "lanes-git.lane-templates",
      "storage.usage",
      "storage.diagnostics",
    ];
    for (const id of ctaIds) {
      expect(settingsRouteFor(id), `${id} has no manifest entry`).not.toBe("/settings");
    }
    expect(settingsRouteFor("integrations.github")).toBe("/settings?tab=integrations#github-connection");
    expect(settingsRouteFor("appearance.launch-prompt")).toBe("/settings?tab=chat#chat-launch-clipboard");
    expect(resolveSettingsHash("chat-launch-clipboard")?.tab).toBe("chat");
    expect(settingsRouteFor("nope.missing")).toBe("/settings");
  });

  it("resolves current tab ids unchanged", () => {
    for (const id of SETTINGS_TAB_IDS) {
      expect(resolveSettingsTab(id)).toBe(id);
    }
  });

  it("resolves every legacy tab alias to a live tab", () => {
    for (const [legacy, target] of Object.entries(LEGACY_TAB_ALIASES)) {
      expect(SETTINGS_TAB_IDS).toContain(target);
      expect(resolveSettingsTab(legacy), `alias "${legacy}" did not resolve`).toBe(target);
    }
    // A legacy tab that was one card's page lands on that card, on the page
    // its alias opens.
    for (const [legacy, anchor] of Object.entries(LEGACY_TAB_ANCHORS)) {
      expect(resolveSettingsHash(anchor)?.tab, `legacy "${legacy}" lands on #${anchor}`).toBe(resolveSettingsTab(legacy));
    }
  });

  it("resolves every legacy hash alias to a live entry", () => {
    for (const [legacy, entryId] of Object.entries(LEGACY_HASH_ALIASES)) {
      const resolved = resolveSettingsHash(legacy);
      expect(resolved, `hash "${legacy}" did not resolve`).not.toBeNull();
      expect(resolved?.id).toBe(entryId);
    }
  });

  it("follows the legacy hashes already in the wild", () => {
    // These cards used to live on an Activity tab of their own. That tab is
    // gone and its settings now sit on Notifications, so the old hashes and
    // the old `attention`/`activity` tab names must land on Notifications —
    // landing them anywhere else would be an invisible dead end. Reset ADE
    // used to sit inside the About card, under `#about.reset`.
    for (const [hash, expectedTab] of [
      ["attention-sounds", "notifications"],
      ["hide-previews", "notifications"],
      ["about.reset", "advanced"],
      // Continue chats after restarts moved from Notifications to Chat and
      // kept its anchor, so links made before still land on it.
      ["continue-after-restart", "chat"],
    ] as const) {
      const entry = resolveSettingsHash(hash);
      expect(entry, `hash "${hash}" did not resolve`).not.toBeNull();
      expect(entry!.tab).toBe(expectedTab);
    }
    // Tabs that were renamed or folded into another page still land there.
    for (const [tab, expectedTab] of [
      ["attention", "notifications"],
      ["activity", "notifications"],
      ["overview", "general"],
      ["service", "advanced"],
      ["diagnostics", "advanced"],
      ["computer", "machines"],
    ] as const) {
      expect(resolveSettingsTab(tab), `tab "${tab}"`).toBe(expectedTab);
    }
  });

  it("resolves a live anchor directly, without needing an alias", () => {
    for (const entry of SETTINGS_ENTRIES) {
      expect(resolveSettingsHash(entry.anchor)?.id).toBe(entry.id);
      expect(resolveSettingsHash(`#${entry.anchor}`)?.id).toBe(entry.id);
    }
  });

  it("keeps the tab ids ADE shipped before the nine-tab split resolvable", () => {
    // The pre-rewrite SECTIONS list plus every key of the old TAB_ALIASES map.
    const shipped = [
      "general", "appearance", "ai", "secrets", "background-jobs",
      "lane-templates", "storage", "ade-usage",
      "workspace", "project", "context", "providers", "automations",
      "integrations", "sync", "devices", "multi-device", "github", "linear",
      "computer-use", "onboarding", "help", "tours", "usage", "stats", "disk",
      "secret",
    ];
    for (const id of shipped) {
      expect(resolveSettingsTab(id), `shipped tab id "${id}" no longer resolves`).not.toBeNull();
    }
  });

  it("drops the keybindings alias, which pointed at a tab with no keybindings UI", () => {
    expect(resolveSettingsTab("keybindings")).toBeNull();
  });

  it("returns null for unknown and empty tab values so callers can fall back", () => {
    expect(resolveSettingsTab("not-a-tab")).toBeNull();
    expect(resolveSettingsTab("")).toBeNull();
    expect(resolveSettingsTab(null)).toBeNull();
    expect(resolveSettingsHash("not-an-anchor")).toBeNull();
  });

  it("finds a setting by its plain name — the Cmd-K case that failed before", () => {
    const results = searchSettingsEntries("lane templates");
    const ids = results.map((entry) => entry.id);
    expect(ids).toContain("lanes-git.lane-templates");
    // Label matches outrank keyword-only matches.
    expect(results[0]?.tab).toBe("lanes-git");
  });

  it("finds settings by keyword when the label does not contain the query", () => {
    expect(searchSettingsEntries("api key").map((e) => e.id)).toContain("passwords.secrets");
    expect(searchSettingsEntries("uncommitted").map((e) => e.id)).toContain("lanes-git.new-lane-start");
    expect(searchSettingsEntries("do not disturb").map((e) => e.id)).toContain("notifications.focus-suppression");
    expect(searchSettingsEntries("all machines").map((e) => e.id)).toContain("activity.dock-badge");
    expect(searchSettingsEntries("crash").map((e) => e.id)).toContain("general.diagnostics-sharing");
  });

  it("registers the five Apple device keys on the per-computer Apple devices tab", () => {
    const ids = [
      "appearance.apple-realistic-body",
      "appearance.apple-tap-rings",
      "appearance.apple-typed-badges",
      "appearance.apple-remote-bitrate",
      "appearance.apple-recordings-warn",
    ];
    for (const id of ids) {
      const entry = SETTINGS_ENTRIES.find((candidate) => candidate.id === id);
      expect(entry, id).toBeDefined();
      expect(entry!.tab).toBe("apple");
      expect(entry!.scope).toBe("machine");
      expect(entry!.web).toBe("browser");
      expect(entry!.group).toBe("Apple Development");
    }
    expect(searchSettingsEntries("realistic body").map((entry) => entry.id))
      .toContain("appearance.apple-realistic-body");
    expect(searchSettingsEntries("apple.recordingsWarnBytes").map((entry) => entry.id))
      .toContain("appearance.apple-recordings-warn");
  });

  // The lane-A surfaces are PANELS on a provider's page, not pages of their
  // own, so before these entries existed ⌘K answered nothing for the words a
  // user actually types to reach them.
  it("finds provider accounts, API keys and custom setups by the words users type", () => {
    for (const query of ["provider accounts", "accounts", "second account", "instance", "api keys", "byok", "stored key"]) {
      expect(searchSettingsEntries(query).map((e) => e.id)).toContain("agents.providers");
    }
    // The section is called Custom now; "harness" and "preset" are the words
    // the docs, the CLI flags and every older screenshot still use, so both
    // vocabularies have to land on it.
    for (const query of ["custom", "harness", "harnesses", "preset"]) {
      expect(searchSettingsEntries(query).map((e) => e.id)).toContain("agents.harnesses");
    }
  });

  /**
   * The Providers page's caption said "Which coding agents ADE can use, and how
   * each one signs in." above a list of named coding agents with their sign-in
   * status. A caption that restates the page is scaffolding, and it pushed the
   * search box off the title's row.
   */
  it("leaves the Providers page without a caption", () => {
    const agents = SETTINGS_TABS.find((tab) => tab.id === "agents");
    expect(agents).toBeTruthy();
    expect(agents!.description).toBeUndefined();
  });

  it("returns nothing for a blank query rather than every setting", () => {
    expect(searchSettingsEntries("")).toHaveLength(0);
    expect(searchSettingsEntries("   ")).toHaveLength(0);
  });

  it("lists a tab's groups in first-appearance order with no duplicates", () => {
    const groups = settingsGroupsForTab("lanes-git");
    expect(groups[0]).toBe("Lanes");
    expect(groups).toContain("New lanes");
    expect(new Set(groups).size).toBe(groups.length);
  });

  // Settings → Agents & Models is a grid of providers with a page each, and the
  // manifest is what makes those pages reachable from ⌘K and from a link.
  it("gives every shipped provider its own reachable entry", () => {
    for (const provider of [
      "claude", "codex", "cursor", "droid", "pi", "opencode",
      "qwen", "kimi", "grok", "copilot",
    ]) {
      const entry = SETTINGS_ENTRIES.find((candidate) => candidate.id === `agents.provider.${provider}`);
      expect(entry, `no manifest entry for ${provider}`).toBeDefined();
      expect(entry!.anchor).toBe(`ai-provider-${provider}`);
      expect(entry!.tab).toBe("agents");
      expect(resolveSettingsHash(entry!.anchor)?.id).toBe(entry!.id);
      expect(settingsRouteFor(entry!.id)).toBe(`/settings?tab=agents#ai-provider-${provider}`);
    }
  });

  it("routes brand names to the provider that serves them", () => {
    // None of these words appear in a label, so without keywords a user typing
    // the name they know reaches nothing.
    const cases: [string, string][] = [
      ["anthropic", "agents.provider.claude"],
      ["openai", "agents.provider.codex"],
      ["chatgpt", "agents.provider.codex"],
      ["factory", "agents.provider.droid"],
      // The four ACP brands now own their own pages. A user typing "moonshot"
      // must reach Kimi's page, not the OpenCode catalog it used to hide in.
      ["moonshot", "agents.provider.kimi"],
      ["kimi", "agents.provider.kimi"],
      ["grok", "agents.provider.grok"],
      ["xai", "agents.provider.grok"],
      ["copilot", "agents.provider.copilot"],
      ["github copilot", "agents.provider.copilot"],
      ["qwen", "agents.provider.qwen"],
      // And OpenCode keeps the vendors it is still the only route to.
      ["openrouter", "agents.provider.opencode"],
      ["deepseek", "agents.provider.opencode"],
    ];
    for (const [query, expectedId] of cases) {
      expect(searchSettingsEntries(query).map((entry) => entry.id), `"${query}" did not reach ${expectedId}`)
        .toContain(expectedId);
    }
  });

  it("keeps the pre-redesign providers deeplinks resolving", () => {
    // `#ai-providers` and `?tab=ai` / `?tab=providers` shipped in tours,
    // banners, and copied URLs long before the per-provider pages existed.
    expect(resolveSettingsHash("ai-providers")?.id).toBe("agents.providers");
    expect(resolveSettingsTab("ai")).toBe("agents");
    expect(resolveSettingsTab("providers")).toBe("agents");
    expect(settingsRouteFor("agents.providers")).toBe("/settings?tab=agents#ai-providers");
  });

  // The old vocabulary (`team` / `app`) is gone with the committed config file
  // it named. What replaces this assertion is stronger: the chip no longer has
  // a hand-typed scope to disagree with, because `SettingsCard` reads it from
  // this manifest by anchor.
  it("answers every entry's scope by its anchor, so no card can contradict the registry", () => {
    for (const entry of SETTINGS_ENTRIES) {
      expect(
        settingsScopeForAnchor(entry.anchor),
        `${entry.id} anchor ${entry.anchor} resolves to no scope`,
      ).toBe(entry.scope);
    }
  });

  it("scopes every entry to one of the four groups", () => {
    const scopes = new Set(["account", "account-repo", "machine", "machine-repo"]);
    for (const entry of SETTINGS_ENTRIES) {
      expect(scopes.has(entry.scope), `${entry.id} has scope ${entry.scope}`).toBe(true);
    }
  });


});

type PaletteCommand = { id: string; title: string; hint: string; keywords: string[]; path: string };

function buildPaletteCommands(): PaletteCommand[] {
  return [
    ...SETTINGS_TABS.map((tab) => ({
      id: `go-settings-${tab.id}`,
      title: `Go to ${tab.label}`,
      hint: tab.description ?? tab.label,
      keywords: [] as string[],
      path: `/settings?tab=${tab.id}`,
    })),
    ...SETTINGS_ENTRIES.map((entry) => ({
      id: `setting-${entry.id}`,
      title: entry.label,
      hint: `${settingsTabLabel(entry.tab)} · ${entry.group}`,
      keywords: [...entry.keywords],
      path: settingsEntryPath(entry),
    })),
  ];
}

/** Mirrors the palette's own filter. */
function filterPalette(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return commands;
  return commands.filter((command) =>
    command.title.toLowerCase().includes(needle)
    || command.hint.toLowerCase().includes(needle)
    || command.keywords.some((keyword) => keyword.toLowerCase().includes(needle)));
}

describe("settings command palette entries", () => {
  const commands = buildPaletteCommands();

  it("emits a command per tab and per setting", () => {
    expect(commands).toHaveLength(SETTINGS_TABS.length + SETTINGS_ENTRIES.length);
    expect(new Set(commands.map((command) => command.id)).size).toBe(commands.length);
  });

  it("finds a setting by name and routes to its card", () => {
    const results = filterPalette(commands, "lane templates");
    const templates = results.find((command) => command.id === "setting-lanes-git.lane-templates");
    expect(templates).toBeDefined();
    expect(templates!.title).toBe("Lane templates");
    expect(templates!.hint).toContain("Lanes");
    expect(templates!.path).toBe("/settings?tab=lanes-git#lane-templates");
  });

  it("reaches settings whose label does not contain the query", () => {
    const cases: [string, string][] = [
      ["font size", "setting-appearance.chat-font-size"],
      ["scrollback", "setting-appearance.terminal"],
      ["do not disturb", "setting-notifications.focus-suppression"],
      ["api key", "setting-passwords.secrets"],
      ["crash", "setting-general.diagnostics-sharing"],
    ];
    for (const [query, expectedId] of cases) {
      const ids = filterPalette(commands, query).map((command) => command.id);
      expect(ids, `"${query}" did not reach ${expectedId}`).toContain(expectedId);
    }
  });

  it("routes every command to a settings URL", () => {
    for (const command of commands) {
      expect(command.path.startsWith("/settings?tab=")).toBe(true);
    }
  });

  it("agrees with the manifest's own search on which entries match", () => {
    for (const query of ["templates", "theme", "sound", "storage"]) {
      const paletteIds = new Set(
        filterPalette(commands, query)
          .filter((command) => command.id.startsWith("setting-"))
          .map((command) => command.id.slice("setting-".length)),
      );
      // The manifest's search is the narrower of the two (it does not match on
      // the tab/group hint), so everything it finds must be in the palette.
      for (const entry of searchSettingsEntries(query)) {
        expect(paletteIds, `palette missed ${entry.id} for "${query}"`).toContain(entry.id);
      }
    }
  });
});

/**
 * A machine-scoped setting on the hosted client writes to whichever machine the
 * active project tab is bound to. With no tab open there is no such machine, so
 * the control has nowhere to write — the same condition `hidden` describes.
 */
describe("web machine-scoped availability", () => {
  afterEach(() => {
    setWebMachineBindingResolver(null);
    delete (window as { __adeWebClient?: boolean }).__adeWebClient;
  });

  const machineEntryIds = () => new Set(
    SETTINGS_ENTRIES.filter((entry) => entry.web === "machine").map((entry) => entry.id),
  );

  it.each([
    { platform: "MacIntel", mac: true },
    { platform: "Win32", mac: false },
    { platform: "Linux x86_64", mac: false },
  ])("keeps every setting on the desktop ($platform), except web-only cards, macOS-only ones off a Mac, and ADE Cloud after a sign-out", async ({ platform, mac }) => {
    const spy = vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    try {
      const available = new Set(availableSettingsEntries().map((entry) => entry.id));
      expect(SETTINGS_ENTRIES.some((entry) => entry.webOnly)).toBe(true);
      expect(available.has("general.project-location")).toBe(mac);
      for (const entry of SETTINGS_ENTRIES) {
        // ADE Cloud is a machine every signed-in account has: its settings show before the server answers.
        expect(available.has(entry.id)).toBe(entry.webOnly !== true && (mac || entry.macOnly !== true));
      }
      const access: { state: string; enabled?: boolean } = { state: "signed_out" };
      (window as { ade?: unknown }).ade = { cloudAccess: { read: async () => access, onChanged: () => () => undefined } };
      const cloudSettingIds = SETTINGS_ENTRIES.filter(isAdeCloudSettingEntry).map((entry) => entry.id);
      expect(cloudSettingIds.length).toBeGreaterThan(0);
      window.dispatchEvent(new Event("focus"));
      await vi.waitFor(() => expect(availableSettingsEntries().some(isAdeCloudSettingEntry)).toBe(false));
      Object.assign(access, { state: "on", enabled: true });
      window.dispatchEvent(new Event("focus"));
      await vi.waitFor(() => expect(availableSettingsEntries().map((entry) => entry.id)).toEqual(expect.arrayContaining(cloudSettingIds)));
      delete (window as { ade?: unknown }).ade;
    } finally {
      spy.mockRestore();
    }
  });

  it("drops machine-scoped settings on web while no project tab is bound", () => {
    (window as { __adeWebClient?: boolean }).__adeWebClient = true;
    const available = new Set(availableSettingsEntries().map((entry) => entry.id));
    for (const id of machineEntryIds()) expect(available.has(id)).toBe(false);
  });

  it("restores them once a tab is bound", () => {
    (window as { __adeWebClient?: boolean }).__adeWebClient = true;
    setWebMachineBindingResolver(() => true);
    const available = new Set(availableSettingsEntries().map((entry) => entry.id));
    for (const id of machineEntryIds()) expect(available.has(id)).toBe(true);
  });
});

/**
 * Settings with no project open (the new-project screen's Settings button).
 * A project-scoped setting has nowhere to write there, so nav, search and the
 * palette must all drop it, and only the page that installed the mode may end
 * it.
 */
describe("standalone settings availability", () => {
  const isProjectScoped = (scope: string) => scope === "account-repo" || scope === "machine-repo";

  it("hides every project-scoped setting until its own page clears the mode", () => {
    const installed = () => true;
    setStandaloneSettingsResolver(installed);
    try {
      const available = availableSettingsEntries();
      expect(available.some((entry) => isProjectScoped(entry.scope))).toBe(false);
      expect(available.map((entry) => entry.id)).toEqual(
        SETTINGS_ENTRIES
          .filter((entry) => !entry.webOnly && !isProjectScoped(entry.scope) && (isMacPlatform() || !entry.macOnly))
          .map((entry) => entry.id),
      );
      expect(searchSettingsEntries("reset").map((entry) => entry.id)).toContain("general.reset");

      // Another page's cleanup must not end this page's mode.
      clearStandaloneSettingsResolver(() => true);
      expect(availableSettingsEntries().some((entry) => isProjectScoped(entry.scope))).toBe(false);
    } finally {
      clearStandaloneSettingsResolver(installed);
    }
    expect(availableSettingsEntries().some((entry) => isProjectScoped(entry.scope))).toBe(true);
  });

  it("keeps MCP_CATALOGUE_SETTINGS_INDEX in sync with MCP_CATALOGUE_ENTRIES", () => {
    const expected = MCP_CATALOGUE_ENTRIES
      .filter((entry) => !entry.native)
      .map((entry) => [entry.id, entry.name, entry.publisher]);
    expect(MCP_CATALOGUE_SETTINGS_INDEX).toEqual(expected);
  });
});
