/**
 * Pure model for the Settings › Machines › `<Computer>` "Connected apps" tile.
 *
 * Computes which Composio connections, MCP registry servers, and Mac native
 * apps are active on one computer — purely from account data plus optional
 * Mac status reads — without waking DAEX Cloud computers.
 */

import {
  composioCuratedApp,
  type ComposioConnectionRecord,
} from "../../../../shared/composioConnections";
import { matchMcpCatalogue } from "../../../../shared/mcpCatalogue";
import {
  MCP_TRANSPORT_LABEL,
  type McpRegistryServer,
} from "../../../../shared/mcpRegistry";
import {
  MAC_APPS_META,
  macAppNeedsAttention,
  type MacAppId,
  type MacAppStatus,
} from "../../../../shared/types/macAppsIntegration";
import {
  DEFAULT_WHERE_SCOPE,
  normalizeProjectsScope,
  normalizeWhereScope,
  whereAllowsMachine,
  type ProjectsScope,
} from "../../../../shared/whereScope";

export type ConnectedAppIconSpec =
  | { kind: "composio"; slug: string; name: string }
  | { kind: "mcp" }
  | { kind: "mac"; id: MacAppId };

export type ConnectedAppItem = {
  key: string;
  title: string;
  value: string | null;
  side: string | null;
  icon: ConnectedAppIconSpec;
  openAnchor: string;
};

/** Compact right-hand project scope label for a connected app row. */
export function projectsScopeSideLabel(scope: ProjectsScope | null | undefined): string | null {
  const proj = normalizeProjectsScope(scope);
  if (proj.mode === "only") {
    return proj.projects.length === 1 ? "1 project" : `${proj.projects.length} projects`;
  }
  if (proj.mode === "except" && proj.projects.length > 0) {
    return "Some projects";
  }
  return null;
}

export function connectedAppsForMachine(args: {
  machineKey: string | null;
  composioConnections: readonly ComposioConnectionRecord[];
  mcpServers: readonly McpRegistryServer[];
  mcpMachineOffNames: ReadonlySet<string>;
  macStatuses?: readonly MacAppStatus[];
}): { items: ConnectedAppItem[]; excludedCount: number } {
  const items: ConnectedAppItem[] = [];
  let excludedCount = 0;

  for (const conn of args.composioConnections) {
    if (conn.status !== "active") continue;
    const where = normalizeWhereScope(conn.where);
    if (!whereAllowsMachine(where, args.machineKey, false)) {
      excludedCount += 1;
      continue;
    }
    const appName = composioCuratedApp(conn.toolkitSlug)?.name ?? conn.toolkitSlug;
    const accountSub = conn.label && conn.label.toLowerCase() !== appName.toLowerCase()
      ? [conn.label, conn.accountHint].filter(Boolean).join(" · ")
      : (conn.accountHint ?? null);
    items.push({
      key: `composio:${conn.id}`,
      title: appName,
      value: accountSub,
      side: projectsScopeSideLabel(conn.projects),
      icon: { kind: "composio", slug: conn.toolkitSlug, name: appName },
      openAnchor: `app-${conn.toolkitSlug}`,
    });
  }

  for (const server of args.mcpServers) {
    if (!server.enabled) continue;
    const where = normalizeWhereScope(server.where ?? DEFAULT_WHERE_SCOPE);
    if (args.mcpMachineOffNames.has(server.name) || !whereAllowsMachine(where, args.machineKey, false)) {
      excludedCount += 1;
      continue;
    }
    const entry = matchMcpCatalogue(server);
    items.push({
      key: `mcp:${server.name}`,
      title: entry?.name || server.label || server.name,
      value: entry
        ? (server.label && server.label.toLowerCase() !== entry.name.toLowerCase() ? server.label : null)
        : (MCP_TRANSPORT_LABEL[server.transport] ?? null),
      side: projectsScopeSideLabel(server.projects),
      icon: { kind: "mcp" },
      openAnchor: entry ? `vendor-${entry.id}` : "mcp",
    });
  }

  for (const s of args.macStatuses ?? []) {
    if (!s.connected) continue;
    const meta = MAC_APPS_META[s.id as MacAppId];
    if (!meta) continue;
    items.push({
      key: `mac:${s.id}`,
      title: meta.name,
      value: macAppNeedsAttention(s)
        ? (s.access === "needs_full_disk_access" ? "Needs Full Disk Access" : "Needs attention")
        : "On this Mac",
      side: null,
      icon: { kind: "mac", id: s.id as MacAppId },
      openAnchor: `mac-${s.id}`,
    });
  }

  return { items, excludedCount };
}
