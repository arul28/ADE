/**
 * Sign out on this computer of a login DAEX doesn't copy between computers:
 * Copilot's own login, Muse's, Droid's in the OS keyring, Antigravity's and
 * Qwen's account login (its saved keys are in its settings, and stay).
 * Each login stays valid on every other computer that has one.
 */
import fs from "node:fs";
import path from "node:path";
import type { ProviderLoginProvider } from "../../../shared/types/providerLogins";
import { signOutCopilotLogin } from "../chat/copilotSdkPool";
import { runLogoutCommand } from "../providerAccounts/signOutProviderAccount";
import { requirePinnedProviderCli } from "../pty/pinnedProviderCli";
import { userProcessEnv } from "../shared/hostRuntimeEnv";
import { copilotConfigHome, qwenConfigHome } from "../shared/providerConfigHomes";
import { antigravityKeyringItemExists, invalidateAntigravityAuthCache, removeAntigravityKeyringItem } from "./antigravityAuth";
import { droidSavedLoginFiles, readAgentCliSavedLogin, readCopilotSavedLogins } from "./authDetector";

/** Null: there was nothing of its own to sign out of. `next`: the account it uses instead now (Copilot keeps several). */
export type ProviderOwnSignOut = { next: string | null } | null;

export async function signOutOfOwnLogin(provider: ProviderLoginProvider): Promise<ProviderOwnSignOut> {
  const env = userProcessEnv();
  const done: ProviderOwnSignOut = { next: null };
  if (provider === "copilot") {
    const [current] = await readCopilotSavedLogins(env);
    if (!current) return null;
    await signOutCopilotLogin({ env, baseDirectory: copilotConfigHome({ env }), ...current });
    const left = await readCopilotSavedLogins(env);
    if (left.some(({ host, login }) => host === current.host && login === current.login)) throw new Error("Copilot kept this sign-in.");
    return { next: left[0]?.login ?? null };
  }
  if (provider === "muse") {
    if (!(await readAgentCliSavedLogin("muse", env)).signedIn) return null;
    const cli = await requirePinnedProviderCli("muse");
    await runLogoutCommand({ command: cli.command, args: [...cli.leadingArgs, "logout"], env: cli.env });
    return done;
  }
  if (provider === "droid") {
    const files = droidSavedLoginFiles(env).filter((file) => fs.existsSync(file));
    for (const file of files) await fs.promises.rm(file, { force: true });
    return files.length ? done : null;
  }
  if (provider === "qwen") {
    const files = ["oauth_creds.json", "subscription_credentials.json"]
      .map((name) => path.join(qwenConfigHome({ env }), name)).filter((file) => fs.existsSync(file));
    for (const file of files) await fs.promises.rm(file, { force: true });
    return files.length ? done : null;
  }
  if (provider === "antigravity") {
    // A cached "no item" may be older than the sign-in.
    invalidateAntigravityAuthCache();
    if (!await antigravityKeyringItemExists(env)) return null;
    await removeAntigravityKeyringItem(env);
    return done;
  }
  return null;
}
