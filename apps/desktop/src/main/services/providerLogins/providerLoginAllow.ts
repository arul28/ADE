/**
 * The person's one read that the background never makes:
 *
 * - The OS keyring read (§3.7): Antigravity's sign-in, kept by the agy CLI
 *   in this computer's Keychain (macOS), Credential Manager (Windows) or
 *   keyring (Linux). One read on the person's Allow; macOS and a locked
 *   Linux keyring ask the person first.
 *
 * Also the keyring and GitHub CLI parts of the status.
 */

import fs from "node:fs";

import { ACCOUNT_SCOPE_ALL } from "../../../shared/accountSettingsScope";
import { AdeExpectedError } from "../../../shared/expectedError";
import type {
  ProviderLoginCaptureOffReason,
  ProviderLoginGhCliStatus,
  ProviderLoginLocalState,
  ProviderLoginProvider,
  ProviderLoginProviderStatus,
  ProviderLoginStatus,
} from "../../../shared/types/providerLogins";
import {
  antigravityBundle,
  antigravitySlotFromLogin,
  carryRow,
  type CarryContext,
  type ParsedLogin,
} from "./providerLoginCarry";
import { readGhHostsGithubCom } from "./providerLoginGhCli";
import { notifyProviderLoginsChanged } from "./providerLoginHooks";
import {
  KEYRING_STORE,
  KEYRING_STORE_NAME,
  antigravityKeychainAccount,
  decodeKeychainSecret,
  isKeyringPlatform,
  readKeychainSecret,
  type AntigravityKeychainSlot,
  type KeychainReadFailure,
  type KeyringPlatform,
} from "./providerLoginKeychain";
import {
  PROVIDER_LOGIN_VAULT_KIND,
  loginContentHash,
  originId,
  providerLoginKey,
  shortHash,
} from "./providerLoginPayload";
import { writeProviderLoginState } from "./providerLoginState";
import {
  OFF_MESSAGES,
  type LoginMemo,
  type ProviderLoginVault,
  type SyncShared,
  type VaultRow,
} from "./providerLoginSyncShared";
import { antigravityKeyringItemExists, invalidateAntigravityAuthCache, peekAntigravityKeyringPresent } from "../ai/antigravityAuth";
import { ghHostsFiles } from "../shared/providerConfigHomes";
import { BRAND } from "../../../shared/brand";

/** The Allow line before the first read, per OS. */
const KEYRING_ALLOW_HINT: Record<KeyringPlatform, string> = {
  darwin: `Antigravity keeps this sign-in in this Mac's Keychain. To use it on ${BRAND.CLOUD_NAME}, let ${BRAND.NAME} copy it into your ${BRAND.NAME} account; macOS may ask you first.`,
  win32: `Antigravity keeps this sign-in in this computer's Credential Manager. To use it on ${BRAND.CLOUD_NAME}, let ${BRAND.NAME} copy it into your ${BRAND.NAME} account.`,
  linux: `Antigravity keeps this sign-in in this computer's keyring. To use it on ${BRAND.CLOUD_NAME}, let ${BRAND.NAME} copy it into your ${BRAND.NAME} account; the keyring may ask you to unlock it.`,
};

/** The line once a copy is in the account. Copying again is only needed after a new sign-in here. */
function keyringCopiedLine(allowedAt: Date): string {
  const day = allowedAt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  return `Your ${BRAND.NAME} account has a copy of this sign-in, made on ${day}. Copy it again only after you sign in to Antigravity again on this computer.`;
}

/** What the person reads when the keyring read did not give a sign-in. */
function keyringReadMessage(platform: KeyringPlatform, reason: KeychainReadFailure): string {
  switch (reason) {
    case "not_found":
      return platform === "darwin" ? "This computer's Keychain has no Antigravity sign-in. Sign in with the agy CLI first, then allow again."
        : platform === "win32" ? "Credential Manager on this computer has no Antigravity sign-in. Sign in with the agy CLI first, then allow again."
          : "This computer's keyring has no Antigravity sign-in. Sign in with the agy CLI first, then allow again.";
    case "denied":
      return `macOS did not let ${BRAND.NAME} read it. Allow again, and choose Allow when macOS asks.`;
    case "timeout":
      return platform === "darwin" ? "macOS asked, but there was no answer in 2 minutes. Allow again."
        : platform === "win32" ? "Credential Manager did not answer in time. Allow again."
          : "The keyring did not answer in 2 minutes. If it asked to unlock, unlock it, then allow again.";
    case "unavailable":
      return platform === "darwin" ? `${BRAND.NAME} couldn't open the Keychain on this computer.`
        : platform === "win32" ? `${BRAND.NAME} couldn't open Credential Manager on this computer. Windows PowerShell may be blocked here.`
          : `${BRAND.NAME} couldn't reach the keyring on this computer. Install secret-tool (libsecret-tools), unlock the keyring, then allow again.`;
    default:
      return `${BRAND.NAME} couldn't read ${KEYRING_STORE_NAME[platform]}. Try again.`;
  }
}

/** The sign-in in Antigravity's keyring item, or null when it holds none. */
export function keyringLogin(slot: AntigravityKeychainSlot, token: Buffer, ctx: CarryContext): ParsedLogin | null {
  const bundle = antigravityBundle(ctx, slot);
  const parsed = carryRow("antigravity").parse!(bundle, new Map([[bundle.files[0]!.rel, token]]), ctx);
  return "unreadable" in parsed ? null : parsed.logins[0] ?? null;
}

export function createAllow(s: SyncShared) {
  const { deps, now, platform, ctx, jobs } = s;
  const { captureOffReason, loadState } = s;

  /**
   * Copy Antigravity's sign-in from this computer's OS keyring into the
   * account: one read (`readKeychainSecret`), which macOS, or a locked Linux
   * keyring, asks the person about. On a person's own desktop only (never on a
   * cloud computer), behind the same gates as capture. Never runs in a pass or
   * on a timer.
   */
  async function allowKeychain(args: { provider: ProviderLoginProvider; slot?: AntigravityKeychainSlot | null }): Promise<ProviderLoginStatus> {
    if (args.provider !== "antigravity") throw new Error("Only Antigravity's sign-in is copied from the OS keyring.");
    if (deps.cloudComputer) throw new Error("A cloud computer does not copy a sign-in from a keyring. Allow it on your own computer.");
    if (!isKeyringPlatform(platform)) throw new Error(`${BRAND.NAME} copies a sign-in from the OS keyring only on macOS, Windows and Linux.`);
    const keyringPlatform: KeyringPlatform = platform;
    const store = KEYRING_STORE_NAME[keyringPlatform];
    const off = await captureOffReason();
    if (off) throw new Error(OFF_MESSAGES[off]);
    // The read can wait minutes on a macOS or keyring prompt: the account and
    // the sharing switch are checked again after it, before anything is sent.
    const accountBeforeRead = deps.accountUserId();
    // agy keeps one item for both Google methods; the login itself names the slot.
    const requestedSlot: AntigravityKeychainSlot | null = args.slot ?? null;
    const read = await readKeychainSecret({ account: antigravityKeychainAccount(requestedSlot ?? "personal"), platform: keyringPlatform, env: ctx.env });
    deps.logger.info("provider_login.keychain_read", { provider: "antigravity", platform: keyringPlatform, result: read.ok ? "ok" : read.reason });
    if (!read.ok) throw new Error(keyringReadMessage(keyringPlatform, read.reason));
    const token = decodeKeychainSecret(read.data);
    if (!token) throw new Error(`${BRAND.NAME} found the Antigravity item in ${store} but could not read a sign-in from it.`);
    // Behind the pass in flight, so the marks file has one writer.
    while (s.inFlight) await s.inFlight.catch(() => undefined);
    const vault = deps.vault();
    const machine = deps.machine();
    const accountUserId = deps.accountUserId();
    if (!vault || !machine || !accountUserId) throw new Error(OFF_MESSAGES.vault_unavailable);
    if (accountUserId !== accountBeforeRead) throw new Error(`You switched ${BRAND.NAME} accounts while ${BRAND.NAME} was reading the sign-in. Allow again.`);
    const offAfterRead = await captureOffReason();
    if (offAfterRead) throw new Error(OFF_MESSAGES[offAfterRead]);
    let slot: AntigravityKeychainSlot = requestedSlot ?? "personal";
    if (!requestedSlot) {
      try {
        slot = antigravitySlotFromLogin(JSON.parse(token.toString("utf8")) as Record<string, unknown>);
      } catch {
        // Not JSON: parse below refuses it.
      }
    }
    const login = keyringLogin(slot, token, ctx);
    if (!login) throw new Error(`${BRAND.NAME} found the Antigravity item in ${store} but could not read a sign-in from it.`);
    const origin12 = originId(machine.machineKey);
    const state = loadState(accountUserId);
    const rows = new Map<string, VaultRow>();
    for (const vaultRow of vault.list(ACCOUNT_SCOPE_ALL)) {
      if (vaultRow.kind === PROVIDER_LOGIN_VAULT_KIND) rows.set(vaultRow.key, vaultRow);
    }
    const memo: LoginMemo = {
      slot: login.slot,
      key: providerLoginKey("antigravity", origin12, login.slot),
      contentHash: loginContentHash(login),
      familyHash: shortHash(login.familySecret),
      class: login.class,
      expiresAt: login.expiresAt,
      account: login.account,
    };
    memo.key = jobs.ownKeyOf({ provider: "antigravity", memo, vault, rows, state });
    const decision = jobs.decide(memo, vault, rows, state, machine);
    const local: ProviderLoginLocalState = decision.push ? jobs.push("antigravity", login, memo, vault, rows, state, machine) : decision.state;
    if (local === "removed_from_account") {
      // The person's own earlier choice; the sentence says what to do (ADE-DESKTOP-DT).
      throw new AdeExpectedError(`You removed this Antigravity sign-in from your ${BRAND.NAME} account, so ${BRAND.NAME} won't copy it again. To add one, use Sign in again on this page, then copy it.`, "user");
    }
    if (local !== "captured") throw new Error(`${BRAND.NAME} couldn't put the sign-in in your account. Try again in a moment.`);
    state.keychain = { ...(state.keychain ?? {}), antigravity: { allowedAt: now(), slot, key: memo.key, familyHash: memo.familyHash } };
    // The item was just read, so an older "no item" answer is wrong now; left
    // in place, capture would count the copy as signed out and remove it.
    invalidateAntigravityAuthCache();
    try {
      writeProviderLoginState(deps.adeDir, state);
    } catch (error) {
      deps.logger.warn("provider_login.state_write_failed", { code: (error as NodeJS.ErrnoException)?.code ?? null });
    }
    notifyProviderLoginsChanged();
    return await jobs.status("antigravity");
  }

  /** The keyring part of a provider's status, on a person's own desktop only, and the key the last Allow wrote while it is in the account. */
  function keychainStatus(
    provider: ProviderLoginProvider,
    off: ProviderLoginCaptureOffReason | null,
    vault: ProviderLoginVault | null,
  ): { part: NonNullable<ProviderLoginProviderStatus["keychain"]>; key: string | null } | null {
    if (provider !== "antigravity" || !isKeyringPlatform(platform) || deps.cloudComputer || deps.staticOff) return null;
    const accountUserId = deps.accountUserId();
    const allowed = accountUserId ? loadState(accountUserId).keychain?.antigravity ?? null : null;
    const stillThere = Boolean(allowed && vault?.list(ACCOUNT_SCOPE_ALL).some((row) =>
      row.kind === PROVIDER_LOGIN_VAULT_KIND && row.key === allowed.key && !row.deleted));
    const allowedAt = allowed && stillThere ? new Date(allowed.allowedAt) : null;
    // Whether the item is there, from the attribute-only check (no secret, no
    // prompt). Unknown starts that check, so the next status read knows.
    const present = peekAntigravityKeyringPresent();
    if (present === null) void antigravityKeyringItemExists().catch(() => undefined);
    return {
      part: {
        store: KEYRING_STORE[platform],
        canAllow: !off,
        present,
        allowedAt: allowedAt ? allowedAt.toISOString() : null,
        message: allowedAt ? keyringCopiedLine(allowedAt) : KEYRING_ALLOW_HINT[platform],
      },
      key: allowedAt ? allowed!.key : null,
    };
  }

  /**
   * This computer's GitHub CLI login, which Copilot signs in with here: from
   * hosts.yml only (a file read, no process, no keychain).
   */
  let lastGhHostsReadCode: string | null = null;

  async function ghCliStatus(): Promise<ProviderLoginGhCliStatus | null> {
    if (deps.cloudComputer || deps.staticOff) return null;
    const candidates = ghHostsFiles({ env: ctx.env, homeDir: ctx.homeDir, platform: ctx.platform });
    const hostsPath = candidates.find((file) => fs.existsSync(file)) ?? candidates[0]!;
    let raw: string | null = null;
    let readFailed = false;
    try {
      raw = await fs.promises.readFile(hostsPath, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code ?? null;
      // No hosts.yml: gh is not signed in here. Any other error is not "signed out".
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        readFailed = true;
        // Once per error, not on every status read.
        if (code !== lastGhHostsReadCode) deps.logger.warn("provider_login.gh_hosts_read_failed", { code });
        lastGhHostsReadCode = code;
      }
    }
    if (!readFailed) lastGhHostsReadCode = null;
    const host = readGhHostsGithubCom(raw);
    return {
      present: Boolean(host.user || host.token),
      user: host.user,
      ...(readFailed ? { readFailed: true, lastError: `${BRAND.NAME} couldn't read the GitHub CLI login file on this computer.` } : {}),
    };
  }

  return { allowKeychain, keychainStatus, ghCliStatus };
}
