import { accountRepoScopeKey } from "../../../shared/accountSettingsScope";
import { CTO_HOME_SETTING_KEY, isCtoHomeMachineRecord, type CtoHomeMachineRecord } from "../../../shared/ctoHomeMachine";
import type { RepositoryKeys } from "../../../shared/repositoryAliases";
import { repositoryKeysOnThisComputer } from "../../../../../ade-cli/src/services/projects/accountProjectAliases";

/**
 * The CTO's home record (`cto.homeMachine`, an account setting filed under
 * the repository's address) across a rename: read from every address the
 * machine that holds the checkout proved (`repositoryKeys`), the current one
 * first; written to the current one. The brain answers it for the desktop
 * (`cto_state.getHomeMachine` / `setHomeMachine`, pinned to the checkout's
 * machine) and the phone (`cto.getHomeMachine` / `setHomeMachine`), so no
 * client joins addresses on the account's list alone.
 */
export function ctoHomeKeys(origin: string | null | undefined, accountUserId: string | null | undefined): RepositoryKeys | null {
  const own = accountRepoScopeKey(origin);
  return own ? repositoryKeysOnThisComputer(own, accountUserId) : null;
}

/** The first proved address holding a home record wins: the current address first. */
export function readCtoHomeAcross(get: (scope: string, key: string) => unknown, keys: RepositoryKeys): CtoHomeMachineRecord | null {
  for (const scope of keys.read) {
    const value = get(scope, CTO_HOME_SETTING_KEY);
    if (isCtoHomeMachineRecord(value)) return value;
  }
  return null;
}
