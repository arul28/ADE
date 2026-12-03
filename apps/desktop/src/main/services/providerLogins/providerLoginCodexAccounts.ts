/**
 * The Codex accounts a computer has besides its base login (Settings ›
 * Providers › Accounts): each lives in its own config home, and each is copied
 * between the person's computers like the base login. The main pass knows one
 * Codex login per computer, so these run beside it, at the end of each pass.
 *
 * Their vault keys are `codex/<origin12>/x.<account id>`. An older app does not
 * read that key form, and DAEX Cloud uses one Codex login, so neither takes
 * them for the base login.
 *
 * The rules are the base login's: the computer that renews a login has the full
 * copy, every other one has it without its refresh token; a login turned off
 * here leaves once the account has its newest copy; never a logout.
 */

import { ACCOUNT_SCOPE_ALL } from "../../../shared/accountSettingsScope";
import { accountIdentityOf, type ProviderLoginCodexAccount } from "../../../shared/types/providerLogins";
import { DAEX_CLOUD_WHERE_KEY, type WhereScope } from "../../../shared/whereScope";
import { noteProviderLoginChanged } from "../ai/providerLoginChanged";
import { applySignIn, entryOfLocalLogin, readBackLogins, removeWholeLogin } from "./providerLoginApply";
import { carryRow, type CarryContext, type ParsedLogin } from "./providerLoginCarry";
import { notifyProviderLoginsChanged, restartProviderRuntimesWhenIdle } from "./providerLoginHooks";
import {
  PROVIDER_LOGIN_VAULT_KIND,
  buildProviderLoginPayload,
  isOriginOf,
  loginContentHash,
  originId,
  parseProviderLoginKey,
  readProviderLoginPayload,
  shortHash,
  type ProviderLoginMachine,
} from "./providerLoginPayload";
import { readSavedLoginState, sameMarks, type CodexAccountMark, type FileMark, type ProviderLoginStateFile } from "./providerLoginState";
import {
  ABSENT_REMOVE_MS,
  SHORT_WAIT_LEFT_MS,
  STABLE_AGE_MS,
  delay,
  isForChosenComputers,
  isOffHere,
  laterExpiry,
  type ProviderLoginVault,
  type SyncShared,
  type VaultRow,
} from "./providerLoginSyncShared";

/** The computer's own list of Codex accounts (the brain passes the provider account store). */
export type CodexAccountStore = {
  /** Every Codex account but the base login. */
  list(): Array<{ id: string; configHome: string }>;
  create(): { id: string; configHome: string };
  /** Take the account card away; its home stays. */
  remove(id: string): void;
  /** A login changed in one of these homes: read the accounts' names again. */
  changed?(): void;
};

const EXTRA_KEY = /^codex\/([0-9a-f]{12})\/x\.([a-z0-9-]+)$/;

export function isCodexAccountKey(key: string): boolean {
  return EXTRA_KEY.test(key);
}

export function createCodexAccounts(s: SyncShared) {
  const { deps, now, jobs } = s;
  const { metaFor } = s;
  const memos = new Map<string, { marks: FileMark[]; login: ParsedLogin }>();

  const ctxFor = (configHome: string): CarryContext => ({ ...s.ctx, env: { ...s.ctx.env, CODEX_HOME: configHome } });
  const store = (): CodexAccountStore | null => (deps.cloudComputer ? null : deps.codexAccounts ?? null);

  /** The login in one account's home: "absent", or "busy" while it can't be read whole. */
  async function readLogin(account: { id: string; configHome: string }): Promise<ParsedLogin | "absent" | "busy"> {
    const ctx = ctxFor(account.configHome);
    const row = carryRow("codex");
    const bundle = row.locate!(ctx)[0]!;
    const marks = await jobs.statBundle(bundle);
    if (marks === "unreadable") return "busy";
    if (marks.some((mark) => "missing" in mark)) {
      memos.delete(account.id);
      return "absent";
    }
    const memo = memos.get(account.id);
    if (memo && sameMarks(memo.marks, marks)) return memo.login;
    const contents = await jobs.stableRead(bundle, marks);
    if (!contents || contents === "unreadable") return "busy";
    const parsed = row.parse!(bundle, contents, ctx);
    const login = "unreadable" in parsed ? undefined : parsed.logins[0];
    if (!login) return "busy";
    memos.set(account.id, { marks, login });
    return login;
  }

  const codexRows = (vault: ProviderLoginVault): VaultRow[] =>
    vault.list(ACCOUNT_SCOPE_ALL).filter((row) => row.kind === PROVIDER_LOGIN_VAULT_KIND && row.key.startsWith("codex/"));

  function push(args: {
    vault: ProviderLoginVault; row: VaultRow | undefined; mark: CodexAccountMark; login: ParsedLogin; machine: ProviderLoginMachine; where?: WhereScope | null;
  }): void {
    const { vault, row, mark, login, machine, where } = args;
    const previous = row && !row.deleted ? metaFor(vault, row) : null;
    const payload = buildProviderLoginPayload({
      provider: "codex", login, machine, previous, now: now(), ...(mark.copy ? { renewal: { cloud: false } } : {}),
    });
    const written = vault.set(ACCOUNT_SCOPE_ALL, PROVIDER_LOGIN_VAULT_KIND, mark.key, JSON.stringify(payload), {
      refreshOwner: login.class === "renewing" ? machine.deviceId : null,
      ...(where !== undefined ? { where } : {}),
    });
    if (!written) return;
    mark.accountContent = payload.contentHash;
    mark.localContent = payload.contentHash;
    mark.expiresAt = login.expiresAt;
    deps.logger.info("provider_login.codex_account_captured", { renewal: mark.copy });
  }

  /** Write the account's copy into one account's home. */
  async function apply(vault: ProviderLoginVault, row: VaultRow, configHome: string, mark: CodexAccountMark, machine: ProviderLoginMachine): Promise<boolean> {
    const payload = readProviderLoginPayload(vault.get(ACCOUNT_SCOPE_ALL, PROVIDER_LOGIN_VAULT_KIND, row.key));
    if (!payload || payload.provider !== "codex") return false;
    const full = row.refreshOwner === machine.deviceId;
    const result = await applySignIn({
      place: "codex", provider: "codex", source: row.key, contentHash: payload.contentHash, slot: "base",
      class: payload.class, files: payload.files, parts: payload.parts, expiresAt: payload.expiresAt, full,
    }, null, ctxFor(configHome), now());
    if (!result.ok) {
      deps.logger.warn("provider_login.codex_account_failed", { reason: result.reason, code: result.code ?? null });
      return false;
    }
    Object.assign(mark, {
      key: row.key, copy: true, owned: full, off: false, absentSince: null,
      account: payload.account, accountContent: payload.contentHash, localContent: result.entry.loginHashes[0] ?? "", expiresAt: payload.expiresAt,
    } satisfies CodexAccountMark);
    return true;
  }

  /** An account the person signed out of here stays out, until they use it here again. */
  function keepOut(state: ProviderLoginStateFile, identity: string | null): void {
    if (identity) state.codexStaysOut = [...new Set([...(state.codexStaysOut ?? []), shortHash(identity)])];
  }
  function letIn(state: ProviderLoginStateFile, identity: string | null): void {
    if (identity && state.codexStaysOut) state.codexStaysOut = state.codexStaysOut.filter((hash) => hash !== shortHash(identity));
  }

  /**
   * The key of a login made in this account's home. A key that holds another
   * account, which other computers may still use, is never written over.
   */
  function ownKeyOf(id: string, identity: string | null, content: string, before: CodexAccountMark | undefined, rows: Map<string, VaultRow>, vault: ProviderLoginVault, state: ProviderLoginStateFile, origin12: string): string {
    const first = `codex/${origin12}/x.${id}`;
    for (let spare = 1; ; spare += 1) {
      const key = spare === 1 ? first : `${first}-${spare}`;
      if (Object.entries(state.codexAccounts ?? {}).some(([other, mark]) => other !== id && mark.key === key)) continue;
      const row = rows.get(key);
      if (!row || row.deleted) return key;
      const meta = metaFor(vault, row);
      // The marks were lost, and the account has this very login.
      if (meta?.contentHash === content) return key;
      const account = meta?.account ?? state.offHere?.[key]?.account ?? row.account ?? null;
      if (identity && accountIdentityOf("codex", account) === identity) return key;
      // This computer's own login there was replaced just now: its key goes to the new one, as the base login's does.
      if (before?.key === key && !before.copy && !before.off && !row.withheld) return key;
    }
  }

  async function pass(vault: ProviderLoginVault, state: ProviderLoginStateFile, machine: ProviderLoginMachine): Promise<void> {
    const accounts = store();
    // Signed out of DAEX during this pass: `forgetOthers` takes these accounts away.
    const signedOut = () => deps.accountUserId() !== state.accountUserId;
    if (!accounts || signedOut()) return;
    const before = JSON.stringify(state);
    const firstPass = !state.codexAccounts;
    const marks = state.codexAccounts ??= {};
    const rows = new Map(codexRows(vault).map((row) => [row.key, row]));
    const pending = new Set(vault.pendingKeys?.(ACCOUNT_SCOPE_ALL, PROVIDER_LOGIN_VAULT_KIND) ?? []);
    const origin12 = originId(machine.machineKey);
    const changed: string[] = [];
    const present = new Set<string>();
    let unsure = false;
    const list = accounts.list();
    for (const [id, mark] of Object.entries(marks)) {
      if (list.some((account) => account.id === id)) continue;
      // The person removed this account here: no copy brings it back.
      keepOut(state, accountIdentityOf("codex", mark.account));
      delete marks[id];
    }

    for (const account of list) {
      let mark: CodexAccountMark | undefined = marks[account.id];
      const login = await readLogin(account);
      const identity = accountIdentityOf("codex", login === "absent" || login === "busy" ? mark?.account : login.account);
      if (identity && !mark?.off) present.add(identity);
      if (login === "busy") {
        unsure = true;
        continue;
      }
      if (login === "absent") {
        if (!mark) continue;
        const row = rows.get(mark.key);
        if (mark.off) {
          // Turned on here again: its copy comes back into the same home.
          if (!row?.readable || row.withheld || row.deleted) continue;
          // Also when the write fails: the next pass tries this same home, not a new account.
          if (identity) present.add(identity);
          if (await apply(vault, row, account.configHome, mark, machine)) {
            letIn(state, identity);
            delete state.offHere?.[row.key];
            changed.push(account.id);
          }
          continue;
        }
        mark.absentSince ??= now();
        if (now() - mark.absentSince < ABSENT_REMOVE_MS) continue;
        // Signed out here. Its own login leaves the account; another computer's copy only stays out of this one.
        if (!mark.copy && row && !row.deleted && !row.withheld) vault.remove(ACCOUNT_SCOPE_ALL, PROVIDER_LOGIN_VAULT_KIND, mark.key);
        keepOut(state, identity);
        delete marks[account.id];
        continue;
      }

      const local = loginContentHash(login);
      const sameAccount = mark ? accountIdentityOf("codex", mark.account) === accountIdentityOf("codex", login.account) : false;
      // A new sign-in in this home: another account, or the person's own login over a copy or after the account was turned off here.
      const left = mark?.off ? state.offHere?.[mark.key] : undefined;
      const rewritten = left && sameAccount
        && (now() - left.at < REWRITE_MS || (login.class === "renewing" && left.familyHash === shortHash(login.familySecret)));
      const before = mark;
      if (mark && !rewritten && (!sameAccount || mark.off || (mark.copy && !mark.owned && local !== mark.localContent))) mark = undefined;
      const fresh = !mark;
      if (fresh) letIn(state, identity);
      mark ??= { key: ownKeyOf(account.id, identity, local, before, rows, vault, state, origin12), copy: false, owned: false, off: false, absentSince: null, account: login.account, accountContent: "", localContent: "", expiresAt: login.expiresAt };
      marks[account.id] = mark;
      mark.absentSince = null;
      const row = rows.get(mark.key);

      if (!fresh && isOffHere(row)) {
        const ours = !row.refreshOwner || row.refreshOwner === machine.deviceId;
        if (!row.deleted && ours && !(mark.copy && !mark.owned) && local !== mark.localContent) {
          push({ vault, row, mark, login, machine });
          continue;
        }
        // Not before the account has the newest copy.
        if (pending.has(mark.key)) continue;
        const entry = entryOfLocalLogin("codex", mark.key, login, ctxFor(account.configHome), now());
        if (!entry || (await removeWholeLogin(entry)).kept) continue;
        memos.delete(account.id);
        jobs.noteOffHere(state, mark.key, { provider: "codex", slot: "base", account: login.account, familyHash: shortHash(login.familySecret), contentHash: local });
        if (!(mark.copy && !mark.owned)) jobs.release(vault, mark.key);
        if (identity) present.delete(identity);
        mark.off = true;
        changed.push(account.id);
        continue;
      }
      if (fresh) {
        const live = row && !row.deleted && !row.withheld ? metaFor(vault, row) : null;
        if (live && accountIdentityOf("codex", live.account) === accountIdentityOf("codex", login.account) && live.contentHash === local) {
          // The marks were lost; the account has this very login.
          Object.assign(mark, { accountContent: local, localContent: local });
          continue;
        }
        // What the first pass finds was here before: it stays on this computer only. DAEX Cloud uses the base login.
        push({
          vault, row, mark, login, machine,
          where: jobs.newSignInWhere("codex", login.account, mark.key, rows, vault, state, machine)
            ?? (firstPass ? { mode: "only", machines: [machine.machineKey] } : { mode: "except", machines: [DAEX_CLOUD_WHERE_KEY] }),
        });
        continue;
      }
      if (!row || row.deleted || !row.readable) continue;
      const meta = metaFor(vault, row);
      if (!meta) continue;
      const mine = !row.refreshOwner || row.refreshOwner === machine.deviceId;
      if (!mark.copy || mark.owned) {
        if (local !== mark.localContent && (mine || laterExpiry(login.expiresAt, meta.expiresAt))) {
          push({ vault, row, mark, login, machine });
          continue;
        }
        // Another computer renewed it: this one takes that newer copy.
        if (mine || meta.contentHash === mark.accountContent || !laterExpiry(meta.expiresAt, login.expiresAt)) continue;
      } else if (meta.contentHash === mark.accountContent && !(mine && row.refreshOwner)) {
        continue;
      }
      if (await apply(vault, row, account.configHome, mark, machine)) changed.push(account.id);
    }

    if (!unsure) changed.push(...await takeNew(vault, state, machine, accounts, rows, present));
    if (JSON.stringify(state) !== before && !signedOut()) s.saveState(state);
    if (!changed.length) return;
    accounts.changed?.();
    noteProviderLoginChanged("codex");
    restartProviderRuntimesWhenIdle("codex", { instanceIds: changed });
    notifyProviderLoginsChanged();
  }

  /** The accounts that are for this computer and not on it yet: each one becomes an account here. */
  async function takeNew(
    vault: ProviderLoginVault, state: ProviderLoginStateFile, machine: ProviderLoginMachine, accounts: CodexAccountStore,
    rows: Map<string, VaultRow>, present: Set<string>,
  ): Promise<string[]> {
    const base = baseIdentity(vault, rows, state, machine);
    if (base === "unsure") return [];
    if (base) {
      present.add(base);
      letIn(state, base);
    }
    const found = new Map<string, { row: VaultRow; at: number }>();
    for (const row of rows.values()) {
      if (row.deleted || row.withheld || !row.readable) continue;
      const meta = metaFor(vault, row);
      const identity = meta ? accountIdentityOf("codex", meta.account) : null;
      if (!meta || !identity || present.has(identity)) continue;
      const wanted = state.codexWanted?.includes(row.key) ?? false;
      // Another computer's base login comes here as an extra account only when it is newer than that choice, or asked for.
      if (!isCodexAccountKey(row.key) && (!base || !(isForChosenComputers(row) || wanted))) continue;
      if (!wanted && state.codexStaysOut?.includes(shortHash(identity))) continue;
      if (!wanted && meta.expiresAt != null && meta.expiresAt <= now()) continue;
      const at = meta.renewedAt ?? meta.capturedAt;
      if (at > (found.get(identity)?.at ?? -1)) found.set(identity, { row, at });
    }
    const made: string[] = [];
    for (const [identity, { row }] of found) {
      const account = accounts.create();
      const mark = {} as CodexAccountMark;
      // A failed write leaves an account card that is signed out; the next pass writes into that same one.
      state.codexAccounts![account.id] = Object.assign(mark, {
        key: row.key, copy: true, owned: false, off: true, absentSince: null, account: metaFor(vault, row)!.account, accountContent: "", localContent: "", expiresAt: null,
      });
      if (await apply(vault, row, account.configHome, mark, machine)) {
        letIn(state, identity);
        made.push(account.id);
      }
    }
    if (made.length) state.codexWanted = state.codexWanted?.filter((key) => !Object.values(state.codexAccounts!).some((mark) => mark.key === key && !mark.off));
    return made;
  }

  /** The account of the base Codex login here: null when there is none, "unsure" while it can't be told. */
  function baseIdentity(vault: ProviderLoginVault, rows: Map<string, VaultRow>, state: ProviderLoginStateFile, machine: ProviderLoginMachine): string | null | "unsure" {
    const origin12 = originId(machine.machineKey);
    const source = s.appliedCache?.applied.codex?.source ?? Object.keys(state.pushed).find((key) => {
      const parsed = parseProviderLoginKey(key);
      return parsed?.provider === "codex" && isOriginOf(parsed.origin12, origin12);
    });
    const row = source ? rows.get(source) : undefined;
    const meta = row ? metaFor(vault, row) : null;
    if (meta) return accountIdentityOf("codex", meta.account) ?? "unnamed";
    const slots = [...(s.localStates.get("codex")?.values() ?? [])];
    return slots.length && slots.every((slot) => slot.state === "not_signed_in") ? null : "unsure";
  }

  let checkedFor: string | null = null;

  /**
   * The copies another DAEX account brought here leave with it: at its
   * sign-out (`accountUserId` null), or at the next account's first pass.
   */
  async function forgetOthers(accountUserId: string | null): Promise<void> {
    if (accountUserId && checkedFor === accountUserId) return;
    checkedFor = accountUserId;
    const accounts = store();
    const saved = readSavedLoginState(deps.adeDir);
    if (!accounts || !saved?.codexAccounts || saved.accountUserId === accountUserId) return;
    let removed = false;
    for (const { id, configHome } of accounts.list()) {
      const mark = saved.codexAccounts[id];
      if (!mark?.copy) continue;
      try {
        // Not `readLogin`: a copy that came a moment ago leaves too.
        const [login] = readBackLogins("codex", null, ctxFor(configHome));
        if (login) {
          // The person's own sign-in over the copy stays.
          if (!mark.owned && loginContentHash(login) !== mark.localContent) continue;
          const entry = entryOfLocalLogin("codex", mark.key, login, ctxFor(configHome), now());
          if (!entry || (await removeWholeLogin(entry)).kept) throw Object.assign(new Error("The login file changed."), { code: "EBUSY" });
        }
        memos.delete(id);
        accounts.remove(id);
        removed = true;
      } catch (error) {
        deps.logger.warn("provider_login.remove_failed", { provider: "codex", reason: "signed_out", code: (error as NodeJS.ErrnoException)?.code ?? null });
      }
    }
    if (!removed) return;
    noteProviderLoginChanged("codex");
    restartProviderRuntimesWhenIdle("codex");
  }

  /** Copies here that are about to end, of one account or (a terminal names none) of any. */
  function expiring(instanceId?: string | null): string[] {
    const userId = deps.accountUserId();
    if (!userId || !store()) return [];
    return Object.entries(s.loadState(userId).codexAccounts ?? {})
      .filter(([id, mark]) => (!instanceId || id === instanceId) && mark.copy && !mark.owned && !mark.off && mark.expiresAt != null && mark.expiresAt - now() < SHORT_WAIT_LEFT_MS)
      .map(([id]) => id);
  }

  /** Before a turn: the newest copy from the account, or this computer takes the renewal over. */
  async function ensureFresh(instanceId?: string | null): Promise<void> {
    await deps.vault()?.sync?.();
    await jobs.pass(["codex"]);
    for (const id of expiring(instanceId)) {
      const userId = deps.accountUserId();
      const mark = userId ? s.loadState(userId).codexAccounts?.[id] : undefined;
      const home = store()?.list().find((account) => account.id === id)?.configHome;
      if (!mark || !home) continue;
      const answer = await jobs.claimRenewal("codex", mark.key);
      await deps.vault()?.sync?.();
      await jobs.pass(["codex"]);
      if (!answer?.verdict.renew || !deps.renewer) continue;
      await deps.renewer.renew("codex", home).catch(() => false);
      await delay(STABLE_AGE_MS + 250);
      await jobs.pass(["codex"]);
    }
  }

  /** The account id here that holds this account, or null. */
  function instanceOf(state: ProviderLoginStateFile, keys: ReadonlySet<string>): string | null {
    return Object.entries(state.codexAccounts ?? {}).find(([, mark]) => !mark.off && keys.has(mark.key))?.[0] ?? null;
  }

  function status(accountUserId: string | null, vault: ProviderLoginVault | null): ProviderLoginCodexAccount[] {
    if (!accountUserId || !vault) return [];
    const state = s.loadState(accountUserId);
    const marks = Object.entries(state.codexAccounts ?? {});
    const machine = deps.machine();
    const list: ProviderLoginCodexAccount[] = [];
    for (const row of codexRows(vault)) {
      const instanceId = marks.find(([, mark]) => mark.key === row.key && !mark.off)?.[0] ?? null;
      if (row.deleted || (!isCodexAccountKey(row.key) && (!instanceId || row.withheld))) continue;
      if (row.withheld) {
        const { label, machineKey } = s.originOf(row, machine ? originId(machine.machineKey) : null);
        list.push({
          key: row.key, account: state.offHere?.[row.key]?.account ?? row.account ?? null,
          origin: { label, ...(machineKey ? { machineKey } : {}) }, ...(row.where ? { where: row.where } : {}), instanceId: null,
        });
        continue;
      }
      const meta = metaFor(vault, row);
      if (!meta) continue;
      list.push({
        key: row.key,
        account: meta.account,
        origin: { label: meta.origin.label, ...(meta.origin.machineKey ? { machineKey: meta.origin.machineKey } : {}) },
        ...(row.where ? { where: row.where } : {}),
        instanceId,
      });
    }
    return list;
  }

  return { pass, forgetOthers, keepOut, expiring, ensureFresh, instanceOf, status };
}

/** A login back this soon after it was removed was written by a running CLI: no person signs in again that fast. */
export const REWRITE_MS = 8_000;

export type CodexAccountJobs = ReturnType<typeof createCodexAccounts>;
