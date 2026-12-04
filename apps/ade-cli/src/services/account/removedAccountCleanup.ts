import fs from "node:fs";
import path from "node:path";
import { clearComposioActiveCache } from "../../../../desktop/src/main/services/composio/composioAppsCache";
import { GITHUB_APP_USER_TOKEN_KEY } from "../../../../desktop/src/main/services/github/githubAppUserAuthService";
import {
  emptyAppliedState,
  readAppliedState,
  removeApplied,
  writeAppliedState,
} from "../../../../desktop/src/main/services/providerLogins/providerLoginApply";
import { shortHash } from "../../../../desktop/src/main/services/providerLogins/providerLoginPayload";
import { setCopilotCarriedToken } from "../../../../desktop/src/main/services/providerLogins/providerLoginCopilotEnv";
import { providerLoginSync } from "../../../../desktop/src/main/services/providerLogins/providerLoginSync";
import { RemoteTargetRegistry } from "../../../../desktop/src/main/services/remoteRuntime/remoteTargetRegistry";
import { DesktopPairedMachineStore } from "../../../../desktop/src/main/services/remoteRuntime/syncPairedMachineStore";
import { writeFileAtomic } from "../../../../desktop/src/main/services/state/durableFile";
import type { SyncCredentialStore } from "../credentials/credentialStore";
import { purgeInstalledAccountLaneIndexPublisher } from "./accountLaneIndexPublisher";
import { reconcileAccountOwnedMachineTrust } from "./accountMachineDirectoryService";

export type RemovedAccountCleanupLogger = {
  info?: (event: string, meta?: Record<string, unknown>) => void;
  warn?: (event: string, meta?: Record<string, unknown>) => void;
};

export type RemovedAccountCleanupDeps = {
  /** Machine DAEX home (`~/.daex`, `~/.ade`, etc.). */
  adeDir: string;
  /** Machine secrets folder (`<adeDir>/secrets`). */
  secretsDir?: string;
  /** Optional migration receipts directory to clear. */
  receiptDir?: string | null;
  /** Credential store holding account-scoped tokens (such as the account GitHub App token). */
  credentialStore?: Pick<SyncCredentialStore, "deleteSync"> | null;
  /** Live stores to purge in-memory before deleting their disk caches. */
  accountSettingsStore?: { purge(): void } | null;
  accountVaultStore?: { purge(): void } | null;
  passwordService?: { purge(): Promise<unknown> } | null;
  accountProjectSync?: { purge(): void } | null;
  accountLaneIndexPublisher?: { purge(): void } | null;
  /** Custom env map for clearing carried env vars (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
  logger?: RemovedAccountCleanupLogger;
};

const MACHINES_FORGOTTEN_MARKER_FILE = "machines-forgotten-at.json";

function safeRemove(filePath: string, recursive: boolean, logger?: RemovedAccountCleanupLogger, label?: string): void {
  try {
    fs.rmSync(filePath, { force: true, recursive, maxRetries: 3, retryDelay: 50 });
  } catch (error) {
    logger?.warn?.("account.removed_cleanup_file_failed", {
      item: label ?? path.basename(filePath),
      code: (error as NodeJS.ErrnoException | null)?.code ?? null,
    });
  }
}

/**
 * Remove any provider sign-ins that DAEX copied down from the account onto this
 * computer (recorded in `<adeDir>/provider-logins/applied.json`). Never removes
 * sign-ins the person made on this computer itself (e.g. `~/.claude`,
 * `~/.codex`, `gh`, or local API keys).
 */
async function removeCopiedProviderSignIns(
  adeDir: string,
  env: NodeJS.ProcessEnv,
  logger?: RemovedAccountCleanupLogger,
): Promise<void> {
  // If providerLoginSync is active in this process, let it cancel any in-flight
  // apply pass and drop its in-memory caches first.
  try {
    providerLoginSync()?.forgetAccount();
  } catch (error) {
    logger?.warn?.("account.removed_cleanup_provider_sync_failed", {
      error: error instanceof Error ? error.name : "unknown",
    });
  }

  // Always run a direct disk pass against `provider-logins/applied.json` too,
  // because `providerLoginSync` may not be installed (e.g. headless/sync-off
  // restart) or may still be running asynchronously. `removeApplied` checks
  // each entry's recorded hashes before touching anything and leaves local
  // user sign-ins untouched.
  const state = readAppliedState(adeDir);
  if (state) {
    const left: typeof state.applied = {};
    for (const [place, entry] of Object.entries(state.applied)) {
      try {
        await removeApplied(entry);
      } catch (error) {
        left[place] = entry;
        logger?.warn?.("account.removed_cleanup_applied_failed", {
          place,
          code: (error as NodeJS.ErrnoException | null)?.code ?? null,
        });
      }
    }
    for (const [name, valueHash] of Object.entries(state.env)) {
      const value = env[name];
      if (value != null && shortHash(value) === valueHash) delete env[name];
    }
    if (Object.keys(left).length > 0) {
      writeAppliedState(adeDir, { ...emptyAppliedState(null), applied: left });
    } else {
      safeRemove(path.join(adeDir, "provider-logins", "applied.json"), false, logger, "provider-logins/applied.json");
    }
  } else {
    safeRemove(path.join(adeDir, "provider-logins", "applied.json"), false, logger, "provider-logins/applied.json");
  }
  setCopilotCarriedToken(null);
  safeRemove(path.join(adeDir, "provider-logins", "state.json"), false, logger, "provider-logins/state.json");
}

/**
 * Clear all account-owned data on a computer that was removed from the account
 * (`removed_from_account` / `removed_here`):
 *
 * - Copied provider sign-ins and account-owned tokens (account GitHub App token)
 * - Saved secrets (account vault + Passwords & Secrets cache)
 * - Synced settings (`account-settings.json`, `account-settings-move.state.json`)
 * - Account caches (`account-projects.json`, `account-lanes.json`,
 *   `composio-active.json`, saved remote machines / pairings, migration receipts)
 *
 * Strictly NEVER deletes repositories, lanes, worktrees, unpushed work,
 * `projects.json`, or sign-ins the person made on this computer itself.
 */
export async function clearRemovedAccountData(deps: RemovedAccountCleanupDeps): Promise<void> {
  const { adeDir, logger } = deps;
  const secretsDir = deps.secretsDir ?? path.join(adeDir, "secrets");
  const env = deps.env ?? process.env;

  // 1. Live in-memory account stores + disk caches.
  try {
    deps.accountVaultStore?.purge();
  } catch (error) {
    logger?.warn?.("account.removed_cleanup_vault_failed", { error: error instanceof Error ? error.name : "unknown" });
  }
  safeRemove(path.join(adeDir, "account-vault.json.enc"), false, logger, "account-vault.json.enc");
  safeRemove(path.join(adeDir, "account-vault.json"), false, logger, "account-vault.json");

  if (deps.passwordService) {
    await deps.passwordService.purge().catch((error: unknown) => {
      logger?.warn?.("account.removed_cleanup_passwords_failed", { error: error instanceof Error ? error.name : "unknown" });
    });
  }

  try {
    deps.accountSettingsStore?.purge();
  } catch (error) {
    logger?.warn?.("account.removed_cleanup_settings_failed", { error: error instanceof Error ? error.name : "unknown" });
  }
  safeRemove(path.join(adeDir, "account-settings.json"), false, logger, "account-settings.json");
  safeRemove(path.join(adeDir, "account-settings-move.state.json"), false, logger, "account-settings-move.state.json");

  // 2. Account project/lane/app caches (NEVER projects.json, repos, lanes, or worktrees).
  try {
    deps.accountProjectSync?.purge();
  } catch (error) {
    logger?.warn?.("account.removed_cleanup_projects_failed", { error: error instanceof Error ? error.name : "unknown" });
  }
  safeRemove(path.join(adeDir, "account-projects.json"), false, logger, "account-projects.json");

  try {
    if (deps.accountLaneIndexPublisher) {
      deps.accountLaneIndexPublisher.purge();
    } else {
      purgeInstalledAccountLaneIndexPublisher();
    }
  } catch (error) {
    logger?.warn?.("account.removed_cleanup_lanes_failed", { error: error instanceof Error ? error.name : "unknown" });
  }
  safeRemove(path.join(adeDir, "account-lanes.json"), false, logger, "account-lanes.json");

  clearComposioActiveCache(adeDir);

  if (deps.receiptDir) {
    safeRemove(deps.receiptDir, true, logger, "account-migration-receipts");
  }

  // 3. Account-owned tokens (the DAEX GitHub App user token, never the user's `gh` login).
  try {
    deps.credentialStore?.deleteSync(GITHUB_APP_USER_TOKEN_KEY);
  } catch (error) {
    logger?.warn?.("account.removed_cleanup_github_app_failed", { error: error instanceof Error ? error.name : "unknown" });
  }

  // 4. Saved remote machines and paired-machine credentials held for this account
  //    (desktop, agent bridge, and CTO/scout bridge).
  try {
    const targetRegistry = new RemoteTargetRegistry(path.join(secretsDir, "remote-machines.json"));
    const desktopPairedStore = new DesktopPairedMachineStore({
      filePath: path.join(secretsDir, "desktop-paired-machines.json"),
    });
    reconcileAccountOwnedMachineTrust(null, {
      signedOut: true,
      pairedStore: desktopPairedStore,
      targetRegistry,
    });
    for (const storeFile of ["agent-paired-machines.json", "cto-paired-machines.json"]) {
      const storePath = path.join(secretsDir, storeFile);
      if (!fs.existsSync(storePath)) continue;
      const bridgePairedStore = new DesktopPairedMachineStore({ filePath: storePath });
      reconcileAccountOwnedMachineTrust(null, {
        signedOut: true,
        pairedStore: bridgePairedStore,
      });
    }
    fs.mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
    writeFileAtomic(
      path.join(secretsDir, MACHINES_FORGOTTEN_MARKER_FILE),
      `${JSON.stringify({ forgottenAt: Date.now() })}\n`,
      { mode: 0o600 },
    );
  } catch (error) {
    logger?.warn?.("account.removed_cleanup_machines_failed", { error: error instanceof Error ? error.name : "unknown" });
  }

  // 5. Provider sign-ins copied from the account (strictly applied-only; local sign-ins stay).
  await removeCopiedProviderSignIns(adeDir, env, logger);

  logger?.info?.("account.removed_data_cleared", {});
}
