import fs from "node:fs";
import path from "node:path";
import { AdeExpectedError } from "../../../shared/expectedError";
import { EncryptedFileCredentialStore } from "../../../../../ade-cli/src/services/credentials/credentialStore";
import { getMachineAccountStores } from "../../../../../ade-cli/src/services/account/machineAccountStores";
import type { PasswordService } from "../../../../../ade-cli/src/services/passwords/passwordService";
import type { LegacySecretAdoption, ProjectSecretEntry } from "../../../../../ade-cli/src/services/passwords/passwordProjectSecrets";
import { accountRepoScopeKey, githubSlugUrl, isGitRemoteAddress } from "../../../shared/accountSettingsScope";
import { resolveAdeLayout } from "../../../shared/adeLayout";
import type { AccountStoreResult } from "../../../shared/types/accountStore";
import type { AccountVaultItem } from "../../../shared/types/accountVault";
import { SECRET_NAME_PATTERN, SECRET_NAME_RULE, SIGN_IN_CONFIG_SECRET_NAMES } from "../../../shared/types/passwords";
import type {
  ProjectSecretCopyArgs,
  ProjectSecretCopyResult,
  ProjectSecretDeleteArgs,
  ProjectSecretGetArgs,
  ProjectSecretsListResult,
  ProjectSecretSetArgs,
  ProjectSecretSummary,
  ProjectSecretValueResult,
} from "../../../shared/types/projectSecrets";
import { readGitConfigOriginUrl, readGitOriginUrl } from "../projects/recentProjectSummary";
import { BRAND } from "../../../shared/brand";
import type { AccountProjectView } from "../../../shared/accountProject";
import { ACCOUNT_PROJECT_FRESH_PROOF_MS, accountProjectStatePath, readAccountProjectState } from "../../../../../ade-cli/src/services/projects/accountProjectSync";
import { resolveMachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";

/**
 * A project's secrets, as its processes and `ade secrets` see them.
 *
 * They live in Passwords & Secrets (the account's vault, plus this computer's
 * own "this computer only" store): the secrets for every project, then this
 * project's own over them. This is the project-shaped view of that one store;
 * it keeps none of its own.
 *
 * It also moves secrets saved by the old per-project store (and its account
 * vault rows) into Passwords & Secrets, without saying anything.
 */

type Logger = {
  info?(message: string, meta?: Record<string, unknown>): void;
  warn?(message: string, meta?: Record<string, unknown>): void;
};

/** The account vault calls the move needs, to read and clear the old rows. */
export type LegacySecretVault = {
  list(scope?: string | null): Promise<AccountStoreResult<AccountVaultItem[]>>;
  get(scope: string, kind: string, key: string): Promise<AccountStoreResult<string | null>>;
  /** With `expectedRevision`, removes the row only while it is still the one read; `ok: false` when not removed. */
  remove(scope: string, kind: string, key: string, options?: { expectedRevision?: string }): Promise<{ ok: boolean }>;
  /** Pull the account's rows; the value is the sync status. Until a pull succeeds, the old rows count as unread. */
  sync?(options?: { maxAgeMs?: number }): Promise<AccountStoreResult<string | null>>;
};

export type ProjectSecretServiceOptions = {
  /**
   * The Passwords service of the runtime that owns this project. Only that
   * runtime moves old secrets in; without it, reads use the machine's shared
   * service and the move is left to the runtime.
   */
  getPasswordService?: () => PasswordService | null;
  /** The account vault, only to move old account rows across. */
  getAccountVault?: () => LegacySecretVault | null | undefined;
  logger?: Logger | null;
};

/** What one move did: secrets saved in the new place, and old ones still waiting. */
export type LegacySecretMoveResult = { moved: number; waiting: number; done: boolean };

/**
 * A project's key in Passwords & Secrets: its repository (so every clone on
 * every computer shares it), or, with no remote, this folder.
 */
export function projectSecretScopeForRoot(projectRoot: string): string {
  return repoScopeForRoot(projectRoot) ?? `path:${path.resolve(projectRoot)}`;
}

/**
 * The Passwords & Secrets key of the project `ade secrets copy --from` names:
 * a repository (`owner/name`, a GitHub URL or ssh address) by its key, else a
 * folder on this computer, which must exist.
 */
function copySourceScope(from: string): string {
  const repo = githubSlugUrl(from) ?? (isGitRemoteAddress(from) ? from : null);
  if (repo) {
    const scope = accountRepoScopeKey(repo);
    if (!scope) throw new AdeExpectedError(`${BRAND.NAME} can't read ${from} as a repository. Pass owner/repo or the project's folder.`, "user");
    return scope;
  }
  if (!path.isAbsolute(from)) throw new AdeExpectedError(`Pass the project's full folder path, or owner/repo: ${from} is neither.`, "user");
  if (!fs.existsSync(from)) throw new AdeExpectedError(`No folder at ${from} on this computer.`, "user");
  return projectSecretScopeForRoot(from);
}

/** The project's repository key, or null for a folder with no remote. */
function repoScopeForRoot(projectRoot: string): string | null {
  return accountRepoScopeKey(readGitOriginUrl(projectRoot));
}

/**
 * Where one project's own secrets are. A repository renamed or moved on
 * GitHub keeps its secrets: the account's project list (migration 0028)
 * holds every address of one repository, and this computer proves each
 * address it uses by GitHub's repository id at it (`projectSecretScopes`).
 */
export type ProjectSecretScopes = {
  /** This folder's own key (its origin's address). */
  own: string;
  /**
   * Where a new name is saved: the repository's current address when this
   * computer proved it, else `own`. A save never targets another address.
   */
  write: string;
  /**
   * The keys a read takes this project's secrets from, the first winning:
   * the repository's current address (when proved), this folder's own key,
   * then the repository's other proved addresses. An old address can fill a
   * name an earlier key lacks, never replace one, and every computer of the
   * repository orders the same keys the same way. Every one is proved here,
   * so a delete may clear them all.
   */
  read: readonly string[];
  /** The project's addresses this computer has not proved: never read, written or deleted here. */
  unproven: readonly string[];
  /**
   * False while this computer can't confirm the repository on the signed-in
   * account (signed out, the list not read yet, or this folder's repository
   * id not looked up, or too old for an old address): only this folder's own
   * key is read, as before, and `ade secrets list` says so.
   */
  aliasesKnown: boolean;
};

type RepoLookupFact = { repoId: number; foundAt: number | null };
type AccountProjectFacts = {
  /** The account the list belongs to. */
  userId: string | null;
  projects: AccountProjectView[] | null;
  /** GitHub's repository id at each address, and when GitHub last said so, as this computer looked it up. */
  lookups: ReadonlyMap<string, RepoLookupFact>;
};
type AccountProjectFactsCache = { file: string; stamp: string; facts: AccountProjectFacts };
/** The list as last parsed, until its file changes: a read of every process env would parse it again. */
let accountProjectFactsCache: AccountProjectFactsCache | null = null;

/**
 * The account's project list as this computer's brain last read it from the
 * account server, and the repository ids it looked up; null when there is no
 * such file. The file is rewritten by rename, so a new inode or change time
 * marks every write, whatever its size.
 */
function accountProjectFactsOnThisComputer(): AccountProjectFacts | null {
  const adeDir = resolveMachineAdeLayout().adeDir;
  const file = accountProjectStatePath(adeDir);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  const stamp = `${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
  const cached = accountProjectFactsCache;
  if (cached && cached.file === file && cached.stamp === stamp) return cached.facts;
  const state = readAccountProjectState(adeDir);
  const lookups = new Map<string, RepoLookupFact>();
  for (const [key, lookup] of Object.entries(state.repoLookups)) {
    if (typeof lookup?.repoId !== "number" || !Number.isSafeInteger(lookup.repoId) || lookup.repoId <= 0) continue;
    lookups.set(key, { repoId: lookup.repoId, foundAt: typeof lookup.foundAt === "number" ? lookup.foundAt : null });
  }
  const facts: AccountProjectFacts = { userId: state.userId, projects: state.cursor === null ? null : Object.values(state.projects), lookups };
  accountProjectFactsCache = { file, stamp, facts };
  return facts;
}

/**
 * The keys of a project whose own key is `own`, for the signed-in account
 * `accountUserId`. A `path:` key never joins anything. A `repo:` key joins
 * other addresses of an account project only when all of these hold:
 *
 * - the list is the signed-in account's (a list left by another account, or
 *   from before a sign-out, is not used);
 * - the project lists `own`, is on the account (not removed, not merged
 *   away) and has a GitHub repository id;
 * - this folder's own repository id, as this computer looked it up at its
 *   address, is that id; when `own` is not the project's current address,
 *   that answer is recent (`ACCOUNT_PROJECT_FRESH_PROOF_MS`), since GitHub
 *   can give an old name to a new repository at any time.
 *
 * Each other address joins only when this computer proved it the same way:
 * its own lookup of that address gives the project's id (recent, for an old
 * address). The account's list alone never admits an address: it can still
 * list an old name that a new repository took.
 */
export function projectSecretScopes(own: string, accountUserId: string | null): ProjectSecretScopes {
  const alone = (aliasesKnown: boolean, unproven: readonly string[] = []): ProjectSecretScopes =>
    ({ own, write: own, read: [own], unproven, aliasesKnown });
  if (!own.startsWith("repo:")) return alone(true);
  const facts = accountUserId ? accountProjectFactsOnThisComputer() : null;
  if (!facts?.projects || facts.userId !== accountUserId) return alone(false);
  const ownLookup = facts.lookups.get(own);
  if (!ownLookup) return alone(false);
  const project = facts.projects.find((row) =>
    row.mergedInto === null && row.removedAt === null && row.repoId === ownLookup.repoId && row.aliases.includes(own));
  if (!project) return alone(true);
  const now = Date.now();
  const fresh = (lookup: RepoLookupFact): boolean => lookup.foundAt !== null && lookup.foundAt > now - ACCOUNT_PROJECT_FRESH_PROOF_MS;
  const others = project.aliases.filter((alias) => alias !== own);
  // An old address whose answer is not recent proves nothing yet: the brain
  // asks GitHub again (`accountProjectSync`); until then, the own key only.
  if (own !== project.repoKey && !fresh(ownLookup)) return alone(false, others);
  const proved = (key: string): boolean => {
    const lookup = facts.lookups.get(key);
    if (!key.startsWith("repo:") || !lookup || lookup.repoId !== project.repoId) return false;
    return key === project.repoKey || fresh(lookup);
  };
  const write = project.aliases.includes(project.repoKey) && (project.repoKey === own || proved(project.repoKey)) ? project.repoKey : own;
  const read = [...new Set([write, own, ...others.filter((alias) => alias !== write && proved(alias)).sort()])];
  const unproven = others.filter((alias) => !read.includes(alias));
  return { own, write, read, unproven, aliasesKnown: true };
}

/** `projectSecretScopes` for a folder: Settings groups a project's secrets by these keys. */
export function projectSecretScopesForRoot(projectRoot: string, accountUserId: string | null): ProjectSecretScopes {
  return projectSecretScopes(projectSecretScopeForRoot(projectRoot), accountUserId);
}

const ALIASES_UNKNOWN_NOTE = `${BRAND.NAME} hasn't confirmed this repository on your account from this computer yet, `
  + "so secrets saved under its earlier names (before a rename or transfer) aren't included.";

/** The old store's files, under the project's `.ade/secrets`. */
const LEGACY_STORE_FILE = "project-secrets.v1.enc";
const LEGACY_KEY_FILE = ".project-secrets-key";
const LEGACY_INDEX_KEY = "__ade_project_secrets_index_v1";
const LEGACY_VALUE_PREFIX = "secret:";
const LEGACY_VAULT_KIND = "project_secret";
/** A pull of the account's rows this recent is fresh enough to read the old rows from. */
const LEGACY_VAULT_PULL_MAX_AGE_MS = 60_000;
/** How long a look that found no old store is trusted; see `openLegacyStore`. */
const LEGACY_ABSENT_RECHECK_MS = 60_000;

/** How long a read by name or a list waits for the account before answering from this computer's copy. */
const FRESH_READ_WAIT_MS = 3_000;
/** Reads within this long of the last account check answer from this computer's copy (a burst of reads asks once). */
const FRESH_READ_MAX_AGE_MS = 10_000;

/** One secret the old store held, from its file or the account's old rows. */
type LegacyEntry = { name: string; value: string; deviceOnly: boolean; updatedAt: string };
/**
 * A file entry, with where the old store said it came from: `source:
 * "account"` was pulled from `accountUserId`'s rows, so it is that account's
 * copy, not a secret this computer made.
 */
type LegacyFileEntry = LegacyEntry & { storage: "account" | "device"; source: string | null; accountUserId: string | null };
type LegacyVaultRead = {
  live: Array<LegacyEntry & { scope: string; revision?: string }>;
  /** When each deleted name was deleted, newest across both keys. */
  deletedAt: Map<string, string>;
};

const noopLogger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function normalizeSecretName(name: string | undefined | null): string {
  const normalized = typeof name === "string" ? name.trim() : "";
  if (!normalized) throw new AdeExpectedError("A secret needs a name.", "user");
  if (!SECRET_NAME_PATTERN.test(normalized)) throw new AdeExpectedError(SECRET_NAME_RULE, "user");
  return normalized;
}

function toSummary(entry: ProjectSecretEntry): ProjectSecretSummary {
  return {
    name: entry.name,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    valueLength: entry.value.length,
    storage: entry.deviceOnly ? "device" : "account",
  };
}

function listResult(entries: Map<string, ProjectSecretEntry>): ProjectSecretsListResult {
  return { secrets: [...entries.values()].map(toSummary).sort((a, b) => a.name.localeCompare(b.name)) };
}

function notFound(name: string): Error {
  return new AdeExpectedError(`No secret named ${name} for this project. \`ade secrets list\` shows the names.`, "user");
}

export function createProjectSecretService(projectRoot: string, options: ProjectSecretServiceOptions = {}) {
  const logger = options.logger ?? null;
  const passwords = (): PasswordService => {
    const service = options.getPasswordService?.() ?? getMachineAccountStores({ ...noopLogger, ...logger }).passwords;
    if (!service) throw new AdeExpectedError("Passwords & Secrets isn't available on this computer right now.", "environment");
    return service;
  };

  let warnedAliasesUnknown = false;
  /** This project's keys now, for the account signed in now (the origin and the account's list can change while it runs). */
  const scopes = (): ProjectSecretScopes => {
    const found = projectSecretScopesForRoot(projectRoot, passwords().accountUserId());
    if (!found.aliasesKnown && !warnedAliasesUnknown) {
      warnedAliasesUnknown = true;
      logger?.info?.("project_secret.aliases_unknown", { reason: "repository_not_confirmed" });
    }
    return found;
  };
  /** Where this project's new names are saved. */
  const accountScope = (): string => scopes().write;

  /**
   * Where a save of `name` goes: only ever this folder's own key or the
   * repository's current address, never another address (which a different
   * repository may hold now). A name this folder already keeps under its own
   * key, in the same place (the account, or this computer), is updated
   * there, so a checkout on an old address keeps its value where older apps
   * on that address read it. Anything else goes to the current address.
   */
  const saveScopeFor = (name: string, deviceOnly: boolean, keys: ProjectSecretScopes): string => {
    if (keys.own === keys.write) return keys.write;
    const entries = passwords().entriesSnapshot().filter((entry) => entry.name === name && entry.deviceOnly === deviceOnly);
    const atOwn = entries.some((entry) => entry.projectScope === keys.own);
    const atWrite = entries.some((entry) => entry.projectScope === keys.write);
    return atOwn && !atWrite ? keys.own : keys.write;
  };

  let lastAccountCheckAt = 0;
  /**
   * The project's secrets after asking the account what changed, so a secret
   * added on another computer a moment ago is there. A slow relay never holds
   * a read past `FRESH_READ_WAIT_MS`; the sync keeps going for the next read.
   */
  const freshFor = async (keys: readonly string[]): Promise<Map<string, ProjectSecretEntry>> => {
    const scope = { ordered: keys };
    const service = passwords();
    // Only the runtime that owns the project syncs: the machine's shared
    // service in another process would write the same Passwords cache.
    const shouldSync = Boolean(options.getPasswordService) && Date.now() - lastAccountCheckAt >= FRESH_READ_MAX_AGE_MS;
    if (shouldSync) lastAccountCheckAt = Date.now();
    // One deadline for the sync and the read (which can wait on the relay for
    // the vault key): past it, the answer is what this computer holds.
    const read = (async () => {
      if (shouldSync) {
        await service.sync().catch((error: unknown) => {
          logger?.warn?.("project_secret.fresh_sync_failed", { error: errorText(error) });
        });
      }
      return await service.secretsForProject(scope);
    })();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timedOut = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), FRESH_READ_WAIT_MS);
      timer.unref?.();
    });
    const settled = await Promise.race([read, timedOut]).finally(() => {
      if (timer) clearTimeout(timer);
    });
    if (settled) return settled;
    // The read keeps going for the next call; a late failure is only logged.
    read.catch((error: unknown) => logger?.warn?.("project_secret.fresh_read_failed", { error: errorText(error) }));
    return passwords().secretsSnapshot(scope);
  };
  const fresh = () => freshFor(scopes().read);
  const snapshot = () => passwords().secretsSnapshot({ ordered: scopes().read });

  const valueResult = (entries: Map<string, ProjectSecretEntry>, name: string): ProjectSecretValueResult => {
    const entry = entries.get(name);
    if (!entry) throw notFound(name);
    return { ...toSummary(entry), value: entry.value };
  };

  // ---- The move from the old per-project store ----------------------------

  const legacyPaths = () => {
    const secretsDir = resolveAdeLayout(projectRoot).secretsDir;
    const credentialsPath = path.join(secretsDir, LEGACY_STORE_FILE);
    return { credentialsPath, machineKeyPath: path.join(secretsDir, LEGACY_KEY_FILE), lockPath: `${credentialsPath}.lock` };
  };

  // One store object while the file exists: its reads are cached by the file's stat.
  let legacyStore: EncryptedFileCredentialStore | null = null;
  /**
   * Until when "no old store" is trusted without a new look. Most projects
   * never had one, or finished the move, and each secret read looked for the
   * file again. Only an older ADE writes this file, so a file it makes is seen
   * within this time.
   */
  let legacyAbsentUntil = 0;
  const openLegacyStore = (): EncryptedFileCredentialStore | null => {
    if (Date.now() < legacyAbsentUntil) return null;
    const paths = legacyPaths();
    if (!fs.existsSync(paths.credentialsPath)) {
      legacyStore = null;
      legacyAbsentUntil = Date.now() + LEGACY_ABSENT_RECHECK_MS;
      return null;
    }
    legacyStore ??= new EncryptedFileCredentialStore({ ...paths, projectRoot });
    return legacyStore;
  };

  /** Everything the old store holds on this computer, or null when there is no old store. */
  const readLegacyFile = (): LegacyFileEntry[] | null => {
    const store = openLegacyStore();
    if (!store) return null;
    const indexRaw = store.getSync(LEGACY_INDEX_KEY);
    // The store answers an unreadable file as empty; that is a failed read, not "no secrets".
    if (store.getLastReadState() === "unreadable") throw new Error(`${BRAND.NAME} couldn't read this project's old secrets file.`);
    const index = JSON.parse(indexRaw ?? "null") as {
      entries?: Record<string, { storage?: string; updatedAt?: string; source?: string; accountUserId?: string | null }>;
    } | null;
    const out: LegacyFileEntry[] = [];
    for (const [name, entry] of Object.entries(index?.entries ?? {})) {
      const value = store.getSync(`${LEGACY_VALUE_PREFIX}${name}`);
      if (!value || !SECRET_NAME_PATTERN.test(name)) continue;
      const storage = entry?.storage === "device" ? "device" : "account";
      out.push({
        name,
        value,
        storage,
        deviceOnly: storage === "device" || SIGN_IN_CONFIG_SECRET_NAMES.has(name),
        updatedAt: typeof entry?.updatedAt === "string" ? entry.updatedAt : new Date(0).toISOString(),
        source: typeof entry?.source === "string" ? entry.source : null,
        accountUserId: typeof entry?.accountUserId === "string" ? entry.accountUserId : null,
      });
    }
    return out;
  };

  /** One name out of the old store: moved in, deleted before it moved, or another account's copy. */
  const removeLegacyName = (name: string): boolean => {
    // A delete must not trust the "no old store" window: an older ADE could
    // have written the file during it, and the delete would leave that value
    // behind to be read again later. Look again, once.
    legacyAbsentUntil = 0;
    let removed = false;
    openLegacyStore()?.updateSync((values) => {
      const index = JSON.parse(values[LEGACY_INDEX_KEY] ?? "null") as { entries?: Record<string, unknown> } | null;
      if (!index?.entries?.[name]) return false;
      delete index.entries[name];
      values[LEGACY_INDEX_KEY] = JSON.stringify(index);
      delete values[`${LEGACY_VALUE_PREFIX}${name}`];
      removed = true;
      return true;
    });
    return removed;
  };

  const removeLegacyFile = (): void => {
    const { credentialsPath, machineKeyPath, lockPath } = legacyPaths();
    for (const file of [credentialsPath, machineKeyPath, lockPath]) fs.rmSync(file, { force: true });
    legacyStore = null;
    legacyAbsentUntil = Date.now() + LEGACY_ABSENT_RECHECK_MS;
  };

  /** The keys the old account rows for this repository sit under: its repository key and the SSH-alias key older ADE wrote. */
  const legacyVaultScopes = (canonical: string | null): Set<string> => {
    const scopes = new Set<string>();
    const alias = accountRepoScopeKey(readGitConfigOriginUrl(projectRoot));
    if (canonical) scopes.add(canonical);
    if (alias) scopes.add(alias);
    return scopes;
  };

  /**
   * The account's old rows for this repository (and the SSH-alias key older
   * ADE wrote), deleted ones included. Null while they cannot be read, or
   * when the account's rows could not be pulled just now: a stale copy could
   * miss a deletion another computer made.
   */
  const readLegacyVault = async (vault: LegacySecretVault, canonical: string | null): Promise<LegacyVaultRead | null> => {
    if (vault.sync) {
      const synced = await vault.sync({ maxAgeMs: LEGACY_VAULT_PULL_MAX_AGE_MS });
      if (!synced.ok || synced.value !== "ready") return null;
    }
    const scopes = legacyVaultScopes(canonical);
    const read: LegacyVaultRead = { live: [], deletedAt: new Map() };
    for (const scope of scopes) {
      const listed = await vault.list(scope);
      if (!listed.ok) return null;
      for (const item of listed.value) {
        if (item.scope !== scope || item.kind !== LEGACY_VAULT_KIND || !SECRET_NAME_PATTERN.test(item.key)) continue;
        if (item.deleted) {
          const known = read.deletedAt.get(item.key);
          if (!known || item.updatedAt > known) read.deletedAt.set(item.key, item.updatedAt);
          continue;
        }
        let value = item.value;
        if (typeof value !== "string") {
          const fetched = await vault.get(scope, LEGACY_VAULT_KIND, item.key);
          if (!fetched.ok) return null;
          value = fetched.value;
        }
        if (value) read.live.push({ scope, name: item.key, value, deviceOnly: false, updatedAt: item.updatedAt, revision: item.revision });
      }
    }
    return read;
  };

  let migrating: Promise<LegacySecretMoveResult> | null = null;
  /**
   * The move and a delete run one at a time: a delete during a move could
   * otherwise remove an old copy the move already read, and the move would
   * bring the name back.
   */
  let exclusive: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(run: () => Promise<T>): Promise<T> => {
    const next = exclusive.then(run, run);
    exclusive = next.catch(() => undefined);
    return next;
  };

  /**
   * Move the old store's secrets into Passwords & Secrets, without a word to
   * anyone. Safe to run every start and on several computers at once
   * (`adoptLegacySecret`): a name already there with a newer value is left
   * alone, one the account deleted stays deleted, and each old copy is removed
   * only once the new place holds its value (an account secret: once the
   * relay has it). Until then, processes read it from the old store. Account
   * secrets wait for sign-in; this-computer-only ones move at once.
   */
  const migrateLegacy = (): Promise<LegacySecretMoveResult> => {
    migrating ??= oneAtATime(async (): Promise<LegacySecretMoveResult> => {
      // Only the runtime that owns this project moves it: two processes
      // writing the same Passwords cache would lose each other's writes.
      const service = options.getPasswordService?.() ?? null;
      // Not done: the owning runtime still has to move them (reads use the old store until then).
      if (!service) return { moved: 0, waiting: 0, done: false };
      let file: LegacyFileEntry[] | null = null;
      try {
        file = readLegacyFile();
      } catch (error) {
        logger?.warn?.("project_secret.legacy_unreadable", { error: errorText(error) });
        return { moved: 0, waiting: 0, done: false };
      }
      const vault = options.getAccountVault?.() ?? null;
      const accountId = service.accountUserId();
      const status = await service.status();
      // Off means nothing moves: what moved would stop reaching processes. The
      // account's old rows are unread, so with a vault the move is not done.
      if (!status.enabled) return { moved: 0, waiting: file?.length ?? 0, done: !file?.length && !vault };
      const accountReady = Boolean(accountId) && status.signedIn;
      let vaultRead: LegacyVaultRead | null = null;
      const canonical = repoScopeForRoot(projectRoot);
      if (accountReady && vault) {
        vaultRead = await readLegacyVault(vault, canonical).catch((error: unknown) => {
          logger?.warn?.("project_secret.legacy_vault_unreadable", { error: errorText(error) });
          return null;
        });
      }
      // Done needs the account's old rows read too (signed out, or unreadable now: not yet).
      const vaultChecked = !vault || vaultRead !== null;
      if (!file?.length && !vaultRead?.live.length) {
        if (file) removeLegacyFile();
        return { moved: 0, waiting: 0, done: vaultChecked };
      }

      const scope = canonical ?? `path:${path.resolve(projectRoot)}`;
      // A project with no repository has no key shared across computers: its secrets stay here.
      const shared = Boolean(canonical);
      type Candidate = LegacyEntry & { vaultScope: string | null; revision?: string };
      const candidates: Candidate[] = [];
      /** File names to remove without moving: deleted in the account, or another account's copy. */
      const dropped: string[] = [];
      let waiting = 0;
      for (const entry of file ?? []) {
        if (entry.storage === "account") {
          if (!accountReady || (vault && !vaultRead)) {
            waiting += 1;
            continue;
          }
          const deletedAt = vaultRead?.deletedAt.get(entry.name);
          if ((entry.source === "account" && entry.accountUserId !== accountId) || (deletedAt && deletedAt > entry.updatedAt)) {
            dropped.push(entry.name);
            continue;
          }
        }
        candidates.push({ ...entry, deviceOnly: entry.deviceOnly || !shared, vaultScope: null });
      }
      /** Old account rows a newer deletion (under either key) replaced: removed, never moved. */
      const supersededRows: Array<{ scope: string; name: string; revision?: string }> = [];
      for (const entry of vaultRead?.live ?? []) {
        const deletedAt = vaultRead?.deletedAt.get(entry.name);
        if (deletedAt && deletedAt > entry.updatedAt) supersededRows.push({ scope: entry.scope, name: entry.name, revision: entry.revision });
        else candidates.push({ ...entry, deviceOnly: !shared, vaultScope: entry.scope });
      }
      if (accountReady) await service.sync().catch((error: unknown) => {
        // What other computers moved or deleted first, so this one neither duplicates nor brings back a secret.
        logger?.warn?.("project_secret.legacy_pull_failed", { error: errorText(error) });
      });

      let moved = 0;
      const adopted: Array<{ entry: Candidate; result: LegacySecretAdoption }> = [];
      // Newest first, so a name in both the file and the account lands with its latest value.
      for (const entry of candidates.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
        if (!entry.deviceOnly && !accountReady) {
          waiting += 1;
          continue;
        }
        if (service.accountUserId() !== accountId) return { moved, waiting: waiting + 1, done: false };
        const result = await service.adoptLegacySecret({ name: entry.name, value: entry.value, projectScope: scope, deviceOnly: entry.deviceOnly, updatedAt: entry.updatedAt });
        if (result.outcome === "saved") moved += 1;
        adopted.push({ entry, result });
      }
      const accountItems = adopted.flatMap(({ entry, result }) => (result.id ? [{ id: result.id, updatedAt: entry.updatedAt }] : []));
      if (accountItems.length) await service.sync().catch((error: unknown) => {
        logger?.warn?.("project_secret.legacy_sync_failed", { error: errorText(error) });
      });
      const uploaded = await service.uploadedIds(accountItems);
      // Signed out or switched account while this ran: leave every old copy for the next run.
      if (service.accountUserId() !== accountId) return { moved, waiting: waiting + adopted.length, done: false };

      /** Remove one old account row only while it is the one read; a row changed since stays for the next run. */
      const removeVaultRow = async (scope: string, name: string, revision: string | undefined): Promise<boolean> => {
        const removed = await vault?.remove(scope, LEGACY_VAULT_KIND, name, revision ? { expectedRevision: revision } : undefined);
        return removed?.ok === true;
      };
      for (const row of supersededRows) {
        if (!(await removeVaultRow(row.scope, row.name, row.revision))) waiting += 1;
      }
      const doneFileNames = new Set(dropped);
      for (const { entry, result } of adopted) {
        if (result.id !== null && !uploaded.has(result.id)) {
          waiting += 1;
          continue;
        }
        if (!entry.vaultScope) doneFileNames.add(entry.name);
        else if (!(await removeVaultRow(entry.vaultScope, entry.name, entry.revision))) waiting += 1;
      }
      if (file?.length && file.every((entry) => doneFileNames.has(entry.name))) removeLegacyFile();
      else for (const name of doneFileNames) removeLegacyName(name);
      if (moved || waiting) logger?.info?.("project_secret.legacy_moved", { moved, waiting });
      return { moved, waiting, done: waiting === 0 && vaultChecked };
    }).catch((error: unknown): LegacySecretMoveResult => {
      logger?.warn?.("project_secret.legacy_move_failed", { error: errorText(error) });
      return { moved: 0, waiting: 0, done: false };
    }).finally(() => {
      migrating = null;
    });
    return migrating;
  };

  /**
   * What the old store still holds that this computer may use now: an entry
   * pulled from an account is that account's, and only while it is signed in.
   * `accountFree` leaves those out without asking who is signed in (sign-in's
   * own config, which that question would read again).
   */
  const usableLegacy = (accountFree = false): LegacyFileEntry[] | null => {
    const entries = readLegacyFile();
    if (!entries?.some((entry) => entry.source === "account")) return entries;
    const accountId = accountFree ? null : passwords().accountUserId();
    return entries.filter((entry) => entry.source !== "account" || entry.accountUserId === accountId);
  };

  let warnedUnreadable = false;
  /**
   * `current`, plus what only the old store still holds: until it has moved
   * in (account secrets wait for sign-in), a process still gets it. An old
   * entry is this project's own, so it wins over a secret for every project,
   * never over this project's. A file that cannot be read adds nothing, and
   * is said once.
   */
  const withLegacy = (current: Map<string, ProjectSecretEntry>): Map<string, ProjectSecretEntry> => {
    let legacy: LegacyEntry[] | null = null;
    try {
      legacy = usableLegacy();
    } catch (error) {
      if (!warnedUnreadable) logger?.warn?.("project_secret.legacy_unreadable", { error: errorText(error) });
      warnedUnreadable = true;
    }
    if (!legacy?.length) return current;
    const out = new Map(current);
    for (const entry of legacy) {
      if (out.has(entry.name) && out.get(entry.name)!.projectScope !== null) continue;
      out.set(entry.name, {
        id: `legacy:${entry.name}`,
        name: entry.name,
        value: entry.value,
        projectScope: accountScope(),
        deviceOnly: entry.deviceOnly,
        createdAt: entry.updatedAt,
        updatedAt: entry.updatedAt,
      });
    }
    return out;
  };

  /** A name from what this computer holds, else from the old store while it still exists. */
  const valueOrLegacy = (current: Map<string, ProjectSecretEntry>, name: string, accountFree = false): ProjectSecretValueResult => {
    // A read that fails is thrown as itself, never as "not found": a caller
    // that remembers answers must not remember "none" for a disk hiccup.
    const known = current.get(name);
    if (known && known.projectScope !== null) return valueResult(current, name);
    const legacy = usableLegacy(accountFree)?.find((entry) => entry.name === name);
    if (!legacy) {
      if (known) return valueResult(current, name);
      throw notFound(name);
    }
    return {
      name,
      value: legacy.value,
      createdAt: legacy.updatedAt,
      updatedAt: legacy.updatedAt,
      valueLength: legacy.value.length,
      storage: legacy.deviceOnly ? "device" : "account",
    };
  };

  const processValues = (entries: Map<string, ProjectSecretEntry>): Record<string, string> =>
    Object.fromEntries([...withLegacy(entries).values()].map((entry) => [entry.name, entry.value]));

  /** A list, saying so when the repository's other addresses could not be read. */
  const listWithNote = (entries: Map<string, ProjectSecretEntry>): ProjectSecretsListResult => {
    const result = listResult(withLegacy(entries));
    return scopes().aliasesKnown ? result : { ...result, note: ALIASES_UNKNOWN_NOTE };
  };

  return {
    accountScope,

    /** What this computer already holds, without waiting (process env, webhook checks). */
    list(): ProjectSecretsListResult {
      return listWithNote(snapshot());
    },

    /**
     * By name, without waiting. Until the old per-project store has moved in,
     * a name only it holds is read from it, so nothing that starts before the
     * move (a webhook check) loses a value.
     */
    get(args: ProjectSecretGetArgs): ProjectSecretValueResult {
      return valueOrLegacy(snapshot(), normalizeSecretName(args?.name));
    },

    /**
     * Sign-in's account server (`SIGN_IN_CONFIG_SECRET_NAMES`): this
     * computer's own secrets, then the old store, never the account's vault.
     * It is read before anyone is signed in, and asking the account who is
     * signed in would read it again.
     */
    getSignInConfig(args: ProjectSecretGetArgs): ProjectSecretValueResult {
      // This folder's own key only: joining its repository's other addresses
      // needs the signed-in account, the question this read must not ask.
      return valueOrLegacy(passwords().deviceSecretsSnapshot(projectSecretScopeForRoot(projectRoot)), normalizeSecretName(args?.name), true);
    },

    /** The same after asking the account what changed. */
    async listFresh(): Promise<ProjectSecretsListResult> {
      return listWithNote(await fresh());
    },

    async getFresh(args: ProjectSecretGetArgs): Promise<ProjectSecretValueResult> {
      const name = normalizeSecretName(args?.name);
      return valueOrLegacy(await fresh(), name);
    },

    /**
     * Save for this project, under its own key or its repository's current
     * address, never another address (`saveScopeFor`).
     * `storage` picks the place; without it, a name this computer already
     * keeps for itself (under any address of the repository) stays there, and
     * anything else goes to the account (or this computer while nobody is
     * signed in).
     */
    async set(args: ProjectSecretSetArgs): Promise<ProjectSecretSummary> {
      const name = normalizeSecretName(args?.name);
      const value = typeof args?.value === "string" ? args.value : "";
      if (!value.length) throw new AdeExpectedError(`${name} needs a value.`, "user");
      const service = passwords();
      const status = await service.status();
      if (!status.enabled) {
        throw new AdeExpectedError("Passwords & Secrets is off here. The person can turn it on in Settings › Passwords & Secrets.", "user");
      }
      const keys = scopes();
      // This computer's own copy wins over the account's, so a name it keeps
      // for itself under an earlier address stays on this computer.
      const keptHere = (() => {
        const current = snapshot().get(name);
        return Boolean(current?.deviceOnly && current.projectScope !== null);
      })();
      const deviceOnly = args?.storage === "device" ? true : args?.storage === "account" ? false : !status.signedIn || keptHere ? true : undefined;
      const target = saveScopeFor(name, deviceOnly === true, keys);
      // Saved to the account on purpose, this computer's own copies under the
      // repository's other addresses go too: they would keep winning here.
      await service.saveSecret({ name, value, projectScope: target, deviceOnly, aliasScopes: keys.read.filter((key) => key !== target) });
      // From what this computer holds: the save just put it there, and a read
      // that asks the account could fail after the save worked.
      const saved = snapshot().get(name);
      if (!saved) throw notFound(name);
      return toSummary(saved);
    },

    /**
     * Delete this project's own secret by name: its account copy and this
     * computer's copy, under every address of its repository, or an older
     * copy would come back (a secret for every project is left alone).
     * `confirmName` repeats the name, so a stray call can't delete one.
     */
    async delete(args: ProjectSecretDeleteArgs): Promise<{ deleted: boolean; name: string; keptUnder?: string[] }> {
      const name = normalizeSecretName(args?.name);
      const confirmName = typeof args?.confirmName === "string" ? args.confirmName.trim() : "";
      if (confirmName !== name) throw new AdeExpectedError(`Deleting ${name} needs confirmName set to the same name.`, "user");
      const service = passwords();
      const where = scopes();
      const keys = new Set(where.read);
      return await oneAtATime(async () => {
        // The old store's copies first (its file and its account rows), or the
        // name would come back from them. A failure here stops the delete before
        // anything else changes, so it is never reported done while one remains.
        let deleted = removeLegacyName(name);
        const vault = options.getAccountVault?.() ?? null;
        if (vault && service.accountUserId()) {
          for (const legacyScope of legacyVaultScopes(repoScopeForRoot(projectRoot))) {
            const listed = await vault.list(legacyScope);
            if (!listed.ok) throw new AdeExpectedError(`${BRAND.NAME} couldn't check the account's old copies of ${name}. Try again in a moment.`, "environment");
            const live = listed.value.find((item) => item.scope === legacyScope && item.kind === LEGACY_VAULT_KIND && item.key === name && !item.deleted);
            if (live) {
              const removed = await vault.remove(legacyScope, LEGACY_VAULT_KIND, name, live.revision ? { expectedRevision: live.revision } : undefined);
              if (!removed.ok) throw new AdeExpectedError(`${BRAND.NAME} couldn't remove the account's old copy of ${name}: it changed. Try again.`, "environment");
            }
          }
        }
        // Oldest first: a delete that fails partway leaves only newer copies,
        // so it never brings back an older value (a key since rotated).
        const copies = (await service.allSecretEntries())
          .filter((entry) => entry.name === name && entry.projectScope !== null && keys.has(entry.projectScope))
          .sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0));
        for (const entry of copies) deleted = (await service.remove(entry.id)) || deleted;
        // A copy under an address this computer has not proved is left alone
        // (another repository may hold that address now); say where it is.
        const keptUnder = [...new Set(passwords().entriesSnapshot()
          .filter((entry) => entry.name === name && entry.projectScope !== null && where.unproven.includes(entry.projectScope))
          .map((entry) => entry.projectScope as string))];
        return keptUnder.length ? { deleted, name, keptUnder } : { deleted, name };
      });
    },

    /**
     * Copy another project's own secrets into this one in one call (`ade
     * secrets copy --from`). `from` is that project's folder on this computer
     * or its repository (`owner/name`, a GitHub URL). Every check runs before
     * the first write: a name `names` asks for that the other project lacks
     * stops the copy with nothing written. A name this project already has
     * is skipped and reported, unless `overwrite`. Each secret keeps its
     * place (the account, or this computer only). Never returns a value.
     */
    async copyFrom(args: ProjectSecretCopyArgs): Promise<ProjectSecretCopyResult> {
      const from = typeof args?.from === "string" ? args.from.trim() : "";
      if (!from) throw new AdeExpectedError("Name the project to copy from: its folder on this computer, or owner/repo.", "user");
      // Both projects by every address of their repositories.
      const ownScopes = scopes();
      const sourceScopes = projectSecretScopes(copySourceScope(from), passwords().accountUserId());
      const sourceKeys = sourceScopes.read;
      const ownKeys = ownScopes.read;
      if (sourceKeys.some((key) => ownKeys.includes(key))) throw new AdeExpectedError("That is this project, so there is nothing to copy.", "user");
      // A list that names nothing is a mistake, never "copy them all": only no list copies all.
      if (Array.isArray(args?.names) && !args.names.length) throw new AdeExpectedError("Name at least one secret to copy, or leave out names to copy them all.", "user");
      const only = Array.isArray(args?.names)
        ? [...new Set(args.names.map((name) => normalizeSecretName(typeof name === "string" ? name : "")))]
        : null;
      const overwrite = args?.overwrite === true;
      const service = passwords();
      const status = await service.status();
      if (!status.enabled) {
        throw new AdeExpectedError("Passwords & Secrets is off here. The person can turn it on in Settings › Passwords & Secrets.", "user");
      }
      return await oneAtATime(async () => {
        // The account whose secrets are read is the one every write must go to.
        const accountId = service.accountUserId();
        // The other project's own secrets: those for every project are already this one's.
        const source = new Map([...(await freshFor(sourceKeys)).values()]
          .filter((entry) => entry.projectScope !== null && sourceKeys.includes(entry.projectScope))
          .map((entry) => [entry.name, entry] as const));
        if (source.size === 0) {
          throw new AdeExpectedError(`${from} has no secrets of its own on this computer's ${BRAND.NAME}. Check the folder or owner/repo.`, "user");
        }
        const missing = only?.filter((name) => !source.has(name)) ?? [];
        if (missing.length) {
          throw new AdeExpectedError(`${from} has no secret named ${missing.join(", ")}. Nothing was copied.`, "user");
        }
        const picked = (only ?? [...source.keys()].sort((a, b) => a.localeCompare(b))).map((name) => source.get(name)!);
        const own = new Set([...(await freshFor(ownKeys)).values()]
          .filter((entry) => entry.projectScope !== null && ownKeys.includes(entry.projectScope))
          .map((entry) => entry.name));
        // What the old store still holds is this project's own too: reads show it until it moves.
        try {
          for (const entry of usableLegacy() ?? []) own.add(entry.name);
        } catch (error) {
          // Unreadable, it adds nothing to reads either (`withLegacy`).
          logger?.warn?.("project_secret.legacy_unreadable", { error: errorText(error) });
        }
        const result: ProjectSecretCopyResult = { from, copied: [], replaced: [], skipped: [] };
        for (const entry of picked) {
          if (own.has(entry.name) && !overwrite) {
            result.skipped.push(entry.name);
            continue;
          }
          // Signed out or switched account since the read: the next write would land in another account.
          const current = await service.status();
          if (service.accountUserId() !== accountId) {
            const done = [...result.copied, ...result.replaced];
            throw new AdeExpectedError(
              `The signed-in account changed while copying, so ${entry.name} was not copied${done.length ? ` (${done.join(", ")} copied before it)` : " (nothing was copied)"}. `
              + "Run the same command again.",
              "user",
            );
          }
          // Signed out, nothing can go to the account: this computer keeps it.
          const deviceOnly = entry.deviceOnly || !current.signedIn;
          const target = saveScopeFor(entry.name, deviceOnly, ownScopes);
          try {
            await service.saveSecret({
              name: entry.name,
              value: entry.value,
              projectScope: target,
              deviceOnly,
              // An account copy also clears this computer's own copies under
              // the other addresses, which would keep winning over it.
              aliasScopes: ownKeys.filter((key) => key !== target),
            });
          } catch (error) {
            const done = [...result.copied, ...result.replaced];
            throw new AdeExpectedError(
              `Copying ${entry.name} failed: ${errorText(error)}${done.length ? ` (${done.join(", ")} copied before it)` : " (nothing was copied)"}. `
              + "Run the same command again: it skips what is already here.",
              "environment",
            );
          }
          (own.has(entry.name) ? result.replaced : result.copied).push(entry.name);
        }
        return result;
      });
    },

    /** The values a process this project starts gets, from what this computer already holds. */
    valuesForProcess(): Record<string, string> {
      return processValues(snapshot());
    },

    /** The same after asking the account what changed (`ade secrets exec`). */
    async valuesForProcessFresh(): Promise<Record<string, string>> {
      return processValues(await fresh());
    },

    migrateLegacy,
  };
}

export type ProjectSecretService = ReturnType<typeof createProjectSecretService>;
