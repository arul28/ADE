import fs from "node:fs";

import { createPasswordService, getSharedPasswordService, passwordsCloudSwitch, type PasswordService, type PasswordsRelay } from "../passwords/passwordService";
import { isAdeCloudComputer } from "../../../../desktop/src/main/services/adeCloud/cloudComputerRules";
import type { Logger } from "../../../../desktop/src/main/services/logging/logger";
import {
  createAccountStoreResultHelpers,
} from "../../../../desktop/src/shared/types/accountStore";
import type { AccountVaultBridge } from "../../../../desktop/src/main/services/account/accountVaultBridge";
import {
  ACCOUNT_VAULT_STALE_MESSAGE,
  type AccountVaultItem,
  type AccountVaultResult,
  type AccountVaultWriteResult,
} from "../../../../desktop/src/shared/types/accountVault";
import {
  createAccountMigrationRunner,
  type AccountMigrationContext,
} from "../../../../desktop/src/main/services/account/accountMigrationRunner";
import type { AccountAccessTokenOptions, AccountAuthService } from "./accountAuthService";
import {
  createAccountSettingsStore,
  getSharedAccountSettingsStore,
  type AccountSettingsRelay,
  type AccountSettingsStore,
} from "./accountSettingsStore";
import {
  createAccountVaultStore,
  getSharedAccountVaultStore,
  type AccountVaultRelay,
  type AccountVaultStore,
  type AccountVaultWriteAnswer,
} from "./accountVaultStore";
import type { AccountVaultItemKind } from "../push/accountRelayRows";
import { createPushRegistrationStore } from "../push/pushRegistrationStore";
import { createPushRelayClient } from "../push/pushRelayClient";
import { purgeAccountApiKeys } from "../../../../desktop/src/main/services/ai/apiKeyStore";
import { clearRemovedAccountData } from "./removedAccountCleanup";

const HEADLESS_ACCOUNT_VAULT_UNAVAILABLE_MESSAGE =
  "The account vault is unavailable in this runtime.";
const HEADLESS_ACCOUNT_VAULT_REJECTED_MESSAGE =
  "The account vault rejected the write because account ownership changed.";
const HEADLESS_ACCOUNT_SETTINGS_UNAVAILABLE_MESSAGE =
  "Account settings are unavailable in this runtime.";
const HEADLESS_ACCOUNT_SETTINGS_REJECTED_MESSAGE =
  "The account settings store rejected the write because account ownership changed.";

export type AccountRuntimeLifecycleOptions = {
  enabled: boolean;
  /**
   * Open the settings and vault stores without the rest: no migration and no
   * pull into the project credential services. For a dev brain with sync off
   * (`ADE_DEV_ACCOUNT_STORES=1`), whose stores live in their own folder.
   */
  storesOnly?: boolean;
  accountStoreAdeDir: string;
  pushRelayFilePath: string;
  syncDeviceIdPath: string;
  receiptDir: string;
  logger: Logger;
  accountAuthService: Pick<AccountAuthService, "getStatus" | "onSignedIn" | "onSignedOut">;
  getAccountAccessToken: (options?: AccountAccessTokenOptions) => Promise<string | null>;
  getContexts: () => ReadonlyArray<AccountMigrationContext>;
  teardown: { push(release: () => void): void };
  /** A test's relay; it speaks Passwords only when it has the Passwords calls. */
  relay?: AccountSettingsRelay & AccountVaultRelay & Partial<PasswordsRelay>;
  purgeAccountApiKeys?: () => void;
  onAccountSettingsChanged?: () => void;
};

/** Adapt the headless machine-local vault to the bridge shared with desktop. */
export function createHeadlessAccountVaultBridge(
  getStore: () => AccountVaultStore | null,
): AccountVaultBridge {
  const { unavailable, rejected } = createAccountStoreResultHelpers({
    unavailableMessage: HEADLESS_ACCOUNT_VAULT_UNAVAILABLE_MESSAGE,
    rejectedMessage: HEADLESS_ACCOUNT_VAULT_REJECTED_MESSAGE,
  });

  const writeResult = (answer: AccountVaultWriteAnswer): AccountVaultWriteResult => {
    if (answer === "queued") return { ok: true, value: null };
    if (answer === "stale") return { ok: false, rejected: true, stale: true, message: ACCOUNT_VAULT_STALE_MESSAGE };
    return rejected();
  };

  return {
    async list(scope): Promise<AccountVaultResult<AccountVaultItem[]>> {
      const store = getStore();
      if (!store) return unavailable();
      return {
        ok: true,
        value: store.list(scope ?? undefined).map((item) => ({
          scope: item.scope,
          kind: item.kind,
          key: item.key,
          value: null,
          updatedAt: item.updatedAt,
          refreshOwner: item.refreshOwner,
          ...(item.deleted === true ? { deleted: true } : {}),
          revision: item.revision,
        })),
      };
    },
    async get(scope, kind, key) {
      const store = getStore();
      if (!store) return unavailable();
      return {
        ok: true,
        value: store.get(scope, kind as AccountVaultItemKind, key),
      };
    },
    async set(scope, kind, key, value, options) {
      const store = getStore();
      if (!store) return unavailable();
      return writeResult(store.trySet(scope, kind as AccountVaultItemKind, key, value, options));
    },
    async remove(scope, kind, key, options) {
      const store = getStore();
      if (!store) return unavailable();
      return writeResult(store.tryRemove(scope, kind as AccountVaultItemKind, key, options));
    },
    async sync(options) {
      const store = getStore();
      if (!store) return unavailable();
      return { ok: true, value: await store.sync(options) };
    },
    async pendingKeys(scope, kind) {
      const store = getStore();
      if (!store) return unavailable();
      return { ok: true, value: store.pendingKeys(scope, kind as AccountVaultItemKind) };
    },
  };
}

function speaksPasswords<T extends Partial<PasswordsRelay>>(relay: T): relay is T & PasswordsRelay {
  return typeof relay.getPasswordItems === "function"
    && typeof relay.putPasswordItems === "function"
    && typeof relay.requestPasswordKey === "function";
}

export function createAccountRuntimeLifecycle(options: AccountRuntimeLifecycleOptions) {
  const accountStoreUserId = (): string | null => {
    const status = options.accountAuthService.getStatus();
    return status.signedIn ? status.userId?.trim() || null : null;
  };
  const accountStoreDeviceId = (): string | null => {
    try {
      return fs.readFileSync(options.syncDeviceIdPath, "utf8").trim() || null;
    } catch {
      return null;
    }
  };

  let accountSettingsStore: AccountSettingsStore | null = null;
  let accountVaultStore: AccountVaultStore | null = null;
  let passwordService: PasswordService | null = null;
  const accountVaultBridge = createHeadlessAccountVaultBridge(() => accountVaultStore);

  if (options.enabled || options.storesOnly) {
    const accountStoreRelay = options.relay ?? createPushRelayClient({
      store: createPushRegistrationStore({
        filePath: options.pushRelayFilePath,
        logger: options.logger,
      }),
      logger: options.logger,
      getAccountAccessToken: options.getAccountAccessToken,
      getAccountUserId: accountStoreUserId,
    });

    accountSettingsStore = getSharedAccountSettingsStore(
      options.accountStoreAdeDir,
      () => createAccountSettingsStore({
        adeDir: options.accountStoreAdeDir,
        relay: accountStoreRelay,
        getAccountUserId: accountStoreUserId,
        getDeviceId: accountStoreDeviceId,
        logger: options.logger,
      }),
    );
    options.teardown.push(accountSettingsStore.startPeriodicSync(undefined, options.onAccountSettingsChanged));

    accountVaultStore = getSharedAccountVaultStore(
      options.accountStoreAdeDir,
      () => createAccountVaultStore({
        adeDir: options.accountStoreAdeDir,
        relay: accountStoreRelay,
        getAccountUserId: accountStoreUserId,
        getDeviceId: accountStoreDeviceId,
        logger: options.logger,
      }),
    );

    // Passwords: sealed items and the vault key, through the same relay
    // client. An ADE Cloud computer keeps the key in memory only.
    const settingsForPasswords = accountSettingsStore;
    passwordService = getSharedPasswordService(options.accountStoreAdeDir, () => createPasswordService({
      adeDir: options.accountStoreAdeDir,
      relay: speaksPasswords(accountStoreRelay) ? accountStoreRelay : null,
      getAccountUserId: accountStoreUserId,
      getDeviceId: accountStoreDeviceId,
      machineKind: isAdeCloudComputer() ? "cloud" : "desktop",
      // The ADE Cloud switch is an ordinary account setting (no secret in it).
      ...passwordsCloudSwitch(settingsForPasswords),
      logger: options.logger,
    }));
    passwordService.startPeriodicSync();
  }

  const purgeAccountOwnedCredentials = (): void => {
    try {
      (options.purgeAccountApiKeys ?? purgeAccountApiKeys)();
    } catch (error) {
      options.logger.warn("account.local_credentials_purge_failed", {
        source: "provider_api_keys",
        error: error instanceof Error ? error.message : String(error),
      });
    }
    for (const context of options.getContexts()) {
      for (const [source, service] of [
        ["linear_credentials", context.linearCredentialService],
        ["jira_credentials", context.jiraCredentialService],
        ["github_pat", context.githubService ? { purgeAccountCredentials: context.githubService.purgeAccountPat } : null],
      ] as const) {
        try {
          service?.purgeAccountCredentials?.();
        } catch (error) {
          options.logger.warn("account.local_credentials_purge_failed", {
            source,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  };

  let accountMigrationGeneration = 0;
  const purgeAccountState = (): void => {
    accountMigrationGeneration += 1;
    accountVaultStore?.purge();
    void passwordService?.purge().catch((error: unknown) => {
      options.logger.warn("passwords.purge_failed", { error: error instanceof Error ? error.name : "unknown" });
    });
    purgeAccountOwnedCredentials();
  };

  let migrationStarted = false;
  let lastAccountUserId = accountStoreUserId();
  const unsubscribeAccountSignedOut = options.accountAuthService.onSignedOut?.((event) => {
    purgeAccountState();
    const reason = event?.reason ?? options.accountAuthService.getStatus().signedOutNotice?.reason ?? null;
    if (reason === "removed_from_account" || reason === "removed_here") {
      void clearRemovedAccountData({
        adeDir: options.accountStoreAdeDir,
        receiptDir: options.receiptDir,
        accountSettingsStore,
        accountVaultStore,
        passwordService,
        logger: options.logger,
      }).catch((error: unknown) => {
        options.logger.warn("account.removed_cleanup_failed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      });
    }
    migrationStarted = false;
    lastAccountUserId = null;
  });
  if (unsubscribeAccountSignedOut) options.teardown.push(unsubscribeAccountSignedOut);

  const accountMigrationRunner = options.enabled
    ? createAccountMigrationRunner({
      accountBridge: { status: () => options.accountAuthService.getStatus() },
      accountVaultBridge,
      accountSettingsBridge: {
        async list(scope) {
          const store = accountSettingsStore;
          return store
            ? { ok: true, value: store.list(scope) }
            : { ok: false, unavailable: true, message: HEADLESS_ACCOUNT_SETTINGS_UNAVAILABLE_MESSAGE };
        },
        async set(scope, key, value, writeOptions) {
          const store = accountSettingsStore;
          if (!store) return { ok: false, unavailable: true, message: HEADLESS_ACCOUNT_SETTINGS_UNAVAILABLE_MESSAGE };
          return store.set(scope, key, value, writeOptions)
            ? { ok: true, value: null }
            : { ok: false, rejected: true, message: HEADLESS_ACCOUNT_SETTINGS_REJECTED_MESSAGE };
        },
        async deletedKeys(scope) {
          const store = accountSettingsStore;
          return store
            ? { ok: true, value: store.deletedKeys(scope) }
            : { ok: false, unavailable: true, message: HEADLESS_ACCOUNT_SETTINGS_UNAVAILABLE_MESSAGE };
        },
        async syncStatus() {
          const store = accountSettingsStore;
          return store
            ? { ok: true, value: await store.sync() }
            : { ok: false, unavailable: true, message: HEADLESS_ACCOUNT_SETTINGS_UNAVAILABLE_MESSAGE };
        },
      },
      getContexts: options.getContexts,
      getLogger: () => options.logger,
      getReceiptDir: () => options.receiptDir,
      getAccountMigrationGeneration: () => accountMigrationGeneration,
      onMigrationSettled: (complete) => {
        if (!complete) migrationStarted = false;
      },
    })
    : null;

  const startAccountMigration = (): void => {
    if (!accountMigrationRunner || migrationStarted || !accountStoreUserId()) return;
    // `start()` declines while a previous owner's run is still winding down;
    // leave the flag clear so the next ready tick tries again for this user.
    migrationStarted = accountMigrationRunner.start();
  };

  let hydrationInFlight: Promise<void> | null = null;
  /**
   * Pull every open project's account secrets out of the vault.
   *
   * Deliberately NOT behind `migrationStarted`. The migration runs once per
   * process, so anything behind that latch can never see a secret another
   * machine adds later — which is how a secret could reach the vault and never
   * reach the second machine. The vault sync calls this on each tick that
   * reports "ready", the one event that says new rows may have landed.
   */
  const pullAccountSecrets = (): void => {
    if (!accountVaultStore || !accountStoreUserId()) return;
    if (hydrationInFlight) return;
    hydrationInFlight = (async () => {
      for (const context of options.getContexts()) {
        try {
          // Old per-project secrets move into Passwords & Secrets (a no-op once done).
          await context.projectSecretService?.migrateLegacy();
          // Integration connections follow the project too (Linear, Jira).
          await context.linearCredentialService?.hydrateFromVault();
          await context.jiraCredentialService?.hydrateFromVault();
          // A pasted GitHub token follows the account (machine-wide, so any context will do).
          await context.githubService?.hydratePatFromVault?.();
        } catch (error) {
          options.logger.warn("account.vault_hydrate_failed", {
            source: "project_context",
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    })().finally(() => {
      hydrationInFlight = null;
    });
  };

  /**
   * What every vault-ready tick does: take what other machines added, then run
   * the one-shot migration for anything still only local.
   */
  const onVaultReady = (): void => {
    pullAccountSecrets();
    startAccountMigration();
  };

  if (accountVaultStore) {
    options.teardown.push(accountVaultStore.startPeriodicSync(undefined, (status) => {
      if (status !== "ready" || !options.enabled) return;
      onVaultReady();
    }));
  }

  let initializationInFlight: Promise<void> | null = null;
  const initialize = async (): Promise<void> => {
    if (!accountMigrationRunner || !accountVaultStore || !accountStoreUserId()) return;
    if (initializationInFlight) return initializationInFlight;
    initializationInFlight = (async () => {
      let status: Awaited<ReturnType<AccountVaultStore["sync"]>> = "failed";
      try {
        status = await accountVaultStore!.sync();
      } catch (error) {
        options.logger.warn("account.vault_initial_sync_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      if (status !== "ready") {
        options.logger.warn("account.migration_skipped_vault_unavailable", { status });
        return;
      }
      // A project that opens after the migration still gets its account
      // secrets; the pull is not part of the one-shot migration.
      onVaultReady();
    })().finally(() => {
      initializationInFlight = null;
    });
    return initializationInFlight;
  };

  options.teardown.push(options.accountAuthService.onSignedIn(() => {
    const nextAccountUserId = accountStoreUserId();
    if (lastAccountUserId && nextAccountUserId && lastAccountUserId !== nextAccountUserId) {
      purgeAccountState();
      migrationStarted = false;
    }
    lastAccountUserId = nextAccountUserId;
    void initialize();
  }));

  return {
    accountSettingsStore,
    accountVaultStore,
    passwordService,
    getAccountVault: () => accountVaultStore ? accountVaultBridge : null,
    /** This machine's sync device id, the one its account-settings writes carry. */
    getAccountDeviceId: accountStoreDeviceId,
    /** The signed-in account's id, or null when signed out. */
    getAccountUserId: accountStoreUserId,
    initialize,
  };
}
