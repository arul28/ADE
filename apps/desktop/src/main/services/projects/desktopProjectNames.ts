import path from "node:path";
import { ProjectRegistry } from "../../../../../ade-cli/src/services/projects/projectRegistry";
import { accountRepoScopeKey } from "../../../shared/accountSettingsScope";
import {
  decideProjectRecordName,
  PROJECT_RECORD_NAME_KEY,
  PROJECT_RECORD_NO_NAME,
  projectRecordNameValue,
  type ProjectRecordNameDecision,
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
 *   and one that names the new one show the same name. Clearing it writes
 *   "no name" under every proved address, so no machine keeps an old one. An
 *   address only the account list joins is never read or written here.
 * - Without one, or while the account can't take a name (signed out, a
 *   failed write): this computer's project list (`projects.json`) holds it,
 *   for a folder on this computer. A window shows it only while the account
 *   holds no value at all: the account's name, once written, wins everywhere,
 *   and so does an explicit "no name" (the folder's name shows). A later
 *   account write of a name replaces the "no name".
 *
 * The account call takes no pin: the account store is the account's, and
 * this computer's brain reaches it. Folder renames are a different action.
 */

type AccountSettingsPort = {
  get(scope: string, key: string): Promise<AccountSettingsResult<unknown>>;
  set(scope: string, key: string, value: unknown): Promise<AccountSettingsResult<null>>;
  remove(scope: string, key: string): Promise<AccountSettingsResult<null>>;
};

type LocalNames = {
  /** This computer's names for project folders (one read of the project list), null for a folder it doesn't know. */
  getMany(rootPaths: readonly string[]): Map<string, string | null>;
  /** Saves (or, with null, drops) this computer's name for a project folder. False when the folder isn't a project here. */
  set(rootPath: string, name: string | null): boolean;
};

export function projectNamesOnThisComputer(): LocalNames {
  return {
    // One read of the project list for every folder a window asks about.
    getMany: (rootPaths) => new Map(
      [...new ProjectRegistry().findAtRootPaths(rootPaths)].map(([root, record]) => [root, record?.displayName ?? null]),
    ),
    set: (rootPath, name) => {
      const registry = new ProjectRegistry();
      const record = registry.findAtRootPath(rootPath);
      if (!record) return false;
      registry.setDisplayName(record.projectId, name ?? path.basename(record.rootPath));
      return true;
    },
  };
}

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

  /** What the account says about the name; throws when a row it needs couldn't be read, so the window keeps what it shows. */
  const sharedName = async (keys: RepositoryKeys): Promise<ProjectRecordNameDecision> => {
    // Every proved address at once: usually one or two.
    const results = await Promise.all(keys.read.map((scope) => args.accountSettings.get(scope, PROJECT_RECORD_NAME_KEY)));
    const values = new Map<string, unknown>();
    for (const [index, scope] of keys.read.entries()) {
      const result = results[index]!;
      if (!result.ok) throw new Error(result.message || "The account's settings couldn't be read.");
      values.set(scope, result.value);
    }
    return decideProjectRecordName(keys.read, (scope) => values.get(scope));
  };

  const ownKeyFor = (target: { rootPath?: string | null; gitOriginUrl?: string | null; scope?: string | null }): string | null => {
    // This computer's folder: its origin as git says now, not as a window last saw it.
    if (target.rootPath) {
      try {
        return accountRepoScopeKey(args.readOriginUrl(target.rootPath));
      } catch {
        return null;
      }
    }
    if (target.gitOriginUrl) return accountRepoScopeKey(target.gitOriginUrl);
    return target.scope?.startsWith("repo:") ? target.scope : null;
  };

  /** One write per address; the first failure is the answer. */
  const writeAll = async (scopes: readonly string[], write: (scope: string) => Promise<AccountSettingsResult<null>>): Promise<string | null> => {
    const results = await Promise.all(scopes.map(async (scope) => {
      try {
        return await write(scope);
      } catch (error) {
        return { ok: false as const, unavailable: true as const, message: errorText(error) };
      }
    }));
    const failed = results.find((result) => !result.ok);
    return failed && !failed.ok ? failed.message || `${BRAND.NAME} couldn't reach your account.` : null;
  };

  return {
    /**
     * Shared names by repository scope (`repo:…`), and this computer's own
     * names by folder. A scope whose rows can't be read now is listed in
     * `unreadScopes`; the window keeps what it shows for it.
     */
    async read(request: { scopes: readonly string[]; roots: readonly string[] }): Promise<ProjectDisplayNames> {
      const byScope: Record<string, string> = {};
      const byRoot: Record<string, string> = {};
      const unreadScopes: string[] = [];
      const clearedScopes: string[] = [];
      const accountUserId = args.accountUserId();
      const scopes = [...new Set(request.scopes)].filter((scope) => scope.startsWith("repo:"));
      await Promise.all(scopes.map(async (scope) => {
        try {
          const decision = await sharedName(args.repositoryKeys(scope, accountUserId));
          if (decision.state === "name") byScope[scope] = decision.name;
          else if (decision.state === "none") clearedScopes.push(scope);
        } catch (error) {
          unreadScopes.push(scope);
          args.logger.warn("project.display_name_read_failed", { error: errorText(error) });
        }
      }));
      const roots = [...new Set(request.roots)];
      if (roots.length) {
        try {
          for (const [root, stored] of args.localNames.getMany(roots)) {
            // Read through the same rule as a write, so an old or hand-made entry can't carry control characters.
            const name = stored ? projectRecordNameValue(stored)?.name ?? null : null;
            if (name && name !== path.basename(root)) byRoot[root] = name;
          }
        } catch (error) {
          args.logger.warn("project.display_name_local_read_failed", { error: errorText(error) });
        }
      }
      return {
        byScope,
        byRoot,
        ...(unreadScopes.length ? { unreadScopes } : {}),
        ...(clearedScopes.length ? { clearedScopes } : {}),
      };
    },

    /**
     * Sets or (an empty name) clears a project's display name. A project
     * with a repository saves it to the account; signed out, or when the
     * account store can't take it, a folder on this computer keeps it here.
     * `forget` deletes the account's rows instead (the project left the account).
     */
    async set(request: ProjectDisplayNameSetArgs): Promise<ProjectDisplayNameSetResult> {
      const rootPath = request.rootPath?.trim() || null;
      const own = ownKeyFor({ rootPath, gitOriginUrl: request.gitOriginUrl, scope: request.scope });
      if (request.forget) {
        if (!own) return { saved: "this-computer", name: null };
        const accountUserId = args.accountUserId();
        if (accountUserId === null) throw new Error("You're signed out.");
        const keys = args.repositoryKeys(own, accountUserId);
        // An address a copy left on another computer still names keeps its row.
        const keep = new Set(request.keepScopes ?? []);
        const scopes = [...new Set([own, keys.write, ...keys.read])].filter((scope) => !keep.has(scope));
        const problem = await writeAll(scopes, (scope) => args.accountSettings.remove(scope, PROJECT_RECORD_NAME_KEY));
        if (problem) throw new Error(problem);
        return { saved: "account", name: null };
      }
      const value = request.name.trim() ? projectRecordNameValue(request.name) : null;
      if (request.name.trim() && !value) throw new Error("Type a name with at least one letter or number.");
      let accountProblem: string | null = null;
      if (own) {
        const accountUserId = args.accountUserId();
        if (accountUserId !== null) {
          const keys = args.repositoryKeys(own, accountUserId);
          // A name goes under the current address, which every read takes first.
          // "No name" goes under every proved address, so a computer that
          // proved only an older one doesn't keep showing the old name.
          accountProblem = await writeAll(value ? [keys.write] : [...new Set([keys.write, ...keys.read])], (scope) =>
            args.accountSettings.set(scope, PROJECT_RECORD_NAME_KEY, value ?? PROJECT_RECORD_NO_NAME));
          if (!accountProblem) {
            // The account holds the answer now: a name this computer kept
            // while it couldn't reach the account must not come back.
            if (rootPath) args.localNames.set(rootPath, null);
            return { saved: "account", name: value?.name ?? null };
          }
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
