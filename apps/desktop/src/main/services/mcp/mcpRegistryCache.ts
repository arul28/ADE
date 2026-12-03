/**
 * The MCP registry as this computer last saved it, read off the account
 * settings cache: the one copy both a chat launch and Settings > Integrations > MCP servers
 * read, so the two can never disagree about which servers are on here.
 */

import path from "node:path";

import { ACCOUNT_SCOPE_ALL, accountDeviceSettingKey, accountRepoScopeKey } from "../../../shared/accountSettingsScope";
import {
  MCP_OFF_SETTING_KEY,
  MCP_SERVERS_SETTING_KEY,
  normalizeMcpOffList,
  normalizeMcpRegistry,
} from "../../../shared/mcpRegistry";
import { normalizeLocalProjectKey } from "../../../shared/whereScope";
import type { McpRegistryContext } from "../../../shared/types/mcpRegistry";
import { isAdeCloudComputer } from "../adeCloud/cloudComputerRules";
import { accountSettingsCacheValue, readAccountSettingsCache } from "../account/accountSettingsCacheFile";
import { repositoryKeysOnThisComputer } from "../../../../../ade-cli/src/services/projects/accountProjectAliases";
import { readGitOriginUrl } from "../projects/recentProjectSummary";
import { readMachineIdFile } from "../../../../../ade-cli/src/services/sync/machineIdFile";
import { readRelayMachineKey } from "../../../../../ade-cli/src/services/sync/syncCloudRelayStore";

/**
 * This computer's sync device id, or null when it has none yet.
 *
 * A read and nothing else: `getOrCreateLocalAccountMachineIdentity` would mint
 * an id for a computer that has none, which reading a list must never do.
 */
export function readLocalDeviceId(adeHome: string): string | null {
  return readMachineIdFile(path.join(adeHome, "secrets", "sync-device-id"));
}

/**
 * This computer's account directory machine key, read-only from its memoized
 * relay identity file (with `.bak` fallback, never mints a new identity).
 */
export function readLocalMachineKey(adeHome: string): string | null {
  return readRelayMachineKey(path.join(adeHome, "secrets"));
}

/**
 * Where this computer and this project file their "switched off here" lists,
 * and the servers and both lists as the settings cache holds them. `cached` is
 * null when there is no cache to read.
 */
export function readCachedMcpRegistry(adeHome: string, projectRoot: string | null): McpRegistryContext {
  const deviceOffKey = accountDeviceSettingKey(readLocalDeviceId(adeHome), MCP_OFF_SETTING_KEY);
  const machineKey = readLocalMachineKey(adeHome);
  const isCloud = isAdeCloudComputer();
  const own = projectRoot ? accountRepoScopeKey(readGitOriginUrl(projectRoot)) : null;
  const cache = readAccountSettingsCache(adeHome);
  const rows = cache?.rows ?? null;
  // The repository's keys: the list is saved to its current address and read
  // from every address this computer proved, the first holding one winning,
  // so a rename keeps the servers switched off here.
  const keys = own ? repositoryKeysOnThisComputer(own, cache?.accountUserId ?? null) : null;
  const localKey = !own && projectRoot ? normalizeLocalProjectKey(projectRoot) : null;
  // Only proved repository addresses (`keys.read`) may grant access under a
  // project scope. Unproved aliases (`keys.unproven`) can belong to a former
  // owner of a renamed URL and are only used below for off-lists (which narrow
  // access, never grant it).
  const projectKeys = keys
    ? [...new Set(keys.read.map((k) => k.trim().toLowerCase()).filter(Boolean))]
    : own
      ? [own.trim().toLowerCase()]
      : localKey
        ? [localKey]
        : [];
  const projectOff = (): unknown => {
    // An off-list only switches servers off, so the project's addresses this
    // computer has not proved count too, after the proved ones.
    for (const scope of [...(keys?.read ?? []), ...(keys?.unproven ?? [])]) {
      const value = accountSettingsCacheValue(rows!, scope, MCP_OFF_SETTING_KEY);
      if (value !== undefined) return value;
    }
    return undefined;
  };
  return {
    deviceOffKey,
    machineKey,
    isCloud,
    repoScope: keys?.write ?? own ?? null,
    projectKeys,
    cached: rows ? {
      servers: normalizeMcpRegistry(accountSettingsCacheValue(rows, ACCOUNT_SCOPE_ALL, MCP_SERVERS_SETTING_KEY)),
      off: {
        machine: deviceOffKey ? normalizeMcpOffList(accountSettingsCacheValue(rows, ACCOUNT_SCOPE_ALL, deviceOffKey)) : [],
        project: keys ? normalizeMcpOffList(projectOff()) : [],
      },
    } : null,
  };
}
