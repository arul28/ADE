/**
 * Which settings an agent may change, which need the person's yes first, and
 * which only the person may change.
 *
 *  - **Agents can** change any setting in `settingValues.ts` with no `ask`,
 *    and the setup of the work (lane templates, test suites, automations).
 *  - **Agents ask** for the ones with an `ask` reason: a card in their chat.
 *  - **Only you** change the rest: sign-ins and keys, the account, and
 *    settings that have no row in `settingValues.ts` yet.
 *
 * A listed id must name a manifest entry, once: the iOS catalog generator
 * checks that in CI.
 *
 * This file is the WORDING and the chip's lock. The card and the refusals live
 * in the brain (`main/services/settings/settingValuesService.ts`,
 * `main/services/adeActions/actionPolicy.ts`). An agent's instructions are
 * never the boundary.
 */

import { MCP_CATALOGUE } from "./mcpCatalogue";
import { mcpCatalogueSettingsEntryId } from "./settingsManifest";
import { SETTING_ASK_REASONS, SETTING_VALUES } from "./settingValues";

export type SettingOwnerOnlyReason =
  | "publishing"
  | "sign-in"
  | "money"
  | "agent-reach"
  | "computer"
  | "data"
  | "preference";

export type SettingAgentAccess =
  | { agent: "can" }
  | { agent: "asks"; explanation: string }
  | { agent: "owner-only"; reason: SettingOwnerOnlyReason; explanation: string };

/** One plain line per reason: what the chip's card and `ade settings find` say. */
export const SETTING_OWNER_ONLY_EXPLANATION: Record<SettingOwnerOnlyReason, string> = {
  publishing: "It decides who can see your chats.",
  "sign-in": "It holds your sign-ins and keys.",
  money: "It spends or tracks your money.",
  "agent-reach": "It decides what agents may do on your computer.",
  computer: "It changes this computer itself.",
  data: "It can delete your work.",
  preference: "It is your preference.",
};

/** Settings an agent may change through another command than `daex settings set`. */
const AGENT_CAN_CHANGE: readonly string[] = [
  "lanes-git.lanes",
];

const OWNER_ONLY: Record<Exclude<SettingOwnerOnlyReason, "preference">, readonly string[]> = {
  publishing: [
    "lanes-git.pr-chat-transcripts",
  ],
  "sign-in": [
    "account.profile",
    "account.privateNetwork",
    "account.computers",
    "mcp.servers",
    "mcp.found",
    // Each quick setup adds a server with its keys or sign-in.
    ...MCP_CATALOGUE.filter((entry) => !entry.native).map((entry) => mcpCatalogueSettingsEntryId(entry.id)),
    "agents.providers",
    "agents.accounts",
    "agents.provider.claude",
    "agents.provider.codex",
    "agents.provider.cursor",
    "agents.provider.droid",
    "agents.provider.muse",
    "agents.provider.pi",
    "agents.provider.opencode",
    "agents.provider.qwen",
    "agents.provider.kimi",
    "agents.provider.grok",
    "agents.provider.copilot",
    "agents.provider.devin",
    "agents.provider.antigravity",
    "agents.harnesses",
    "integrations.github",
    "integrations.linear",
    "integrations.jira",
    "integrations.ade-cloud",
    "integrations.ade-cloud-sign-ins",
    // Saved logins and secrets: the person's vault, never an agent's to change.
    "passwords.logins",
    "passwords.secrets",
  ],
  money: [
    // What cloud machines spent, what unattended agents may spend, the optional cap.
    "integrations.ade-cloud-spending",
    "integrations.ade-cloud-agent-limits",
    // The plan (the Stripe subscription) and the size new lanes start at (its hours rate).
    "ade-cloud.plans",
    "ade-cloud.sizes",
    "agents.budget",
    "stats.usage",
    "chat.fast-mode",
    "chat.jev-zen-credit",
  ],
  "agent-reach": [
    "ade-mcp.server",
    "ade-mcp.connect",
    "ade-mcp.computers",
    "ade-mcp.connections",
    "general.browser-agent-access",
    "general.browser-auto-grant",
    "agents.scheduled-work",
  ],
  computer: [
    "general.background-service",
    "general.quit-confirmation",
    "storage.diagnostics",
    "general.about",
    "general.auto-updates",
    "general.update-other-machines",
    "general.ade-cli",
    "general.diagnostics-sharing",
    "general.reset",
    "general.keep-awake",
    "general.capture-gesture",
    // A key for the whole computer that opens the Work new-chat box and starts chats.
    "keyboard.quick-prompt",
    "general.project-location",
    "storage.project-health",
  ],
  data: [
    "storage.usage",
    "storage.chat-history",
    "storage.deleted-lane-chats",
    "storage.provider-history",
    "archive.items",
    "storage.recentlyDeleted",
    "storage.cleanups",
    "storage.lane-rules",
    "storage.archived-lanes",
    "storage.lane-build-output",
    "storage.session-lifecycle",
    "storage.project-files",
  ],
};

const ACCESS_BY_ID: ReadonlyMap<string, SettingAgentAccess> = (() => {
  const map = new Map<string, SettingAgentAccess>();
  for (const [reason, ids] of Object.entries(OWNER_ONLY) as Array<[SettingOwnerOnlyReason, readonly string[]]>) {
    for (const id of ids) map.set(id, { agent: "owner-only", reason, explanation: SETTING_OWNER_ONLY_EXPLANATION[reason] });
  }
  for (const entry of SETTING_VALUES) {
    map.set(entry.entryId, entry.ask ? { agent: "asks", explanation: SETTING_ASK_REASONS[entry.ask] } : { agent: "can" });
  }
  for (const id of AGENT_CAN_CHANGE) map.set(id, { agent: "can" });
  return map;
})();

const PREFERENCE: SettingAgentAccess = {
  agent: "owner-only",
  reason: "preference",
  explanation: SETTING_OWNER_ONLY_EXPLANATION.preference,
};

/** Whether an agent may change a setting. Anything not named above is the person's. */
export function settingAgentAccess(entryId: string): SettingAgentAccess {
  return ACCESS_BY_ID.get(entryId) ?? PREFERENCE;
}

/**
 * Whether a setting guards the person's work (publishing, sign-ins, money…):
 * the chip draws a lock. Preferences are also the person's, but a lock on
 * every Theme chip would stop meaning anything.
 */
export function settingIsProtected(entryId: string): boolean {
  const access = settingAgentAccess(entryId);
  return access.agent === "asks" || (access.agent === "owner-only" && access.reason !== "preference");
}

/**
 * Every id the lists name, repeats included. The iOS catalog generator checks
 * them against the manifest in CI, so a renamed or mistyped id fails the build
 * instead of silently turning an agent setting into the person's.
 */
export function listedSettingAgentAccessIds(): string[] {
  return [...AGENT_CAN_CHANGE, ...Object.values(OWNER_ONLY).flat()];
}

/**
 * The parts of the project config (`.ade/ade.yaml`, `.ade/local.yaml`) an agent
 * may change through `project_config.save`: the setup of the work. Any other
 * top-level key is the person's — PR chat transcripts (publishing), AI and
 * provider config, cleanup rules, link handling, issue trackers — and a new key
 * is the person's until it is added here.
 */
export const AGENT_EDITABLE_PROJECT_CONFIG_KEYS: ReadonlySet<string> = new Set([
  "version",
  "project",
  "testSuites",
  "laneOverlayPolicies",
  "automations",
  "environments",
  "git",
  "laneEnvInit",
  "laneTemplates",
  "defaultLaneTemplate",
]);

/** Which Settings card an owner-only config key is changed from, for the refusal's link. */
const PROJECT_CONFIG_KEY_SETTING: Readonly<Record<string, string>> = {
  github: "lanes-git.pr-chat-transcripts",
  ai: "agents.providers",
  providers: "agents.providers",
  laneCleanup: "storage.lane-rules",
  browser: "general.link-open-mode",
  issueTrackers: "integrations.jira-projects",
  linearSync: "integrations.linear",
};

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * The first owner-only key an agent's config save would change, or null when
 * every change is to the work setup. Compares the local layer
 * (`.ade/local.yaml`), the only one a save writes. A key that is absent on both
 * sides is unchanged; a key the save would drop counts as a change.
 */
export function ownerOnlyProjectConfigChange(
  current: Record<string, unknown>,
  candidate: Record<string, unknown>,
): { key: string; entryId: string | null } | null {
  for (const key of new Set([...Object.keys(current), ...Object.keys(candidate)])) {
    if (AGENT_EDITABLE_PROJECT_CONFIG_KEYS.has(key)) continue;
    if (stableJson(current[key]) === stableJson(candidate[key])) continue;
    return { key, entryId: PROJECT_CONFIG_KEY_SETTING[key] ?? null };
  }
  return null;
}
