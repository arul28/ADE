/**
 * A `gh` CLI login for github.com follows the owner's ADE account to every
 * machine, with no question to the user (owner decision, account-owned
 * projects plan, decision 1).
 *
 * The vault item is account-wide and separate from the pasted token's: scope
 * `all`, kind `integration`, key `github-cli`. A separate key means a pasted
 * token and a `gh` login never overwrite each other, and an older ADE (which
 * reads only key `github`) ignores this item. Its value is one of:
 *
 *   { v: 1, token }        the account's copy of a `gh` login
 *   { v: 1, removed: true } the person took the `gh` login off the account;
 *                           no machine shares one again until asked to
 *
 * A machine that adopts the account's copy keeps it in the machine credential
 * store under `github.ghAccountToken.v1`, which only ever holds an account
 * copy. It is never written to `gh`'s own `hosts.yml` or keychain, and never
 * to a clone's `.git/config`: ADE hands it to git per command only.
 *
 * Which machine owns the account's copy: the machine that most recently
 * published a NEW `gh` login. A machine publishes only when the account has
 * no copy, or when its own login changed since its last publish (it records a
 * digest of what it published). A machine whose login has not changed never
 * overwrites another machine's newer copy, so two machines with different
 * `gh` users write once each and then stop: no loop. A `gh` logout releases
 * the account's copy only on the machine that published it (the copy's digest
 * equals its own published digest); another machine with a `gh` login then
 * takes over on its next vault tick.
 *
 * No timer and no repeated request of its own: it runs on the vault ticks
 * that already exist and when a GitHub status read sees a different `gh`
 * token. The `gh` lookup is the service's own cached one, and it runs again
 * only when `gh`'s `hosts.yml` changed (a `gh auth login` or `logout`
 * rewrites it), so a steady machine starts no new `gh` process.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SyncCredentialStore } from "../../../../../ade-cli/src/services/credentials/credentialStore";
import { ghConfigDir } from "../../../../../ade-cli/src/services/credentials/ghConfigDir";
import { ACCOUNT_SCOPE_ALL } from "../../../shared/accountSettingsScope";
import type { GitHubAccountCredentialState } from "../../../shared/types/git";
import type { AccountVaultBridge } from "../account/accountVaultBridge";
import { readAccountVaultItem, safeVault } from "../account/accountVaultRead";
import { describeVaultFailure } from "../account/vaultWrite";
import { ACCOUNT_GITHUB_VAULT_KIND, GITHUB_CLI_VAULT_KEY } from "./accountGithubTokenItem";
import { BRAND } from "../../../shared/brand";

/** The account's copy of a `gh` login, adopted on this machine. Holds nothing else. */
export const GITHUB_GH_ACCOUNT_TOKEN_KEY = "github.ghAccountToken.v1";
/** The account user id the adopted copy belongs to. */
const GITHUB_GH_ACCOUNT_OWNER_KEY = "github.ghAccountToken.owner.v1";
/** `<accountUserId>:<sha256>` of the `gh` token this machine last published. */
const GITHUB_GH_ACCOUNT_PUBLISHED_KEY = "github.ghAccountToken.published.v1";
/** JSON list of account user ids whose shared `gh` login this computer opted out of using. */
const GITHUB_GH_ACCOUNT_OFF_HERE_KEY = "github.ghAccountToken.offHere.v1";
const OFF_HERE_MAX_ACCOUNTS = 32;
export const GITHUB_GH_VAULT_KIND = ACCOUNT_GITHUB_VAULT_KIND;
export const GITHUB_GH_VAULT_KEY = GITHUB_CLI_VAULT_KEY;

function defaultIsCloudComputer(): boolean {
  return Boolean((process.env.DAEX_CLOUD_INSTANCE_ID || process.env.ADE_CLOUD_INSTANCE_ID)?.trim());
}

function decodeOffHereUserIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const entry of parsed) {
      if (typeof entry === "string" && entry.trim() && !out.includes(entry.trim())) {
        out.push(entry.trim());
      }
    }
    return out.slice(-OFF_HERE_MAX_ACCOUNTS);
  } catch {
    return [];
  }
}

const VAULT_UNAVAILABLE_MESSAGE =
  `${BRAND.NAME}'s background service isn't running on this computer, so the account can't be changed right now.`;
const ACCOUNT_CHANGED_MESSAGE = `Your ${BRAND.NAME} account changed while ${BRAND.NAME} was saving. Try again.`;
const VAULT_WRITE_FAILED_MESSAGE = "The account could not be changed. Try again.";

/** Variables `gh auth token` prints in place of the stored login. */
const ENVIRONMENT_TOKEN_VARIABLES = [
  "ADE_GITHUB_TOKEN",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
] as const;

type Logger = {
  info?(event: string, meta?: Record<string, unknown>): void;
  warn?(event: string, meta?: Record<string, unknown>): void;
} | null | undefined;

type AccountGhValue = { kind: "token"; token: string } | { kind: "removed" };

function decodeAccountGhValue(raw: string | null | undefined): AccountGhValue | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || parsed.v !== 1) return null;
    if (parsed.removed === true) return { kind: "removed" };
    const token = typeof parsed.token === "string" ? parsed.token.trim() : "";
    return token ? { kind: "token", token } : null;
  } catch {
    return null;
  }
}

function tokenDigest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** The error code only: a message can carry a path or a token, so it is never logged. */
function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException | null)?.code ?? "unknown";
}

/** Size and mtime of `gh`'s hosts.yml, which `gh auth login`, `refresh` and `logout` rewrite. */
async function defaultGhHostsSignature(): Promise<string> {
  try {
    const stat = await fs.promises.stat(path.join(ghConfigDir(), "hosts.yml"));
    return `${stat.size}:${stat.mtimeMs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return "missing";
    throw error;
  }
}

/**
 * Whether this machine has a github.com `gh` login, from hosts.yml. `gh auth
 * token` with no host answers for gh's default host, which is a GitHub
 * Enterprise host when that is the only login or when GH_HOST names one. ADE
 * talks to api.github.com only, so a login for any other host is never carried.
 * hosts.yml lists each host a login exists for, also when the token itself sits
 * in the keychain, and `gh auth logout` takes the host out of it.
 *
 * `unknown` when ADE cannot tell: GH_HOST names another host, or hosts.yml is
 * there but cannot be read (Windows can refuse a read while gh rewrites it).
 * Only a missing file means no login.
 */
async function defaultGhLoginHost(): Promise<"github.com" | "other" | "unknown"> {
  const ghHost = process.env.GH_HOST?.trim().toLowerCase();
  if (ghHost && ghHost !== "github.com") return "unknown";
  try {
    const raw = await fs.promises.readFile(path.join(ghConfigDir(), "hosts.yml"), "utf8");
    return raw.split(/\r?\n/).some((line) => /^github\.com\s*:/.test(line)) ? "github.com" : "other";
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return "other";
    // A read error is reported by the caller as `unknown`.
    throw error;
  }
}

function defaultEnvironmentTokens(): string[] {
  return ENVIRONMENT_TOKEN_VARIABLES
    .map((name) => process.env[name]?.trim() ?? "")
    .filter((value) => value.length > 0);
}

export type GithubGhAccountSyncArgs = {
  credentialStore: SyncCredentialStore | null | undefined;
  getAccountVault?: () => AccountVaultBridge | null | undefined;
  getAccountUserId?: () => string | null;
  logger?: Logger;
  /**
   * This machine's `gh` token, from the service's own cached lookup. `fresh`
   * asks it to skip its success cache, because hosts.yml just changed.
   */
  readLocalGhToken: (options: { fresh: boolean }) => Promise<string | null>;
  readGhHostsSignature?: () => Promise<string>;
  readGhLoginHost?: () => Promise<"github.com" | "other" | "unknown">;
  readEnvironmentTokens?: () => string[];
  /**
   * Told when the adopted account copy changed (adopted, replaced or dropped)
   * or the sharing state in `state()` changed, so a cached status is stale.
   */
  onChanged?: () => void;
  /** True on a DAEX Cloud computer (which always adopts account GitHub credentials and cannot opt out). */
  isCloudComputer?: () => boolean;
};

export type GithubGhAccountState = {
  /** The account's copy of a `gh` login is adopted on this machine. */
  ghFromAccount: boolean;
  /** This machine's own `gh` login is the account's copy. */
  ghSharedFromHere: boolean;
  /** The person took the `gh` login off the account. */
  ghRemovedFromAccount: boolean;
  /** This computer opted out of adopting the account's shared `gh` login (always false on DAEX Cloud). */
  ghOffHere: boolean;
  /** The account holds a shared `gh` login from another computer that this computer could adopt. */
  ghAvailableInAccount: boolean;
  /** True on a DAEX Cloud computer. */
  isCloudComputer: boolean;
};

export function createGithubGhAccountSync(args: GithubGhAccountSyncArgs) {
  const store = args.credentialStore ?? null;
  const accountUserId = (): string | null => args.getAccountUserId?.()?.trim() || null;
  const cloudComputer = (): boolean => (args.isCloudComputer ?? defaultIsCloudComputer)();
  const logFailure = (operation: string, detail: unknown): void => {
    args.logger?.warn?.("github.gh_account_vault_sync_failed", { operation, error: describeVaultFailure(detail) });
  };
  const resolveVault = (): AccountVaultBridge | null =>
    safeVault(args.getAccountVault, (error) => logFailure("resolve_vault", error));
  // A read that fails on every tick warns once, and its repeats log at info
  // until a different cause shows up (docs/logging.md, Sentry Logs budget).
  // Kept per operation: one lasting cause (a `gh` folder ADE may not read)
  // fails two reads on each sync, and one shared slot would warn for both.
  const lastReadFailure = new Map<string, string>();
  const logReadFailure = (operation: string, error: unknown): void => {
    const code = errorCode(error);
    const repeat = lastReadFailure.get(operation) === code;
    lastReadFailure.set(operation, code);
    const meta = { operation, error: code };
    if (repeat) args.logger?.info?.("github.gh_account_read_failed", meta);
    else args.logger?.warn?.("github.gh_account_read_failed", meta);
  };
  // A read that fails is logged and answers "unknown", so the sync takes no
  // action on it: a failed read is never read as a sign-out.
  const readSignature = async (): Promise<string> => {
    try {
      return await (args.readGhHostsSignature ?? defaultGhHostsSignature)();
    } catch (error) {
      logReadFailure("hosts_signature", error);
      return "unreadable";
    }
  };
  const readLoginHost = async (): Promise<"github.com" | "other" | "unknown"> => {
    try {
      return await (args.readGhLoginHost ?? defaultGhLoginHost)();
    } catch (error) {
      logReadFailure("login_host", error);
      return "unknown";
    }
  };
  const readEnvironmentTokens = args.readEnvironmentTokens ?? defaultEnvironmentTokens;
  const vaultRef = { scope: ACCOUNT_SCOPE_ALL, kind: GITHUB_GH_VAULT_KIND, key: GITHUB_GH_VAULT_KEY };

  // What this process last saw. `undefined` = never looked.
  let observedSignature: string | null = null;
  let observedToken: string | null | undefined;
  let lastAccountState: "unknown" | "absent" | "active" | "removed" = "unknown";
  let lastAccountDigest: string | null = null;
  let collisionLogged = false;
  let hydrateInFlight: Promise<void> | null = null;
  let hydrateQueued = false;
  // Background syncs and the person's own changes run one at a time, so a
  // sync that read the vault before a removal cannot publish over it.
  let queue: Promise<unknown> = Promise.resolve();

  const safeGet = (key: string): string | null => {
    try {
      return store?.getSync(key)?.trim() || null;
    } catch (error) {
      logReadFailure("credential_store", error);
      return null;
    }
  };

  const readCopy = (): string | null => safeGet(GITHUB_GH_ACCOUNT_TOKEN_KEY);

  /** Stores `token` as the account's copy, adopted for account `owner`. */
  const storeCopy = (token: string, owner: string): void => {
    if (!store || readCopy() === token) return;
    // Owner before value, so a failed write never leaves a copy with no owner.
    store.setSync(GITHUB_GH_ACCOUNT_OWNER_KEY, owner);
    store.setSync(GITHUB_GH_ACCOUNT_TOKEN_KEY, token);
  };
  const dropCopy = (): void => {
    if (!store || !readCopy()) return;
    store.deleteSync(GITHUB_GH_ACCOUNT_TOKEN_KEY);
    store.deleteSync(GITHUB_GH_ACCOUNT_OWNER_KEY);
  };

  /** The digest this machine last published for `userId`, or null. */
  const readPublishedDigest = (userId: string): string | null => {
    const raw = safeGet(GITHUB_GH_ACCOUNT_PUBLISHED_KEY);
    if (!raw) return null;
    const separator = raw.lastIndexOf(":");
    if (separator <= 0) return null;
    return raw.slice(0, separator) === userId ? raw.slice(separator + 1) : null;
  };
  const writePublishedDigest = (userId: string, digest: string | null): void => {
    if (!store) return;
    if (digest) store.setSync(GITHUB_GH_ACCOUNT_PUBLISHED_KEY, `${userId}:${digest}`);
    else store.deleteSync(GITHUB_GH_ACCOUNT_PUBLISHED_KEY);
  };
  const isOffHere = (userId: string | null): boolean => {
    if (!userId || cloudComputer()) return false;
    return decodeOffHereUserIds(safeGet(GITHUB_GH_ACCOUNT_OFF_HERE_KEY)).includes(userId);
  };
  const writeOffHere = (userId: string, off: boolean): void => {
    if (!store) return;
    const current = decodeOffHereUserIds(safeGet(GITHUB_GH_ACCOUNT_OFF_HERE_KEY)).filter((entry) => entry !== userId);
    if (off) current.push(userId);
    const next = current.slice(-OFF_HERE_MAX_ACCOUNTS);
    if (next.length > 0) store.setSync(GITHUB_GH_ACCOUNT_OFF_HERE_KEY, JSON.stringify(next));
    else store.deleteSync(GITHUB_GH_ACCOUNT_OFF_HERE_KEY);
  };

  /**
   * This machine's own github.com `gh` login, as far as ADE can tell.
   * `known: false` means ADE cannot see the stored login (an environment token
   * stands in front of it, GH_HOST names another host, or the lookup failed
   * while hosts.yml still lists github.com): then nothing is published or
   * released on its account. A failed lookup (a locked keychain, a `gh` that
   * timed out) is not a sign-out, and releasing on it would take the account's
   * copy from every other machine until the next lookup works.
   */
  const readShareableLocal = async (options: { fresh?: boolean } = {}): Promise<{ known: boolean; token: string | null }> => {
    const signature = await readSignature();
    const host = await readLoginHost();
    const hostsChanged = options.fresh === true || (observedToken !== undefined && signature !== observedSignature);
    // A failed lookup (hosts.yml lists github.com, no token came back) is asked
    // again on each sync. It is not `fresh`, so the service's own failure
    // backoff decides whether that starts `gh`.
    const lookupFailed = observedToken === null && host === "github.com";
    let token: string | null;
    if (observedToken !== undefined && !hostsChanged && !lookupFailed) {
      token = observedToken;
    } else {
      token = (await args.readLocalGhToken({ fresh: hostsChanged })) ?? null;
      observedSignature = signature;
      observedToken = token;
    }
    if (token && readEnvironmentTokens().includes(token)) return { known: false, token: null };
    if (host === "unknown") return { known: false, token: null };
    if (host === "other") return { known: true, token: null };
    // hosts.yml lists a github.com login: with no token, the lookup failed.
    return token ? { known: true, token } : { known: false, token: null };
  };

  // Each write names the account it was decided for; the vault refuses it
  // once a different account is signed in. A sync's write also names the
  // revision it read: the vault refuses it when the item changed since (a
  // removal on another machine, a newer login), so a decision made on an old
  // copy never replaces a newer one. A refusal is not a failure: nothing is
  // recorded, and the next sync reads again and decides again.
  const setVaultValue = async (
    vault: AccountVaultBridge,
    value: object,
    userId: string,
    expectedRevision: string | undefined,
  ): Promise<boolean> => {
    try {
      const result = await vault.set(vaultRef.scope, vaultRef.kind, vaultRef.key, JSON.stringify(value), {
        expectedAccountUserId: userId,
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      });
      if (result.ok) return true;
      if (!("stale" in result)) logFailure("set", result);
      return false;
    } catch (error) {
      logFailure("set", error);
      return false;
    }
  };

  const removeVaultValue = async (
    vault: AccountVaultBridge,
    userId: string,
    expectedRevision: string | undefined,
  ): Promise<boolean> => {
    try {
      const result = await vault.remove(vaultRef.scope, vaultRef.kind, vaultRef.key, {
        expectedAccountUserId: userId,
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      });
      if (result.ok) return true;
      if (!("stale" in result)) logFailure("remove", result);
      return false;
    } catch (error) {
      logFailure("remove", error);
      return false;
    }
  };

  const reconcile = async (): Promise<void> => {
    const userId = accountUserId();
    if (!userId || !store) return;
    // A copy from another account (signed in while no ADE ran, so no switch
    // was seen) is not this account's, whatever the vault says.
    const owner = safeGet(GITHUB_GH_ACCOUNT_OWNER_KEY);
    if (readCopy() && owner !== userId) {
      dropCopy();
      args.logger?.info?.("github.gh_account_foreign_copy_dropped", {});
    }
    const vault = resolveVault();
    if (!vault) return;
    const read = await readAccountVaultItem(vault, vaultRef, decodeAccountGhValue, logFailure);
    if (!read || accountUserId() !== userId) return;
    const deleted = read.item?.deleted === true;
    // A value this version cannot read is a newer format: leave it and the copy alone.
    if (read.item && !deleted && read.raw !== null && !read.value) {
      // A newer format (or a value this version cannot decode) is expected; the copy stays as it is.
      args.logger?.info?.("github.gh_account_unknown_format", {});
      return;
    }
    const remote = deleted ? null : read.value;
    const local = await readShareableLocal();
    if (accountUserId() !== userId) return;

    let accountToken = remote?.kind === "token" ? remote.token : null;
    const published = readPublishedDigest(userId);
    if (remote?.kind === "removed") {
      // Removed stays until a person shares again. Nothing is published, but
      // the digest follows this machine's login: a share made later on another
      // machine is then newer than it and is not overwritten from here.
      if (local.known && local.token) {
        const localDigest = tokenDigest(local.token);
        if (published !== localDigest) writePublishedDigest(userId, localDigest);
      }
    } else if (local.known && local.token) {
      const localDigest = tokenDigest(local.token);
      const accountDigest = accountToken ? tokenDigest(accountToken) : null;
      if (accountDigest === localDigest) {
        // The account already holds this login: this machine owns that copy,
        // so a later logout here releases it.
        if (published !== localDigest) writePublishedDigest(userId, localDigest);
      } else if (!accountToken || published !== localDigest) {
        // No copy yet, or a new login here since this machine last published:
        // the newest login becomes the account's copy.
        if (await setVaultValue(vault, { v: 1, token: local.token }, userId, read.revision)) {
          writePublishedDigest(userId, localDigest);
          accountToken = local.token;
          collisionLogged = false;
          args.logger?.info?.("github.gh_account_published", {});
        }
      } else if (!collisionLogged) {
        // Another machine published a newer login. It stays; no values logged.
        collisionLogged = true;
        args.logger?.info?.("github.gh_account_collision", {});
      }
    } else if (local.known && published) {
      // gh signed out here. Release the account's copy only if it is the one
      // this machine published; a newer login from another machine stays.
      if (!accountToken || tokenDigest(accountToken) !== published) {
        writePublishedDigest(userId, null);
      } else if (await removeVaultValue(vault, userId, read.revision)) {
        accountToken = null;
        writePublishedDigest(userId, null);
        args.logger?.info?.("github.gh_account_released", {});
      }
      // A failed release keeps the digest: the next sync tries again, and the
      // copy still counts as this machine's own login, so it is not adopted.
    }
    if (accountUserId() !== userId) return;

    lastAccountState = remote?.kind === "removed" ? "removed" : accountToken ? "active" : "absent";
    lastAccountDigest = accountToken ? tokenDigest(accountToken) : null;
    // Keep the account's copy only when it is not this machine's own login,
    // also while that login cannot be read here (it is still the published one),
    // and only while this computer has not opted out of adopting it.
    const ownLogin = accountToken !== null
      && (accountToken === local.token || tokenDigest(accountToken) === readPublishedDigest(userId));
    const optedOut = isOffHere(userId);
    const copy = accountToken && !ownLogin && !optedOut ? accountToken : null;
    if (copy !== readCopy()) {
      if (copy) {
        storeCopy(copy, userId);
        args.logger?.info?.("github.gh_account_adopted", {});
      } else {
        dropCopy();
      }
    }
  };

  const readState = (): GithubGhAccountState => {
    const userId = accountUserId();
    const published = userId ? readPublishedDigest(userId) : null;
    const isCloud = cloudComputer();
    const ghSharedFromHere = Boolean(published && lastAccountState === "active" && lastAccountDigest === published);
    const ghFromAccount = Boolean(userId && readCopy());
    const ghOffHere = isOffHere(userId);
    const ghAvailableInAccount = Boolean(
      userId
      && (ghFromAccount || (lastAccountState === "active" && !ghSharedFromHere)),
    );
    return {
      ghFromAccount,
      ghSharedFromHere,
      ghRemovedFromAccount: Boolean(userId && lastAccountState === "removed"),
      ghOffHere,
      ghAvailableInAccount,
      isCloudComputer: isCloud,
    };
  };

  /** What a status shows from this module: the sharing state and which copy is adopted. */
  const changeKey = (): string => {
    const state = readState();
    const copy = readCopy();
    return [
      state.ghFromAccount,
      state.ghSharedFromHere,
      state.ghRemovedFromAccount,
      state.ghOffHere,
      state.ghAvailableInAccount,
      copy ? tokenDigest(copy) : "",
    ].join("|");
  };
  const notifyIfChanged = (before: string): void => {
    if (changeKey() === before) return;
    try {
      args.onChanged?.();
    } catch (error) {
      args.logger?.warn?.("github.gh_account_change_notify_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  /** Runs `work` after every earlier sync or change, and tells the owner when it changed the state. */
  const exclusive = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(async () => {
      const before = changeKey();
      try {
        return await work();
      } finally {
        notifyIfChanged(before);
      }
    });
    queue = run.catch(() => undefined);
    return run;
  };

  /** Runs one reconcile at a time; a request during one runs once more after it. */
  const hydrate = async (): Promise<void> => {
    if (hydrateInFlight) {
      hydrateQueued = true;
      return await hydrateInFlight;
    }
    const run = (async () => {
      do {
        hydrateQueued = false;
        try {
          await exclusive(reconcile);
        } catch (error) {
          logFailure("hydrate", error);
        }
      } while (hydrateQueued);
    })();
    hydrateInFlight = run;
    try {
      await run;
    } finally {
      if (hydrateInFlight === run) hydrateInFlight = null;
    }
  };

  return {
    hydrate,

    /**
     * A GitHub status read just looked up this machine's `gh` token. A token
     * different from the last one seen (a sign-in, a sign-out, a switch) is
     * reconciled with the account now; the same token costs nothing.
     */
    noteLocalGhToken(token: string | null): void {
      const next = token?.trim() || null;
      if (observedToken !== undefined && observedToken === next) return;
      const first = observedToken === undefined;
      observedToken = next;
      if (!accountUserId()) {
        // Nothing to reconcile; look again once signed in.
        if (first) observedToken = undefined;
        return;
      }
      if (!first) {
        void hydrate();
        return;
      }
      // The first token seen pairs with hosts.yml as it is now, so the
      // reconcile below reuses it instead of asking `gh` again.
      void readSignature()
        .then((signature) => {
          observedSignature = signature;
        })
        .then(() => hydrate());
    },

    /** The adopted account copy, or null. Read on every credential inventory. */
    readAccountToken(): string | null {
      if (isOffHere(accountUserId())) return null;
      return readCopy();
    },

    /** Take the `gh` login off the account; every machine drops its copy and none shares one until asked. */
    async removeFromAccount(): Promise<void> {
      const userId = accountUserId();
      if (!userId) throw new Error(`Sign in to your ${BRAND.NAME} account to change what it holds.`);
      const vault = resolveVault();
      if (!vault) throw new Error(VAULT_UNAVAILABLE_MESSAGE);
      await exclusive(async () => {
        const result = await vault.set(vaultRef.scope, vaultRef.kind, vaultRef.key, JSON.stringify({ v: 1, removed: true }), {
          expectedAccountUserId: userId,
        });
        if (!result.ok) throw new Error(result.message || VAULT_WRITE_FAILED_MESSAGE);
        // The removal reached the account the person chose; a newer account
        // signed in since then keeps its own state.
        if (accountUserId() !== userId) return;
        // The published digest stays (see reconcile): a later share from another
        // machine must not read this machine's unchanged login as a new one.
        lastAccountState = "removed";
        lastAccountDigest = null;
        dropCopy();
      });
    },

    /** Share this machine's `gh` login with the account again (after a removal). */
    async shareWithAccount(): Promise<void> {
      const userId = accountUserId();
      if (!userId) throw new Error(`Sign in to your ${BRAND.NAME} account to share your GitHub CLI sign-in.`);
      const vault = resolveVault();
      if (!vault) throw new Error(VAULT_UNAVAILABLE_MESSAGE);
      await exclusive(async () => {
        const local = await readShareableLocal({ fresh: true });
        if (accountUserId() !== userId) throw new Error(ACCOUNT_CHANGED_MESSAGE);
        if (!local.token) {
          throw new Error(local.known
            ? "This computer has no GitHub CLI sign-in for github.com. Run `gh auth login`, then try again."
            : `${BRAND.NAME} can't read this computer's GitHub CLI sign-in. Run \`gh auth status\` to check it, and unset GH_TOKEN, GITHUB_TOKEN or GH_HOST if one is set.`);
        }
        const result = await vault.set(vaultRef.scope, vaultRef.kind, vaultRef.key, JSON.stringify({ v: 1, token: local.token }), {
          expectedAccountUserId: userId,
        });
        if (!result.ok) throw new Error(result.message || VAULT_WRITE_FAILED_MESSAGE);
        // The digest is keyed on the account, so it is right for that account
        // even if a newer one signed in since; the in-memory state is not.
        const digest = tokenDigest(local.token);
        writePublishedDigest(userId, digest);
        if (accountUserId() !== userId) return;
        lastAccountState = "active";
        lastAccountDigest = digest;
        dropCopy();
      });
    },

    /**
     * Opt this computer out of adopting the account's shared `gh` login
     * (`off: true`), or opt back in (`off: false`) and reconcile right away.
     * Persists across restarts, updates, and new `gh` sign-ins on other
     * computers. Never allowed on DAEX Cloud computers.
     */
    async setOffHere(off: boolean): Promise<void> {
      const userId = accountUserId();
      if (!userId) throw new Error(`Sign in to your ${BRAND.NAME} account to change this.`);
      if (!store) throw new Error(VAULT_UNAVAILABLE_MESSAGE);
      if (off && cloudComputer()) {
        throw new Error(`${BRAND.CLOUD_NAME} computers always use your account's GitHub sign-in.`);
      }
      await exclusive(async () => {
        if (accountUserId() !== userId) throw new Error(ACCOUNT_CHANGED_MESSAGE);
        writeOffHere(userId, off);
        if (off) {
          dropCopy();
          args.logger?.info?.("github.gh_account_opted_out_here", {});
        } else {
          args.logger?.info?.("github.gh_account_opted_in_here", {});
          await reconcile();
        }
      });
    },

    /** At sign-out: drop the adopted copy. The account keeps its copy; this machine's own gh login is untouched. */
    purgeAccountCredentials(): void {
      const before = changeKey();
      dropCopy();
      lastAccountState = "unknown";
      lastAccountDigest = null;
      notifyIfChanged(before);
    },

    state: readState,
  };
}

export type GithubGhAccountSync = ReturnType<typeof createGithubGhAccountSync>;

/**
 * Which stored GitHub credentials came from the ADE account, for the status.
 * Shared by the desktop service and its headless twin so the two report the
 * same thing. Neither read throws: each swallows a store failure as "no".
 */
export function readGithubAccountCredentialState(
  pat: { isFromAccount(): boolean; state?: () => { patFromAccount: boolean; patOffHere: boolean; patAvailableInAccount: boolean; isCloudComputer: boolean } },
  gh: Pick<GithubGhAccountSync, "state">,
): GitHubAccountCredentialState {
  const ghState = gh.state();
  const patState = pat.state?.();
  return {
    patFromAccount: patState?.patFromAccount ?? pat.isFromAccount(),
    ...(patState ? { patOffHere: patState.patOffHere, patAvailableInAccount: patState.patAvailableInAccount } : {}),
    ...ghState,
  };
}
