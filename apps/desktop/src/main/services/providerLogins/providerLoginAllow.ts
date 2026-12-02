/**
 * The person's two reads that the background never makes:
 *
 * - The OS keyring read (§3.7): Antigravity's sign-in, kept by the agy CLI
 *   in this computer's Keychain (macOS), Credential Manager (Windows) or
 *   keyring (Linux). One read on the person's Allow; macOS and a locked
 *   Linux keyring ask the person first.
 * - Copilot's GitHub CLI login (G1): the person's switch on one computer,
 *   and the one `gh auth token` read it starts.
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
  GH_BUNDLE_ID,
  antigravityBundle,
  antigravitySlotFromLogin,
  carryRow,
  copilotGhBundle,
  copilotGhHostsPath,
} from "./providerLoginCarry";
import { GH_READ_MESSAGES, readGhHostsGithubCom } from "./providerLoginGhCli";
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
import { writeProviderLoginState, type ProviderLoginStateFile } from "./providerLoginState";
import {
  GH_ALLOW_WHILE_OFF,
  OFF_MESSAGES,
  type LoginMemo,
  type ProviderLoginVault,
  type SyncShared,
  type VaultRow,
} from "./providerLoginSyncShared";
import { antigravityKeyringItemExists, invalidateAntigravityAuthCache, peekAntigravityKeyringPresent } from "../ai/antigravityAuth";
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

export function createAllow(s: SyncShared) {
  const { deps, now, platform, ctx, bundleMemos, localStates, jobs } = s;
  const { cloudSetting, captureOffReason, loadState, saveState, liveSignInKeys } = s;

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
    const bundle = antigravityBundle(ctx, slot);
    const contents = new Map<string, Buffer>([[bundle.files[0]!.rel, token]]);
    const row = carryRow("antigravity");
    const parsed = row.parse!(bundle, contents, ctx);
    if ("unreadable" in parsed || !parsed.logins.length) throw new Error(`${BRAND.NAME} found the Antigravity item in ${store} but could not read a sign-in from it.`);
    const origin12 = originId(machine.machineKey);
    const state = loadState(accountUserId);
    const rows = new Map<string, VaultRow>();
    for (const vaultRow of vault.list(ACCOUNT_SCOPE_ALL)) {
      if (vaultRow.kind === PROVIDER_LOGIN_VAULT_KIND) rows.set(vaultRow.key, vaultRow);
    }
    let local: ProviderLoginLocalState = "not_checked";
    let key: string | null = null;
    for (const login of parsed.logins) {
      const memo: LoginMemo = {
        slot: login.slot,
        key: providerLoginKey("antigravity", origin12, login.slot),
        contentHash: loginContentHash(login),
        familyHash: shortHash(login.familySecret),
        class: login.class,
        expiresAt: login.expiresAt,
        account: login.account,
      };
      const decision = jobs.decide(memo, vault, rows, state, machine);
      local = decision.push ? jobs.push("antigravity", login, memo, vault, rows, state, machine) : decision.state;
      key = memo.key;
    }
    if (local === "removed_from_account") {
      // The person's own earlier choice; the sentence says what to do (ADE-DESKTOP-DT).
      throw new AdeExpectedError(`You removed this Antigravity sign-in from your ${BRAND.NAME} account, so ${BRAND.NAME} won't copy it again. To add one, use Sign in again on this page, then copy it.`, "user");
    }
    if (local !== "captured" || !key) throw new Error(`${BRAND.NAME} couldn't put the sign-in in your account. Try again in a moment.`);
    state.keychain = { ...(state.keychain ?? {}), antigravity: { allowedAt: now(), slot, key } };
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
   * The person's switch for Copilot's GitHub CLI login on this computer (G1).
   * Off at the start, and again after a sign-out of ADE (the choice is in the
   * per-account marks file).
   *
   * - ON: the choice is kept, and the one read runs at once (it can show a
   *   keychain or keyring prompt on this computer). With capture on, it is a
   *   pass for Copilot, so the login goes into the account now. With the off
   *   switch for all (or a vault that has not synced yet), only the read runs;
   *   nothing leaves this computer until capture is on. ON again reads again.
   * - OFF: no read from now on, and this computer's copy leaves the account
   *   (each cloud computer drops it at its next pass). If the vault cannot
   *   take the removal now, the absence rule removes it at a later pass.
   *
   * Never on a cloud computer. The status says what happened.
   */
  async function allowGitHubCli(args: { on: boolean }): Promise<ProviderLoginStatus> {
    if (typeof args?.on !== "boolean") throw new Error("Say whether to turn it on or off.");
    if (deps.cloudComputer) throw new Error("A cloud computer does not copy a GitHub CLI login. Turn this on on your own computer.");
    if (deps.staticOff) throw new Error(OFF_MESSAGES[deps.staticOff]);
    const accountUserId = deps.accountUserId();
    if (!accountUserId) throw new Error(OFF_MESSAGES.signed_out);
    const off = args.on ? await captureOffReason() : null;
    if (off && !GH_ALLOW_WHILE_OFF.has(off)) throw new Error(OFF_MESSAGES[off]);
    // Behind the pass in flight, so the marks file has one writer.
    while (s.inFlight) await s.inFlight.catch(() => undefined);
    const state = loadState(accountUserId);
    // Either way the next read starts over: ON reads again, OFF reads nothing.
    s.ghMemo = null;
    bundleMemos.delete(GH_BUNDLE_ID);
    if (args.on) {
      state.ghCli = { allowedAt: state.ghCli?.allowedAt ?? now() };
      saveState(state);
      deps.logger.info("provider_login.gh_allowed", { on: true });
      s.ghForce = true;
      try {
        if (!off) await jobs.pass(["copilot"]);
        else await readGhWithoutCapture(state);
      } finally {
        s.ghForce = false;
      }
      notifyProviderLoginsChanged();
      return await jobs.status("copilot");
    }
    delete state.ghCli;
    delete state.bundles[GH_BUNDLE_ID];
    localStates.delete("copilot");
    deps.logger.info("provider_login.gh_allowed", { on: false });
    const machine = deps.machine();
    const vault = deps.vault();
    let removed: string | null = null;
    if (machine) {
      const key = providerLoginKey("copilot", originId(machine.machineKey), "gh");
      if (vault && liveSignInKeys(vault).has(key) && vault.remove(ACCOUNT_SCOPE_ALL, PROVIDER_LOGIN_VAULT_KIND, key)) {
        removed = key;
        deps.logger.info("provider_login.removed", { provider: "copilot", slot: "gh", reason: "gh_cli_off" });
      }
      // Removed now, or never pushed: forget it. Otherwise the absence rule takes it at a later pass.
      if (removed || !vault || !liveSignInKeys(vault).has(key)) delete state.pushed[key];
      if (state.writtenBack?.[key]) delete state.writtenBack[key];
    }
    saveState(state);
    if (removed) {
      try {
        // The normal remove path: the setting drops its entries for that key.
        return await jobs.saveSetting(cloudSetting(), removed);
      } catch (error) {
        // Capture is off for a reason that keeps the setting; the item is gone anyway.
        deps.logger.warn("provider_login.setting_prune_failed", { provider: "copilot", name: error instanceof Error ? error.name : "unknown" });
      }
    }
    notifyProviderLoginsChanged();
    return await jobs.status("copilot");
  }

  /** ON while capture is off for all (or the vault is not ready): the one read, so the status says what it found; no push. */
  async function readGhWithoutCapture(state: ProviderLoginStateFile): Promise<void> {
    const bundle = copilotGhBundle(ctx);
    const marks = await jobs.statBundle(bundle);
    if (marks === "unreadable") return;
    const contents = "missing" in marks[0]! ? new Map<string, Buffer>() : await jobs.stableRead(bundle, marks);
    // Just changed, or not readable now: the next pass reads it.
    if (!contents || contents === "unreadable") return;
    await jobs.ghTokenStep(contents, JSON.stringify(marks), state);
    saveState(state);
  }

  /**
   * This computer's GitHub CLI login for Copilot (G1), on a person's own
   * computer only. `present` and `user` are from hosts.yml (a file read, no
   * process, no keychain); the rest is the person's choice and the last read.
   */
  let lastGhHostsReadCode: string | null = null;

  async function ghCliStatus(off: ProviderLoginCaptureOffReason | null): Promise<ProviderLoginGhCliStatus | null> {
    if (deps.cloudComputer || deps.staticOff) return null;
    const accountUserId = deps.accountUserId();
    const choice = accountUserId ? loadState(accountUserId).ghCli ?? null : null;
    const hostsPath = copilotGhHostsPath(ctx);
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
    const read = choice?.read ?? null;
    const failed = read && (read.result === "not_installed" || read.result === "timeout" || read.result === "failed") ? read.result : null;
    return {
      present: Boolean(host.user || host.token),
      user: host.user,
      allowed: Boolean(choice),
      canAllow: Boolean(accountUserId) && (!off || GH_ALLOW_WHILE_OFF.has(off)),
      ...(choice && read?.result === "classic_token" ? { unsupported: "classic_token" as const } : {}),
      ...(readFailed
        ? { readFailed: true, lastError: `${BRAND.NAME} couldn't read the GitHub CLI login file on this computer.` }
        : choice && failed ? { lastError: GH_READ_MESSAGES[failed] } : {}),
      ...(choice && read ? { lastReadAt: new Date(read.at).toISOString() } : {}),
    };
  }

  function ghCliMessage(gh: ProviderLoginGhCliStatus, off: ProviderLoginCaptureOffReason | null, fallback: string): string {
    // An unreadable hosts.yml is not "not signed in".
    if (gh.readFailed && gh.lastError) return gh.lastError;
    if (!gh.allowed) {
      return gh.present
        ? `Off on this computer. Turn it on to copy this computer's GitHub CLI login for Copilot on ${BRAND.CLOUD_NAME}.`
        : "The GitHub CLI on this computer is not signed in to github.com. Run `gh auth login`, then turn this on.";
    }
    if (gh.unsupported === "classic_token") return `This GitHub CLI login uses a classic token (ghp_). Copilot does not take it, so ${BRAND.NAME} does not copy it.`;
    if (gh.lastError) return gh.lastError;
    if (off === "all_off") return `On for this computer. Nothing leaves this computer while sign-ins for ${BRAND.CLOUD_NAME} are switched off.`;
    return fallback;
  }

  return { allowKeychain, allowGitHubCli, keychainStatus, ghCliStatus, ghCliMessage };
}
