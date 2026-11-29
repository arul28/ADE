import path from "node:path";
import { accountRepoScopeKey } from "../../../shared/accountSettingsScope";
import {
  firstProjectRecordName,
  PROJECT_RECORD_NAME_KEY,
  PROJECT_RECORD_NO_NAME,
  projectRecordNameValue,
} from "../../../shared/projectRecord";
import type { RepositoryKeys } from "../../../shared/repositoryAliases";
import type { AccountSettingsResult } from "../../../shared/types/accountSettings";
import type { ProjectDisplayNames, ProjectDisplayNameSetArgs, ProjectDisplayNameSetResult } from "../../../shared/types/projectDisplayName";
import { BRAND } from "../../../shared/brand";

/**
 * A project's display name, as this computer's windows read and set it.
 *
 * - With a repository (a git origin): the name is the account's, the
 *   `project.name` row of the shared project record (`shared/projectRecord.ts`),
 *   so every machine of the account shows it. It is saved under the
 *   repository's current address when this computer proved it, and read from
 *   every address this computer proved, the current one first
 *   (`repositoryKeys`): a machine whose remote still names the old address
 *   and one that names the new one show the same name. An address only the
 *   account list joins is never read or written here.
 * - Without one: this computer's project list (`projects.json`) holds it, for
 *   a folder on this computer only.
 *
 * The account call takes no pin: the account store is the account's, and
 * this computer's brain reaches it. Folder renames are a different action.
 */

type AccountSettingsPort = {
  get(scope: string, key: string): Promise<AccountSettingsResult<unknown>>;
  set(scope: string, key: string, value: unknown): Promise<AccountSettingsResult<null>>;
};

type LocalNames = {
  /** This computer's name for a project folder, or null when it has none of its own. */
  get(rootPath: string): string | null;
  /** Saves (or, with null, drops) this computer's name for a project folder. False when the folder isn't a project here. */
  set(rootPath: string, name: string | null): boolean;
};

export function createDesktopProjectNames(args: {
  accountSettings: AccountSettingsPort;
  /** The folder's canonical origin URL (a cached git config read). */
  readOriginUrl: (projectRoot: string) => string | null;
  /** The signed-in account, or null. */
  accountUserId: () => string | null;
  repositoryKeys: (own: string, accountUserId: string | null) => RepositoryKeys;
  localNames: LocalNames;
  logger: { warn(event: string, data?: Record<string, unknown>): void };
}) {
  const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

  const keysFor = (own: string): RepositoryKeys => args.repositoryKeys(own, args.accountUserId());

  const sharedName = async (own: string): Promise<string | null> => {
    const values = new Map<string, unknown>();
    // Read in order and stop at the first key that holds a value: usually one read.
    for (const scope of keysFor(own).read) {
      const result = await args.accountSettings.get(scope, PROJECT_RECORD_NAME_KEY);
      if (!result.ok) return null;
      values.set(scope, result.value);
      if (result.value !== undefined && result.value !== null) break;
    }
    return firstProjectRecordName([...values.keys()], (scope) => values.get(scope));
  };

  const ownKeyFor = (target: { rootPath?: string | null; gitOriginUrl?: string | null }): string | null => {
    // This computer's folder: its origin as git says now, not as a window last saw it.
    if (target.rootPath) {
      try {
        return accountRepoScopeKey(args.readOriginUrl(target.rootPath));
      } catch {
        return null;
      }
    }
    return accountRepoScopeKey(target.gitOriginUrl ?? null);
  };

  return {
    /**
     * Shared names by repository scope (`repo:…`), and this computer's own
     * names by folder. A scope whose rows can't be read now is left out; the
     * window keeps what it shows.
     */
    async read(request: { scopes: readonly string[]; roots: readonly string[] }): Promise<ProjectDisplayNames> {
      const byScope: Record<string, string> = {};
      const byRoot: Record<string, string> = {};
      for (const scope of new Set(request.scopes)) {
        if (!scope.startsWith("repo:")) continue;
        try {
          const name = await sharedName(scope);
          if (name) byScope[scope] = name;
        } catch (error) {
          args.logger.warn("project.display_name_read_failed", { error: errorText(error) });
        }
      }
      for (const root of new Set(request.roots)) {
        try {
          const name = args.localNames.get(root);
          if (name && name !== path.basename(root)) byRoot[root] = name;
        } catch (error) {
          args.logger.warn("project.display_name_local_read_failed", { error: errorText(error) });
        }
      }
      return { byScope, byRoot };
    },

    /**
     * Sets or (an empty name) clears a project's display name. A project
     * with a repository saves it to the account; signed out, or when the
     * account store can't take it, a folder on this computer keeps it here.
     */
    async set(request: ProjectDisplayNameSetArgs): Promise<ProjectDisplayNameSetResult> {
      const value = request.name.trim() ? projectRecordNameValue(request.name) : null;
      if (request.name.trim() && !value) throw new Error("Type a name with at least one letter or number.");
      const rootPath = request.rootPath?.trim() || null;
      const own = ownKeyFor({ rootPath, gitOriginUrl: request.gitOriginUrl });
      let accountProblem: string | null = null;
      if (own) {
        const signedIn = args.accountUserId() !== null;
        if (signedIn) {
          const result = await args.accountSettings.set(keysFor(own).write, PROJECT_RECORD_NAME_KEY, value ?? PROJECT_RECORD_NO_NAME);
          if (result.ok) {
            // A cleared name is the folder's again here too (a name the CLI
            // saved on this computer must not come back).
            if (rootPath && !value) args.localNames.set(rootPath, null);
            return { saved: "account", name: value?.name ?? null };
          }
          accountProblem = result.message || `${BRAND.NAME} couldn't reach your account.`;
          args.logger.warn("project.display_name_account_write_failed", { error: accountProblem });
        } else {
          accountProblem = "You're signed out.";
        }
      }
      if (!rootPath) {
        throw new Error(own
          ? `${BRAND.NAME} couldn't save the name to your account. ${accountProblem ?? ""}`.trim()
          : "This project has no repository, so its name is kept on the computer that has its folder. Rename it there.");
      }
      if (!args.localNames.set(rootPath, value?.name ?? null)) {
        throw new Error(`${BRAND.NAME} doesn't know this folder as a project. Open it once, then try again.`);
      }
      return { saved: "this-computer", name: value?.name ?? null, ...(accountProblem ? { accountProblem } : {}) };
    },
  };
}

export type DesktopProjectNames = ReturnType<typeof createDesktopProjectNames>;
