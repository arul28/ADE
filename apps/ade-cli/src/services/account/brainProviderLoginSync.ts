import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { ProviderLoginCaptureOffReason } from "../../../../desktop/src/shared/types/providerLogins";
import { ADE_CLOUD_NAME } from "../../../../desktop/src/shared/adeCloudMachine";
import type { AccountAuthService } from "./accountAuthService";
import { getSharedAccountDirectoryBaseUrl } from "./sharedAccountAuthService";

type Logger = {
  debug: (event: string, data?: Record<string, unknown>) => void;
  info: (event: string, data?: Record<string, unknown>) => void;
  warn: (event: string, data?: Record<string, unknown>) => void;
  error: (event: string, data?: Record<string, unknown>) => void;
};

/** The most the list of the account's cloud computers may take; then the answer is unknown. */
const CLOUD_COMPUTER_READ_TIMEOUT_MS = 15_000;
/** The most the first capture waits for this machine's display name (its probe gives up at 2 s). */
const DISPLAY_NAME_WAIT_MS = 3_000;

/**
 * "Sign out everywhere" for Codex: its own logout, run on the full copy of the
 * login in a folder of its own, so no account home on this computer is touched.
 */
async function endCodexLogin(authJson: Buffer, logger: Logger): Promise<boolean> {
  const { runLogoutCommand } = await import("../../../../desktop/src/main/services/providerAccounts/signOutProviderAccount");
  const home = await fs.promises.mkdtemp(path.join(os.tmpdir(), "daex-codex-sign-out-"));
  try {
    await fs.promises.writeFile(path.join(home, "auth.json"), authJson, { mode: 0o600 });
    await runLogoutCommand({ command: "codex", args: ["logout"], env: { CODEX_HOME: home } });
    return true;
  } catch (error) {
    logger.warn("provider_login.end_codex_failed", { name: error instanceof Error ? error.name : "unknown" });
    return false;
  } finally {
    await fs.promises.rm(home, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Start the brain's one sign-in sync (P5). With `staticOff` set, no account
 * store is opened and nothing runs; `status` still says why.
 */
export async function installBrainProviderLoginSync(args: {
  staticOff: Extract<ProviderLoginCaptureOffReason, "embedded" | "dev_brain" | "sync_off"> | null;
  adeDir: string;
  secretsDir: string;
  accountAuthService: Pick<AccountAuthService, "getStatus" | "getAccessToken" | "onSignedIn" | "onSignedOut">;
  logger: Logger;
}): Promise<void> {
  const [
    { createProviderLoginSync, installProviderLoginSync, providerLoginSync },
    { cloudAccessDepsFor, getCloudProvider, onCloudAccessAnswerChanged, readCloudAccessState },
    { getOrCreateLocalAccountMachineIdentity },
    { isAdeCloudComputer },
    { BORROW_RENEW_AHEAD_MS, renewProviderLogin, withMachineRenewLock },
    { codexConfigHome, grokConfigHome },
    { createCloudComputerCheck },
    { createHeadlessAccountVaultBridge },
    { OPENCODE_RENEW_AHEAD_MS, createOpenCodeCarryWriter, renewOpenCodeLogin },
    { setOpenCodeCredentialWriter },
    { getMachineProviderInstanceStore: accountStore },
    { isBaseProviderInstance },
  ] = await Promise.all([
    import("../../../../desktop/src/main/services/providerLogins/providerLoginSync"),
    import("../../../../desktop/src/main/services/adeCloud/cloudAccess"),
    import("../../../../desktop/src/main/services/account/localMachineIdentity"),
    import("../../../../desktop/src/main/services/adeCloud/cloudComputerRules"),
    import("../proxy/borrowedLogins"),
    import("../../../../desktop/src/main/services/shared/providerConfigHomes"),
    import("../../../../desktop/src/main/services/providerLogins/providerLoginCloudComputers"),
    import("./accountRuntimeLifecycle"),
    import("../../../../desktop/src/main/services/opencode/openCodeCarryWriter"),
    import("../../../../desktop/src/main/services/providerLogins/providerLoginApply"),
    import("../providerInstances/providerInstanceStore"),
    import("../../../../desktop/src/shared/types/providerInstances"),
  ]);
  // The name the machine directory and the Usage page show ("Mac Studio"), not
  // the network hostname. A sign-in keeps the label it was captured under, so
  // the first capture waits for the name (the macOS ComputerName probe, at
  // most its own 2 s) instead of labelling it with the hostname; a failure or
  // a slow probe leaves the hostname, and never holds the sync up for long.
  let displayName: (() => string) | null = null;
  // A cloud computer is "ADE Cloud" (below): no name to wait for, and turns wait for this install.
  if (!args.staticOff && !isAdeCloudComputer()) {
    await Promise.race([
      import("../sync/deviceRegistryService")
        .then(async (module) => {
          displayName = module.resolveDeviceDisplayName;
          await module.resolveDeviceDisplayNameSettled();
        })
        .catch(() => undefined),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, DISPLAY_NAME_WAIT_MS);
        timer.unref?.();
      }),
    ]);
  }
  const machineLabel = (): string => {
    // A cloud computer's own name is its instance id: people see "ADE Cloud".
    if (isAdeCloudComputer()) return ADE_CLOUD_NAME;
    try {
      return displayName?.().trim() || os.hostname();
    } catch {
      return os.hostname();
    }
  };
  const stores = args.staticOff ? null : (await import("./machineAccountStores")).getMachineAccountStores(args.logger);
  // The same store, as `decideRotatingRenewal` reads it: the takeover on a
  // cloud computer and the claim back on the origin (step 3b).
  const rotatingVault = stores ? createHeadlessAccountVaultBridge(() => stores.vault) : null;
  const renewLockDir = path.join(args.adeDir, "proxy", "auth");
  const accessDeps = cloudAccessDepsFor({
    account: () => args.accountAuthService,
    directoryBaseUrl: () => getSharedAccountDirectoryBaseUrl(),
    logger: args.logger,
  });
  const accountId = (): string | null => {
    const status = args.accountAuthService.getStatus();
    return status.signedIn ? status.userId?.trim() || null : null;
  };
  // "A cloud computer exists" (B2): one lazy list of the account's computers,
  // asked only by the renewal planner when a sign-in owned here is otherwise
  // due. A cloud computer has no planner, so it never asks. The brain's own
  // cloud actions also tell it, free (adeActions/registry.ts).
  const cloudComputers = args.staticOff || isAdeCloudComputer() ? null : createCloudComputerCheck({
    accountId,
    count: async () => {
      const provider = await getCloudProvider(accessDeps);
      if (!provider) return null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), CLOUD_COMPUTER_READ_TIMEOUT_MS);
        timer.unref?.();
      });
      try {
        const instances = await Promise.race([provider.listInstances(), deadline]);
        return instances ? instances.filter((instance) => instance.status !== "deleted" && instance.status !== "failed").length : null;
      } finally {
        clearTimeout(timer);
      }
    },
    logger: args.logger,
  });
  // OpenCode's sign-in is a row of ADE's OpenCode store: apply writes it through OpenCode's own server.
  if (!args.staticOff) setOpenCodeCredentialWriter(createOpenCodeCarryWriter(args.logger));
  installProviderLoginSync(createProviderLoginSync({
    adeDir: args.adeDir,
    staticOff: args.staticOff,
    vault: () => stores?.vault ?? null,
    settings: () => stores?.settings ?? null,
    accountUserId: accountId,
    machine: () => {
      try {
        const identity = getOrCreateLocalAccountMachineIdentity({ secretsDir: args.secretsDir });
        return { machineKey: identity.machineKey, deviceId: identity.deviceId, label: machineLabel(), platform: process.platform };
      } catch {
        return null;
      }
    },
    cloudAccess: (options) => readCloudAccessState(accessDeps, options),
    onCloudAccessChanged: onCloudAccessAnswerChanged,
    cloudComputer: isAdeCloudComputer(),
    logger: args.logger,
    // Renewal ahead on the owner computer (step 3a), and on a cloud computer
    // that took the renewal over (step 3b): the proxy's renew call,
    // under the machine lock its own keeper takes. The base login of each
    // provider is the one capture reads (`CODEX_HOME`, `GROK_HOME`, ADE's
    // OpenCode store). OpenCode renews through ADE's own OpenCode server.
    renewer: {
      aheadMs: { codex: BORROW_RENEW_AHEAD_MS.codex, grok: BORROW_RENEW_AHEAD_MS.grok, opencode: OPENCODE_RENEW_AHEAD_MS },
      renew: async (provider, home) => {
        if (provider === "opencode") return await withMachineRenewLock(renewLockDir, () => renewOpenCodeLogin(args.logger));
        if (provider !== "codex" && provider !== "grok") return false;
        const configHome = home ?? (provider === "codex" ? codexConfigHome({ env: process.env }) : grokConfigHome({ env: process.env }));
        return await withMachineRenewLock(
          renewLockDir,
          () => renewProviderLogin({ id: home ? path.basename(home) : provider, provider, configHome, isDefault: !home }, process.env),
        );
      },
      // The write-back on the origin takes the same lock: never a write while ADE's keeper renews the file.
      withLock: (fn) => withMachineRenewLock(renewLockDir, fn),
    },
    rotatingVault: () => rotatingVault,
    codexAccounts: {
      list: () => accountStore().list("codex").filter((account) => !isBaseProviderInstance(account)).map(({ id, configHome }) => ({ id, configHome })),
      create: () => {
        const { instance } = accountStore().create({ provider: "codex" });
        return { id: instance.id, configHome: instance.configHome };
      },
      remove: (id) => void accountStore().remove(id),
      changed: () => void accountStore().refreshAccounts("codex").catch(() => undefined),
    },
    signOutOfOwnLogin: async (provider) =>
      await (await import("../../../../desktop/src/main/services/ai/providerOwnSignOut")).signOutOfOwnLogin(provider),
    endCodexLogin: (authJson) => endCodexLogin(authJson, args.logger),
    ...(cloudComputers ? { cloudComputerExists: () => cloudComputers.exists() } : {}),
  }));
  if (args.staticOff) return;
  // Sign-in asks the ADE Cloud answer once; sign-out leaves the ticks at once.
  args.accountAuthService.onSignedIn(() => void providerLoginSync()?.refreshAccess());
  args.accountAuthService.onSignedOut?.(() => {
    const sync = providerLoginSync();
    sync?.forgetAccount();
    void sync?.refreshAccess();
  });
}
