/**
 * The MCP registry as one chat launch sees it on this machine.
 *
 * Read off the account settings cache at launch, so a server added in Settings
 * reaches the next chat with no restart and no network round trip, and a chat
 * launched offline still gets the servers this machine already knows about.
 */

import { registryMcpSupport, type CallerMcpServers } from "../../../shared/callerMcpServers";
import { BRAND } from "../../../shared/brand";
import { mcpRegistryToCallerServers, type McpRegistryWithheld } from "../../../shared/mcpRegistry";
import type { AgentChatProvider } from "../../../shared/types/chat";
import { readCachedMcpRegistry } from "../mcp/mcpRegistryCache";

export type McpRegistryLaunch = {
  /** The registry servers this provider can be handed here, or null when there are none. */
  servers: CallerMcpServers | null;
  /** `server: FIELD` for each secret value this machine does not hold. */
  missing: string[];
  /** Servers left out because this provider has no client for their transport. */
  unsupported: string[];
  /**
   * Servers held back because they want a browser sign-in this account does
   * not have (or that ran out): never handed over bare, since some agent CLIs
   * open a browser tab on every 401.
   */
  withheld: McpRegistryWithheld[];
};

const NONE: McpRegistryLaunch = { servers: null, missing: [], unsupported: [], withheld: [] };

export function resolveMcpRegistryForLaunch(args: {
  adeHome: string;
  projectRoot: string;
  provider: AgentChatProvider;
  /** One vault value by key, or null when this machine does not hold it. */
  readSecret: (vaultKey: string) => string | null;
}): McpRegistryLaunch {
  const support = registryMcpSupport(args.provider);
  // A provider with no MCP surface gets nothing, silently: the registry is
  // "every agent that can", not a reason to refuse a chat.
  if (!support) return NONE;
  const { cached } = readCachedMcpRegistry(args.adeHome, args.projectRoot);
  if (!cached?.servers.length) return NONE;
  const { servers: all, off } = cached;
  const blockedTransports: readonly string[] = support.unsupportedTransports;
  const unsupported = all.filter((server) => blockedTransports.includes(server.transport)).map((server) => server.name);
  const deliverable = all.filter((server) => !blockedTransports.includes(server.transport));
  const resolved = mcpRegistryToCallerServers(deliverable, off, args.readSecret);
  return { servers: resolved.servers, missing: resolved.missing, unsupported, withheld: resolved.withheld };
}

/**
 * What a chat is told about the registry servers it did not fully get: one
 * line per kind of gap, none when there is no gap.
 */
export function mcpRegistryLaunchNotices(registry: McpRegistryLaunch): string[] {
  return [
    ...(registry.missing.length
      ? [`These MCP servers started without a secret value this computer does not have (add it in Settings > Integrations > MCP servers): ${registry.missing.join(", ")}.`]
      : []),
    ...(registry.unsupported.length
      ? [`This provider cannot connect to these MCP servers, so they were left out: ${registry.unsupported.join(", ")}.`]
      : []),
    ...(registry.withheld.length
      ? [`${BRAND.NAME} held these MCP servers back from this chat until you sign in to them (Settings > Integrations > MCP servers): ${registry.withheld.map((entry) => entry.reason === "sign_in_expired" ? `${entry.server} (sign-in ran out)` : entry.server).join(", ")}.`]
      : []),
  ];
}
