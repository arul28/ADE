import { accountRepoScopeKey } from "../../../desktop/src/shared/accountSettingsScope";
import { ACCOUNT_PROJECT_MAX_ALIASES_PER_PROJECT } from "../accountProjects/contract";

/**
 * Every address of one repository on one account, for the cloud data a
 * repository keeps under its address as text (saved chats, kept lanes, a
 * project's computers, its automations). A repository renamed or moved on
 * GitHub keeps its rows under the old address, and two machines can read two
 * addresses of it at once.
 *
 * Only a project on the account's list (migration 0028) that is live and has
 * GitHub's repository id joins addresses: its addresses were each reported
 * with that id. A fork has its own id, so it is its own project and never
 * joins. Any other address stands alone, exactly as before.
 */
export type RepositoryAddresses = {
  /** `repo:github.com/o/n` keys: the asked one first, then the repository's current address and its other addresses. */
  scopes: string[];
  /** The same addresses as `github.com/o/n` (`normalizeGitRemoteIdentity`), in the same order. */
  identities: string[];
  /**
   * The repository's current address (`github.com/o/n`), as a machine last
   * reported it with the repository's id; null when no live project with an
   * id names the asked address. What a computer clones.
   */
  current: string | null;
};

/** Null when `raw` names no repository. One indexed read (`account_project_aliases` by account and address). */
export async function repositoryAddresses(db: D1Database, userId: string, raw: string | null | undefined): Promise<RepositoryAddresses | null> {
  const asked = accountRepoScopeKey(raw);
  if (!asked) return null;
  const rows = (await db.prepare(`
    select p.repo_key as current, other.repo_key as alias
      from account_project_aliases named
      join account_projects p on p.user_id = named.user_id and p.id = named.project_id
      join account_project_aliases other on other.user_id = p.user_id and other.project_id = p.id
     where named.user_id = ? and named.repo_key = ?
       and p.repo_id is not null and p.merged_into is null and p.removed_at is null
     order by other.repo_key
     limit ?
  `).bind(userId, asked, ACCOUNT_PROJECT_MAX_ALIASES_PER_PROJECT + 1).all<{ current: string; alias: string }>()).results ?? [];
  const current = rows[0]?.current.startsWith("repo:") ? rows[0].current : null;
  const scopes = [...new Set([asked, ...(current ? [current] : []), ...rows.map((row) => row.alias)])].filter((scope) => scope.startsWith("repo:"));
  return { scopes, identities: scopes.map(identityOf), current: current ? identityOf(current) : null };
}

const identityOf = (scope: string): string => scope.slice("repo:".length);

/** `column in (…)` over `values`, as one bound JSON list. */
export function inList(column: string, values: readonly string[]): { sql: string; bind: string } {
  return { sql: `${column} in (select value from json_each(?))`, bind: JSON.stringify(values) };
}

/**
 * The `project_key` values one project filter matches (saved chats, session
 * copies, Git summaries, mention menus): every address of the repository, or
 * exactly the given key when it names no repository with an id.
 */
export async function projectKeysOf(db: D1Database, userId: string, project: string): Promise<string[]> {
  const addresses = await repositoryAddresses(db, userId, project);
  return addresses && addresses.identities.length > 1 ? [...new Set([project, ...addresses.identities])] : [project];
}

/**
 * What a computer clones for a repository stored as `stored` (`github.com/o/n`): its current address when `stored`
 * is an address of a live project with GitHub's id (after a rename, the old name redirects only until someone takes
 * it), else exactly `stored`. Never an address the list names without an id.
 */
export async function cloneOriginOf(db: D1Database, userId: string, stored: string | null): Promise<string | null> {
  if (!stored) return null;
  const current = (await repositoryAddresses(db, userId, stored))?.current ?? null;
  return current && GITHUB_IDENTITY.test(current) ? current : stored;
}

const GITHUB_IDENTITY = /^github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+$/;

/**
 * The vault scopes a repository's connections (Linear, Jira), its CTO copy and its secret names are read from, the
 * first winning: the asked address first. Only an asker on the repository's current address (a live project with an
 * id) also reads its older addresses: an old address may name a different repository now (GitHub gives an old name
 * to whoever takes it), so it reads its own scope only. Null when `raw` names no repository.
 */
export async function connectionScopesOf(db: D1Database, userId: string, raw: string | null | undefined): Promise<string[] | null> {
  const addresses = await repositoryAddresses(db, userId, raw);
  if (!addresses) return null;
  const [asked] = addresses.scopes;
  return addresses.current && asked === `repo:${addresses.current}` ? addresses.scopes : [asked!];
}
