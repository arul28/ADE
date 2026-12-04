/**
 * Which computers have an account (Settings › Providers). The account server
 * decides: each sign-in names its computers (`WhereScope`), and a computer
 * that is not one of them gets no copy. This file does the rest here:
 *
 * - Off on this computer: its login leaves, after the account has the newest
 *   copy of it, and the renewal is free for another computer. Never a provider
 *   logout: that ends the login every other computer uses. A computer that was
 *   off finds the same answer at its next pass.
 * - On again: the copy comes down like any other (`providerLoginApplyPass.ts`).
 * - The person's three actions are in `providerLoginWhereActions.ts`.
 */

import { ACCOUNT_SCOPE_ALL } from "../../../shared/accountSettingsScope";
import { PROVIDER_LOGINS_CLOUD_SETTING, cloudChoiceKey, readCloudSetting } from "../../../shared/providerLoginsCloudSetting";
import { accountIdentityOf, isProviderLoginProvider, type ProviderLoginOffHere, type ProviderLoginProvider } from "../../../shared/types/providerLogins";
import { whereAllowsMachine, type WhereScope } from "../../../shared/whereScope";
import { BRAND } from "../../../shared/brand";
import { ROTATING_OWNER_RELEASED } from "../account/rotatingCredentialOwner";
import { noteProviderLoginChanged } from "../ai/providerLoginChanged";
import { isProviderOffHere } from "../ai/providerOffHere";
import { isRecord } from "../shared/utils";
import { entryOfLocalLogin, readBackLoginHashes, removeWholeLogin, writeAppliedState, type AppliedStateFile } from "./providerLoginApply";
import type { ParsedLogin } from "./providerLoginCarry";
import { keyringLogin } from "./providerLoginAllow";
import { antigravityKeychainAccount, decodeKeychainSecret, isKeyringPlatform, readKeychainSecret, type AntigravityKeychainSlot } from "./providerLoginKeychain";
import { REWRITE_MS } from "./providerLoginCodexAccounts";
import { notifyProviderLoginsChanged, restartProviderRuntimesWhenIdle } from "./providerLoginHooks";
import { PROVIDER_LOGIN_VAULT_KIND, parseProviderLoginKey, providerLoginKey, shortHash, spareOriginIds, type ProviderLoginMachine } from "./providerLoginPayload";
import type { OffHereMark, ProviderLoginStateFile } from "./providerLoginState";
import {
  accountHash,
  isOffHere,
  type LeaveHereArgs,
  type LoginMemo,
  type ProviderLoginVault,
  type SyncShared,
  type VaultRow,
} from "./providerLoginSyncShared";

const KEYRING_ASK_AGAIN_MS = 60 * 60_000;

/** "Use it on", chosen just before a sign-in, is for that sign-in only. */
const NEXT_WHERE_MS = 30 * 60_000;

/** How long a login that was signed out everywhere stays known, so an old process can't bring it back. */
const ENDED_MARK_MS = 30 * 24 * 60 * 60_000;

/** `where` with this computer in it too. */
function withMachine(where: WhereScope, machineKey: string): WhereScope {
  if (whereAllowsMachine(where, machineKey, false)) return where;
  return where.mode === "only"
    ? { mode: "only", machines: [...where.machines, machineKey] }
    : { mode: "except", machines: where.machines.filter((key) => key !== machineKey) };
}

/** The sign-ins of the account, by vault key. */
export function loginRows(vault: ProviderLoginVault): Map<string, VaultRow> {
  return new Map(vault.list(ACCOUNT_SCOPE_ALL).filter((row) => row.kind === PROVIDER_LOGIN_VAULT_KIND).map((row) => [row.key, row]));
}

/** A person turned an account on for this computer while it was off (`setOnComputer` on another one). */
export type TurnedOn = { key: string; at: number };

export function createWhere(s: SyncShared) {
  const { deps, now, ctx, jobs } = s;
  const { metaFor, loadState, saveState } = s;

  /** Why a login that has to leave is still here, by vault key, until it left. */
  const stuck = new Map<string, "own_settings" | "in_use">();
  /** The keys of logins `leaveHere` copies up just before they leave. */
  const leaving = new Set<string>();

  function noteOffHere(state: ProviderLoginStateFile, key: string, login: Omit<OffHereMark, "at">): void {
    const vault = deps.vault();
    const row = vault ? loginRows(vault).get(key) : undefined;
    const from = vault && row ? metaFor(vault, row)?.origin : undefined;
    const origin = from ? { label: from.label, machineKey: from.machineKey, platform: from.platform, thisComputer: from.deviceId === deps.machine()?.deviceId } : state.offHere?.[key]?.origin;
    state.offHere = { ...(state.offHere ?? {}), [key]: { ...login, at: now(), ...(origin ? { origin } : {}) } };
  }

  /** This computer stops renewing `key`: the next one that uses it may claim the renewal at once. */
  function release(vault: ProviderLoginVault, key: string): void {
    const row = loginRows(vault).get(key);
    const value = vault.get(ACCOUNT_SCOPE_ALL, PROVIDER_LOGIN_VAULT_KIND, key);
    const machine = deps.machine();
    if (!row || row.deleted || !value || !machine || metaFor(vault, row)?.class !== "renewing") return;
    if (row.refreshOwner && row.refreshOwner !== machine.deviceId) return;
    vault.set(ACCOUNT_SCOPE_ALL, PROVIDER_LOGIN_VAULT_KIND, key, value, { refreshOwner: ROTATING_OWNER_RELEASED });
  }

  /** Whose sign-in a row is, also when this computer has no copy. */
  const accountOf = (vault: ProviderLoginVault, row: VaultRow, state: ProviderLoginStateFile): ParsedLogin["account"] =>
    metaFor(vault, row)?.account ?? state.offHere?.[row.key]?.account ?? row.account ?? null;

  // ── a new sign-in's computers ────────────────────────────────────────

  /**
   * The computers a new sign-in here is for: the ones the person just chose,
   * else those of the same account's other copies. Undefined: neither says.
   */
  function newSignInWhere(
    provider: ProviderLoginProvider,
    account: ParsedLogin["account"],
    key: string,
    rows: Map<string, VaultRow>,
    vault: ProviderLoginVault,
    state: ProviderLoginStateFile,
    machine: ProviderLoginMachine,
  ): WhereScope | undefined {
    const choice = state.nextWhere?.[provider];
    if (choice) {
      delete state.nextWhere![provider];
      if (now() - choice.at < NEXT_WHERE_MS) return choice.where;
    }
    const identity = accountIdentityOf(provider, account);
    for (const row of rows.values()) {
      if (!identity || row.deleted || row.key === key || !row.where || !row.key.startsWith(`${provider}/`)) continue;
      if (accountIdentityOf(provider, accountOf(vault, row, state)) === identity) return withMachine(row.where, machine.machineKey);
    }
    return undefined;
  }

  /** What a push says about the computers: undefined keeps what the account has. */
  function whereForPush(
    provider: ProviderLoginProvider,
    memo: LoginMemo,
    vault: ProviderLoginVault,
    rows: Map<string, VaultRow>,
    state: ProviderLoginStateFile,
    machine: ProviderLoginMachine,
  ): WhereScope | null | undefined {
    const row = rows.get(memo.key);
    // A newer copy of a login on its way out of this computer changes nothing.
    if (leaving.has(memo.key)) return undefined;
    if (row && !row.deleted) {
      const meta = metaFor(vault, row);
      const identity = accountIdentityOf(provider, memo.account);
      const same = meta
        ? jobs.ofSameSignIn(meta, memo, state) || (identity !== null && accountIdentityOf(provider, meta.account) === identity)
        : identity !== null && accountIdentityOf(provider, accountOf(vault, row, state)) === identity;
      // A login that names no account and was renewed here: nobody signed in again.
      const renewed = identity === null && !state.nextWhere?.[provider] && state.pushed[memo.key] != null && state.pushed[memo.key]!.absentSince == null;
      // Signed in here again to an account that was off here: on for this computer too.
      if (same || renewed) return row.withheld && row.where ? withMachine(row.where, machine.machineKey) : undefined;
    }
    const where = newSignInWhere(provider, memo.account, memo.key, rows, vault, state, machine);
    if (where) return where;
    // A sign-in the first pass finds was made before a sign-in had computers: it keeps the rule it had.
    return state.whereSeen?.includes(provider) ? { mode: "everywhere", machines: [] } : null;
  }

  /** The older switch for DAEX Cloud, which a cloud computer that is not updated yet reads, says the same as `where`. */
  function matchCloudSwitch(key: string, where: WhereScope): void {
    const settings = deps.settings();
    const raw = settings?.get(ACCOUNT_SCOPE_ALL, PROVIDER_LOGINS_CLOUD_SETTING);
    const { off } = readCloudSetting(raw);
    const on = whereAllowsMachine(where, null, true);
    if (on !== off.includes(key)) return;
    settings?.set?.(ACCOUNT_SCOPE_ALL, PROVIDER_LOGINS_CLOUD_SETTING, {
      ...(isRecord(raw) ? raw : {}), v: 1, off: on ? off.filter((entry) => entry !== key) : [...off, key].sort(),
    });
  }

  // ── off on this computer ─────────────────────────────────────────────

  /** The login read here is the one that was turned off, not a new sign-in over it. */
  function isTheOneTurnedOff(args: Parameters<typeof ownKeyOf>[0], row: VaultRow): boolean {
    const { provider, memo, vault, state } = args;
    const identity = accountIdentityOf(provider, memo.account);
    const pushed = state.pushed[memo.key];
    const mark = state.offHere?.[memo.key];
    if (mark && !pushed) {
      // It left before. Back so soon (or the very same login): a running CLI wrote its file again.
      return mark.familyHash === memo.familyHash
        || (now() - mark.at < REWRITE_MS && identity !== null && accountIdentityOf(provider, mark.account) === identity);
    }
    if (pushed && (pushed.familyHash === memo.familyHash || pushed.pushedHash === memo.contentHash)) return true;
    if (pushed?.accountHash && memo.account && pushed.accountHash === accountHash(memo.account)) return true;
    const meta = row.deleted ? null : metaFor(vault, row);
    // A login that names no account (Kimi) and was renewed here meanwhile looks like any other: the one that was here.
    if (pushed && pushed.absentSince == null && !identity) return true;
    return Boolean(meta && (jobs.ofSameSignIn(meta, memo, state) || (identity !== null && accountIdentityOf(provider, meta.account) === identity)));
  }

  /**
   * The account's key for a login made on this computer. Its first key may hold
   * an account that was turned off here and that other computers still use:
   * another account then takes a spare key.
   */
  function ownKeyOf(args: Omit<LeaveHereArgs, "full" | "pending" | "machine">): string {
    const { provider, memo, vault, rows, state } = args;
    const first = parseProviderLoginKey(memo.key);
    if (!first || deps.cloudComputer) return memo.key;
    const keys = [memo.key, ...spareOriginIds(first.origin12).map((id) => providerLoginKey(provider, id, memo.slot))];
    if (!keys.some((key) => rows.get(key)?.withheld || s.appliedCache?.applied[cloudChoiceKey(provider, memo.slot)]?.source === key || (key !== memo.key && state.pushed[key]))) return memo.key;
    const identity = accountIdentityOf(provider, memo.account);
    const holds = (key: string): boolean => {
      const row = rows.get(key);
      if (!row || row.deleted) return false;
      const at = { ...args, memo: { ...memo, key } };
      if (row.withheld) return isTheOneTurnedOff(at, row) || (identity !== null && accountIdentityOf(provider, accountOf(vault, row, state)) === identity);
      const meta = metaFor(vault, row);
      return Boolean(meta && (jobs.ofSameSignIn(meta, at.memo, state) || (identity !== null && accountIdentityOf(provider, meta.account) === identity)));
    };
    const taken = (key: string): boolean => {
      const row = rows.get(key);
      return Boolean(row && !row.deleted && (row.withheld || s.appliedCache?.applied[cloudChoiceKey(provider, memo.slot)]?.source === key));
    };
    return keys.find(holds) ?? keys.find((key) => state.pushed[key] && !taken(key)) ?? keys.find((key) => !taken(key)) ?? memo.key;
  }

  /** True when an account's copy just left here and its CLI wrote that login file again. */
  function isRewrittenCopy({ provider, memo, rows, state }: LeaveHereArgs): boolean {
    const identity = accountIdentityOf(provider, memo.account);
    return Object.entries(state.offHere ?? {}).some(([key, mark]) =>
      mark.provider === provider && mark.slot === memo.slot && isOffHere(rows.get(key))
      // A new sign-in always has a new refresh token, so the same one is the old file whenever it comes back.
      && ((memo.class === "renewing" && mark.familyHash === memo.familyHash)
        || (now() - mark.at < REWRITE_MS
          && (mark.familyHash === memo.familyHash || (identity !== null && accountIdentityOf(provider, mark.account) === identity)))));
  }

  /**
   * One login found on this computer: "stays" when it belongs here, "left"
   * when it was turned off and is gone now, "waiting" while the account does
   * not have its newest copy yet or the file can't go (the next pass tries again).
   */
  async function leaveHere(args: LeaveHereArgs): Promise<"stays" | "left" | "waiting"> {
    const { provider, memo, full, vault, rows, pending, state, machine } = args;
    const row = rows.get(memo.key);
    const own = isOffHere(row) && isTheOneTurnedOff(args, row) ? row : null;
    if (!own && !isRewrittenCopy(args)) {
      if (state.offHere?.[memo.key] && !isOffHere(row)) delete state.offHere[memo.key];
      return "stays";
    }
    if (!full) return "waiting";
    if (own && !own.deleted) {
      const otherOwner = memo.class === "renewing" && own.refreshOwner && own.refreshOwner !== machine.deviceId && own.refreshOwner !== ROTATING_OWNER_RELEASED;
      const inAccount = metaFor(vault, own)?.contentHash === memo.contentHash || state.pushed[memo.key]?.pushedHash === memo.contentHash;
      if (!inAccount && !otherOwner) {
        leaving.add(memo.key);
        try {
          jobs.push(provider, full, memo, vault, rows, state, machine);
        } finally {
          leaving.delete(memo.key);
        }
        return "waiting";
      }
      if (pending.has(memo.key)) return "waiting";
    }
    const entry = entryOfLocalLogin(provider, memo.key, full, ctx, now());
    if (!entry) {
      stuck.set(memo.key, "own_settings");
      return "waiting";
    }
    const remove = () => removeWholeLogin(entry);
    let kept = 1;
    try {
      // Under the machine lock, so no renewal here writes the file back meanwhile.
      kept = (deps.renewer?.withLock ? await deps.renewer.withLock(remove) : await remove())?.kept ?? 1;
    } catch (error) {
      deps.logger.warn("provider_login.remove_failed", { provider, code: (error as NodeJS.ErrnoException)?.code ?? null });
    }
    if (kept || readBackLoginHashes(provider, provider === "pi" ? memo.slot : null, ctx).includes(memo.contentHash)) {
      stuck.set(memo.key, "in_use");
      return "waiting";
    }
    stuck.delete(memo.key);
    noteOffHere(state, memo.key, { provider, slot: memo.slot, account: memo.account, familyHash: memo.familyHash, contentHash: memo.contentHash });
    if (own && !own.deleted) release(vault, memo.key);
    delete state.pushed[memo.key];
    if (state.writtenBack?.[memo.key]) delete state.writtenBack[memo.key];
    // It stays out: no other account takes its place by itself.
    const applied = s.appliedCache;
    if (applied) {
      applied.declined = { ...(applied.declined ?? {}), [cloudChoiceKey(provider, memo.slot)]: now() };
      saveApplied(applied);
    }
    deps.logger.info("provider_login.removed", { provider, slot: memo.slot, reason: own?.deleted ? "signed_out_everywhere" : "turned_off_here" });
    noteProviderLoginChanged(provider);
    restartProviderRuntimesWhenIdle(provider);
    notifyProviderLoginsChanged();
    return "left";
  }

  let keyringAskedAt = 0;

  /** Antigravity's login in the OS keyring, which the person let DAEX copy: capture never sees it, so it leaves here. */
  async function leaveKeyring(state: ProviderLoginStateFile, rows: Map<string, VaultRow>): Promise<void> {
    const allowed = state.keychain?.antigravity;
    const key = allowed?.key;
    if (!key || deps.cloudComputer || !isOffHere(rows.get(key)) || !isKeyringPlatform(s.platform)) return;
    // The read can ask the person, so a "no" is not asked again at each pass.
    if (stuck.has(key) && now() - keyringAskedAt < KEYRING_ASK_AGAIN_MS) return;
    try {
      keyringAskedAt = now();
      // The person may have signed in to another account since: that login stays.
      const slot: AntigravityKeychainSlot = allowed.slot === "business" ? "business" : "personal";
      const read = await readKeychainSecret({ account: antigravityKeychainAccount(slot), platform: s.platform, env: ctx.env });
      if (!read.ok && read.reason !== "not_found") throw Object.assign(new Error("The keyring did not answer."), { code: read.reason });
      const token = read.ok ? decodeKeychainSecret(read.data) : null;
      const login = token ? keyringLogin(slot, token, ctx) : null;
      const vault = deps.vault();
      const family = allowed.familyHash ?? (vault ? metaFor(vault, rows.get(key)!)?.familyHash : null);
      if (login && (!family || shortHash(login.familySecret) === family)) await deps.signOutOfOwnLogin?.("antigravity");
    } catch (error) {
      stuck.set(key, "in_use");
      deps.logger.warn("provider_login.remove_failed", { provider: "antigravity", code: (error as NodeJS.ErrnoException)?.code ?? null });
      return;
    }
    stuck.delete(key);
    delete state.keychain!.antigravity;
    delete state.pushed[key];
    noteProviderLoginChanged("antigravity");
    restartProviderRuntimesWhenIdle("antigravity");
    notifyProviderLoginsChanged();
  }

  function saveApplied(state: AppliedStateFile): void {
    try {
      writeAppliedState(deps.adeDir, state);
    } catch (error) {
      deps.logger.warn("provider_login.applied_write_failed", { code: (error as NodeJS.ErrnoException)?.code ?? null });
    }
  }

  // ── between capture and apply ────────────────────────────────────────

  function turnedOnFor(machineKey: string): TurnedOn[] {
    const raw = deps.settings()?.get(ACCOUNT_SCOPE_ALL, PROVIDER_LOGINS_CLOUD_SETTING);
    const mine = isRecord(raw) && isRecord(raw.turnedOn) ? raw.turnedOn[machineKey] : null;
    return Object.values(isRecord(mine) ? mine : {})
      .filter((entry): entry is TurnedOn => isRecord(entry) && typeof entry.key === "string" && typeof entry.at === "number");
  }

  /** Drop the logins this computer still holds and may not, and take what a person turned on here from another one. */
  async function settleWhere(vault: ProviderLoginVault, accountUserId: string, machine: ProviderLoginMachine): Promise<void> {
    const state = loadState(accountUserId);
    const before = JSON.stringify(state);
    const rows = loginRows(vault);
    const pending = new Set(vault.pendingKeys?.(ACCOUNT_SCOPE_ALL, PROVIDER_LOGIN_VAULT_KIND) ?? []);
    const applied = await jobs.loadApplied(accountUserId);
    await leaveKeyring(state, rows);
    const here = new Set([
      ...Object.keys(state.pushed),
      ...Object.values(applied.applied).map((entry) => entry.source),
      ...Object.values(state.codexAccounts ?? {}).filter((mark) => !mark.off).map((mark) => mark.key),
    ]);
    for (const row of rows.values()) {
      if (!row.withheld || !row.readable || pending.has(row.key) || here.has(row.key)) continue;
      // The name stays, so the page can still list the account as off here. The login does not.
      const meta = metaFor(vault, row);
      if (meta && !state.offHere?.[row.key]) {
        noteOffHere(state, row.key, { provider: meta.provider, slot: meta.slot, account: meta.account, familyHash: meta.familyHash, contentHash: meta.contentHash });
      }
      vault.forgetWithheld?.(ACCOUNT_SCOPE_ALL, PROVIDER_LOGIN_VAULT_KIND, row.key);
    }
    for (const [key, mark] of Object.entries(state.offHere ?? {})) {
      const row = rows.get(key);
      if (!row || (row.deleted && now() - mark.at > ENDED_MARK_MS)) delete state.offHere![key];
    }
    if (!deps.cloudComputer) {
      for (const asked of turnedOnFor(machine.machineKey)) {
        const row = rows.get(asked.key);
        if (state.turnedOnSeen?.[asked.key] === asked.at || !row || row.deleted || row.withheld) continue;
        turnOnHere(asked.key, state, applied);
        state.turnedOnSeen = { ...(state.turnedOnSeen ?? {}), [asked.key]: asked.at };
      }
    }
    if (JSON.stringify(state) !== before) saveState(state);
  }

  /** The next apply brings `key` here: into its place when that is free, else (Codex) as an account of its own. */
  function turnOnHere(key: string, state: ProviderLoginStateFile, applied: AppliedStateFile): void {
    const parsed = parseProviderLoginKey(key);
    if (parsed) {
      applied.chosen = { ...(applied.chosen ?? {}), [cloudChoiceKey(parsed.provider, parsed.slot)]: key };
      saveApplied(applied);
    }
    if (key.startsWith("codex/")) {
      state.codexWanted = [...new Set([...(state.codexWanted ?? []), key])];
    }
  }

  /** The vault keys of the logins on this computer now. */
  function presentKeys(state: ProviderLoginStateFile): Set<string> {
    return new Set([
      ...Object.entries(state.pushed).filter(([, pushed]) => pushed.absentSince == null).map(([key]) => key),
      ...Object.values(s.appliedCache?.applied ?? {}).filter((entry) => entry.files.length || entry.pi || entry.qwen || entry.openCode).map((entry) => entry.source),
      ...Object.values(state.codexAccounts ?? {}).filter((mark) => !mark.off).map((mark) => mark.key),
    ]);
  }

  function offHereStatus(accountUserId: string | null, vault: ProviderLoginVault | null): ProviderLoginOffHere[] {
    // Copilot uses the GitHub login here, so only DAEX's use of it is off.
    const off: ProviderLoginOffHere[] = isProviderOffHere("copilot", deps.adeDir) ? [{ key: "copilot", provider: "copilot", account: null, removed: true }] : [];
    if (!accountUserId || !vault) return off;
    const state = loadState(accountUserId);
    const present = presentKeys(state);
    const rows = [...loginRows(vault).values()].map((row) => {
      const provider = row.key.split("/")[0]!;
      const account = accountOf(vault, row, state);
      return { row, provider, account, identity: isProviderLoginProvider(provider) ? accountIdentityOf(provider, account) : null };
    });
    // Another copy of an account that is on here says nothing about this computer.
    const on = new Set(rows.filter(({ row }) => !row.withheld && present.has(row.key)).map((entry) => `${entry.provider} ${entry.identity}`));
    for (const { row, provider, account, identity } of rows) {
      if (!row.withheld || !isProviderLoginProvider(provider) || (identity !== null && on.has(`${provider} ${identity}`))) continue;
      off.push({ key: row.key, provider, account, removed: !present.has(row.key) });
    }
    return off;
  }

  return {
    jobs: { matchCloudSwitch, whereForPush, newSignInWhere, ownKeyOf, leaveHere, release, noteOffHere, settleWhere, offHereStatus },
    /** For the person's actions (`providerLoginWhereActions.ts`). */
    parts: { stuck, presentKeys, accountOf, turnOnHere, saveApplied },
  };
}

export type WhereParts = ReturnType<typeof createWhere>["parts"];

/** What a person reads while a login can't leave this computer. */
export const STUCK_MESSAGES = (name: string): Record<"own_settings" | "in_use", string> => ({
  own_settings: `${BRAND.NAME} can't remove this ${name} sign-in, because it is a key in ${name}'s own settings. Remove it there.`,
  in_use: `The ${name} login file is in use on this computer.`,
});
