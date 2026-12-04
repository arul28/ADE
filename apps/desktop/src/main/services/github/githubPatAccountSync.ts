/**
 * A pasted GitHub token (PAT) follows the owner's ADE account to every machine.
 *
 * GitHub tokens are not per project, so the vault item is account-wide: scope
 * `all`, kind `integration`, key `github`. On a machine it lives where it
 * always has, the machine credential store's `github.token.v1`, which both the
 * desktop app and the brain read. A token copied from the vault is marked as
 * account-origin so sign-out (or a removal on another machine) drops that copy
 * and never one pasted here.
 *
 * The GitHub App sign-in and environment tokens are not touched: they belong
 * to the machine they were made on. A `gh` login follows the account through
 * its own vault item (`githubGhAccountSync.ts`).
 */

import type { SyncCredentialStore } from "../../../../../ade-cli/src/services/credentials/credentialStore";
import { ACCOUNT_SCOPE_ALL } from "../../../shared/accountSettingsScope";
import type { AccountVaultBridge } from "../account/accountVaultBridge";
import { readAccountVaultItem, safeVault } from "../account/accountVaultRead";
import { describeVaultFailure, fireAndForgetVaultWrite } from "../account/vaultWrite";
import { ACCOUNT_GITHUB_VAULT_KIND, GITHUB_PAT_VAULT_KEY, decodeAccountGithubToken } from "./accountGithubTokenItem";
import {
  describeIntegrationCredentialStorage,
  type IntegrationCredentialStorage,
} from "../account/integrationCredentialStorage";
import { BRAND } from "../../../shared/brand";

const GITHUB_PAT_MACHINE_KEY = "github.token.v1";
/** "account" when the machine's token was copied from the vault. */
const GITHUB_PAT_SOURCE_KEY = "github.token.source.v1";
/** The account user id an account copy came from. A copy from before this key has none. */
const GITHUB_PAT_OWNER_KEY = "github.token.owner.v1";
/** JSON list of account user ids whose shared PAT this computer opted out of using. */
const GITHUB_PAT_OFF_HERE_KEY = "github.token.offHere.v1";
const OFF_HERE_MAX_ACCOUNTS = 32;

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

type Logger = {
  info?(event: string, meta?: Record<string, unknown>): void;
  warn?(event: string, meta?: Record<string, unknown>): void;
} | null | undefined;

export type GithubPatAccountSyncArgs = {
  credentialStore: SyncCredentialStore | null | undefined;
  getAccountVault?: () => AccountVaultBridge | null | undefined;
  getAccountUserId?: () => string | null;
  logger?: Logger;
  /** Told when the machine's token changed underneath the service (adopted or dropped). */
  onTokenChanged?: () => void;
  /** True on a DAEX Cloud computer (which always adopts account GitHub credentials and cannot opt out). */
  isCloudComputer?: () => boolean;
};

export function createGithubPatAccountSync(args: GithubPatAccountSyncArgs) {
  const accountUserId = (): string | null => args.getAccountUserId?.()?.trim() || null;
  const cloudComputer = (): boolean => (args.isCloudComputer ?? defaultIsCloudComputer)();
  const logFailure = (operation: string, detail: unknown): void => {
    args.logger?.warn?.("github.account_vault_sync_failed", { operation, error: describeVaultFailure(detail) });
  };
  const resolveVault = (): AccountVaultBridge | null =>
    safeVault(args.getAccountVault, (error) => logFailure("resolve_vault", error));
  const store = args.credentialStore ?? null;
  let lastAccountPatPresent = false;
  const safeGet = (key: string): string | null => {
    try {
      return store?.getSync(key)?.trim() || null;
    } catch {
      return null;
    }
  };
  const readLocal = (): string | null => store?.getSync(GITHUB_PAT_MACHINE_KEY)?.trim() || null;
  const localIsFromAccount = (): boolean => store?.getSync(GITHUB_PAT_SOURCE_KEY) === "account";
  const isOffHere = (userId: string | null): boolean => {
    if (!userId || cloudComputer()) return false;
    return decodeOffHereUserIds(safeGet(GITHUB_PAT_OFF_HERE_KEY)).includes(userId);
  };
  const writeOffHere = (userId: string, off: boolean): void => {
    if (!store) return;
    const current = decodeOffHereUserIds(safeGet(GITHUB_PAT_OFF_HERE_KEY)).filter((entry) => entry !== userId);
    if (off) current.push(userId);
    const next = current.slice(-OFF_HERE_MAX_ACCOUNTS);
    if (next.length > 0) store.setSync(GITHUB_PAT_OFF_HERE_KEY, JSON.stringify(next));
    else store.deleteSync(GITHUB_PAT_OFF_HERE_KEY);
  };
  const notifyChanged = (): void => {
    try {
      args.onTokenChanged?.();
    } catch {
      // A cache reset is best effort.
    }
  };
  const writeLocal = (token: string | null, fromAccount: boolean): void => {
    if (!store) return;
    if (token) {
      // Mark before the value, so a failed write never leaves an account copy unmarked.
      const owner = fromAccount ? accountUserId() : null;
      if (fromAccount) store.setSync(GITHUB_PAT_SOURCE_KEY, "account");
      if (owner) store.setSync(GITHUB_PAT_OWNER_KEY, owner);
      else store.deleteSync(GITHUB_PAT_OWNER_KEY);
      store.setSync(GITHUB_PAT_MACHINE_KEY, token);
      if (!fromAccount) store.deleteSync(GITHUB_PAT_SOURCE_KEY);
    } else {
      store.deleteSync(GITHUB_PAT_MACHINE_KEY);
      store.deleteSync(GITHUB_PAT_SOURCE_KEY);
      store.deleteSync(GITHUB_PAT_OWNER_KEY);
    }
    try {
      args.onTokenChanged?.();
    } catch {
      // A cache reset is best effort.
    }
  };

  const vaultOptions = { getAccountVault: args.getAccountVault, logger: args.logger, logEvent: "github.account_vault_sync_failed" };

  const vaultRef = { scope: ACCOUNT_SCOPE_ALL, kind: ACCOUNT_GITHUB_VAULT_KIND, key: GITHUB_PAT_VAULT_KEY };

  /**
   * Share a token pasted here with the account's other machines. Resolves
   * once the account's copy settled (written, refused as stale, or every
   * attempt failed), for a caller that tells others to read it again; never
   * rejects. With `expectedRevision` (a sync deciding from what it read), the
   * vault writes only while the item is still what was read; otherwise
   * nothing is written and the next sync decides again. A token the person
   * saved names no revision and replaces what is there.
   */
  const publishToAccount = async (token: string, expectedRevision?: string): Promise<void> => {
    if (!accountUserId()) return;
    const clean = token.trim();
    if (!clean) return;
    await fireAndForgetVaultWrite(vaultOptions, "set", (vault) => vault.set(
      ACCOUNT_SCOPE_ALL,
      ACCOUNT_GITHUB_VAULT_KIND,
      GITHUB_PAT_VAULT_KEY,
      JSON.stringify({ v: 1, token: clean }),
      expectedRevision !== undefined ? { expectedRevision } : undefined,
    ));
  };
  const publish = (token: string): Promise<void> => publishToAccount(token);

  /**
   * Before this machine's token is cleared: remove the account's copy too,
   * but only when it is this token. After a collision the account holds
   * another machine's token, which stays.
   */
  const unpublish = (): void => {
    const previous = readLocal();
    const vault = resolveVault();
    if (!accountUserId() || !previous || !vault) return;
    void (async () => {
      const read = await readAccountVaultItem(vault, vaultRef, decodeAccountGithubToken, logFailure);
      if (read?.value !== previous) return;
      // Only the copy that was read: one another machine saved since stays.
      const expectedRevision = read.revision;
      fireAndForgetVaultWrite(vaultOptions, "remove", (target) => target.remove(
        vaultRef.scope,
        vaultRef.kind,
        vaultRef.key,
        expectedRevision !== undefined ? { expectedRevision } : undefined,
      ));
    })();
  };

  const hydrate = async (): Promise<void> => {
    const userId = accountUserId();
    if (!userId || !store) return;
    // A copy from another account (signed in while no ADE ran, so no switch
    // was seen) is not this account's, whatever the vault says. A copy with
    // no recorded owner predates the owner key and stays: dropping it when
    // the vault cannot be read would lose a token nothing can restore.
    try {
      const owner = store.getSync(GITHUB_PAT_OWNER_KEY);
      if (owner && owner !== userId && readLocal() && localIsFromAccount()) {
        writeLocal(null, false);
        args.logger?.info?.("github.account_vault_foreign_copy_dropped", {});
      }
    } catch (error) {
      logFailure("owner_check", error);
    }
    const vault = resolveVault();
    if (!vault) return;
    const read = await readAccountVaultItem(vault, vaultRef, decodeAccountGithubToken, logFailure);
    if (!read) return;
    if (accountUserId() !== userId) return;
    const deleted = read.item?.deleted === true;
    const present = Boolean(read.item) && !deleted;
    const remoteRaw = read.raw;
    const remote = read.value;
    const prevAvailable = lastAccountPatPresent;
    lastAccountPatPresent = Boolean(!deleted && remote);
    if (prevAvailable !== lastAccountPatPresent) notifyChanged();
    try {
      const local = readLocal();
      const fromAccount = local ? localIsFromAccount() : false;
      if (deleted) {
        if (local && fromAccount) writeLocal(null, false);
        return;
      }
      if (!remote) {
        if (present && remoteRaw !== null) return;
        if (local && !fromAccount) void publishToAccount(local, read.revision);
        return;
      }
      if (isOffHere(userId)) {
        // Opted out on this computer: drop any adopted copy, never touch a locally pasted PAT.
        if (local && fromAccount) writeLocal(null, false);
        return;
      }
      if (!local) {
        writeLocal(remote, true);
        args.logger?.info?.("github.account_vault_adopted", {});
        return;
      }
      if (local === remote) {
        // An older copy that matches this account's token gets its owner now.
        if (fromAccount && !store.getSync(GITHUB_PAT_OWNER_KEY)) store.setSync(GITHUB_PAT_OWNER_KEY, userId);
        return;
      }
      if (fromAccount) {
        writeLocal(remote, true);
        args.logger?.info?.("github.account_vault_adopted", {});
        return;
      }
      args.logger?.warn?.("github.account_vault_collision", {});
    } catch (error) {
      logFailure("hydrate", error);
    }
  };

  return {
    /** Mark a token pasted here as this machine's own; the caller stored it. */
    markLocal(): void {
      try {
        store?.deleteSync(GITHUB_PAT_SOURCE_KEY);
        store?.deleteSync(GITHUB_PAT_OWNER_KEY);
      } catch {
        // A stale marker only makes a later sign-out drop this copy.
      }
    },

    publish,
    unpublish,

    /** Whether the machine's stored token is the account's copy, not one pasted here. */
    isFromAccount(): boolean {
      try {
        return Boolean(readLocal()) && localIsFromAccount();
      } catch (error) {
        args.logger?.warn?.("github.pat_account_read_failed", { error: (error as NodeJS.ErrnoException | null)?.code ?? "unknown" });
        return false;
      }
    },

    /** Per-computer opt-out and account availability state for the PAT slot. */
    state() {
      const userId = accountUserId();
      let patFromAccount = false;
      try {
        patFromAccount = Boolean(readLocal()) && localIsFromAccount();
      } catch {
        patFromAccount = false;
      }
      const patOffHere = isOffHere(userId);
      const isCloud = cloudComputer();
      return {
        patFromAccount,
        patOffHere,
        patAvailableInAccount: Boolean(userId && (patFromAccount || lastAccountPatPresent)),
        isCloudComputer: isCloud,
      };
    },

    /**
     * Opt this computer out of adopting the account's shared PAT (`off: true`),
     * or opt back in (`off: false`) and reconcile right away. Never touches a
     * locally pasted PAT, and never allowed on DAEX Cloud computers.
     */
    async setOffHere(off: boolean): Promise<void> {
      const userId = accountUserId();
      if (!userId) throw new Error(`Sign in to your ${BRAND.NAME} account to change this.`);
      if (!store) throw new Error(`${BRAND.NAME}'s background service isn't running on this computer, so this can't be changed right now.`);
      if (off && cloudComputer()) {
        throw new Error(`${BRAND.CLOUD_NAME} computers always use your account's GitHub sign-in.`);
      }
      writeOffHere(userId, off);
      if (off) {
        if (readLocal() && localIsFromAccount()) {
          writeLocal(null, false);
        } else {
          notifyChanged();
        }
        args.logger?.info?.("github.pat_account_opted_out_here", {});
      } else {
        args.logger?.info?.("github.pat_account_opted_in_here", {});
        notifyChanged();
        await hydrate();
      }
    },

    /**
     * Reconcile at account sign-in and on vault sync ticks. The vault's token
     * replaces an account-origin copy; a token pasted on this machine is never
     * overwritten (a differing one is logged as a collision, without values),
     * and is published when the account has none yet.
     */
    hydrate,

    /** At sign-out: drop a token copied from the account, keep one pasted here. */
    purgeAccountCredentials(): void {
      lastAccountPatPresent = false;
      if (readLocal() && localIsFromAccount()) writeLocal(null, false);
    },

    storage(): IntegrationCredentialStorage {
      return describeIntegrationCredentialStorage({
        scope: ACCOUNT_SCOPE_ALL,
        perProject: false,
        signedIn: Boolean(accountUserId()),
        hasVault: Boolean(resolveVault()),
      });
    },
  };
}

export type GithubPatAccountSync = ReturnType<typeof createGithubPatAccountSync>;
