/**
 * The sign-in sync service in the brain (P5). It carries the person's
 * provider sign-ins between their computers through the account vault:
 *
 * - Capture (`providerLoginCapture.ts`): a sign-in made on this computer goes
 *   into the account, only while the account has ADE Cloud and the person
 *   switched its sign-ins on.
 * - Apply (`providerLoginApplyPass.ts`): a cloud computer writes the sign-in
 *   the account picked for each provider. A person's own computer takes it
 *   down only where it has no sign-in of its own (B14-9); never Claude, never
 *   a GitHub credential, never over a local sign-in.
 * - The gate (`providerLoginGate.ts`): a cloud computer checks the copy
 *   before a turn, with a short wait when it is about to expire.
 * - Renewal (`providerLoginTakeover.ts`): the owner computer renews ahead of
 *   expiry; when it is off, a cloud computer takes the renewal over, and the
 *   origin writes the newer copy back when it wakes.
 * - The person's reads (`providerLoginAllow.ts`): the OS keyring (Antigravity) and
 *   Copilot's GitHub CLI login.
 * - Which computers have an account (`providerLoginWhere.ts`, its actions in
 *   `providerLoginWhereActions.ts`), and the Codex accounts besides the base
 *   login (`providerLoginCodexAccounts.ts`).
 * - The person's writes (`providerLoginWrites.ts`) and the status
 *   (`providerLoginStatus.ts`).
 * - The ticks (`providerLoginAccess.ts`): the service rides the vault and
 *   settings ticks only for an account with ADE Cloud.
 *
 * Every job shares one state object (`providerLoginSyncShared.ts`). This file
 * builds them and returns the service.
 *
 * Never logs a value, a hash or a file's content: events carry the provider,
 * the slot, sizes and reason codes.
 */

import { ACCOUNT_SCOPE_ALL } from "../../../shared/accountSettingsScope";
import type { ProviderLoginGateOptions, ProviderLoginGateOutcome, ProviderLoginProvider, ProviderLoginStatus } from "../../../shared/types/providerLogins";
import { appliedEntryUnchanged } from "./providerLoginApply";
import { PROVIDER_LOGIN_VAULT_KIND } from "./providerLoginPayload";
import { onProviderLoginChanged } from "../ai/providerLoginChanged";
import { withTimeout } from "../shared/withTimeout";
import { createAccess } from "./providerLoginAccess";
import { createAllow } from "./providerLoginAllow";
import { createApplyPass } from "./providerLoginApplyPass";
import { createCapture } from "./providerLoginCapture";
import { PROVIDER_LOGIN_CARRY } from "./providerLoginCarry";
import { setCopilotCarriedToken } from "./providerLoginCopilotEnv";
import { createCodexAccounts } from "./providerLoginCodexAccounts";
import { createGate } from "./providerLoginGate";
import { installProviderLoginGate, installSharedSignOut } from "./providerLoginHooks";
import { removeProviderLoginState } from "./providerLoginState";
import { createStatus } from "./providerLoginStatus";
import { OFF_MESSAGES, SHORT_WAIT_GATE_LIMIT_MS, createSyncShared, isSavedKeySource, type ProviderLoginSyncDeps, type SyncJobs } from "./providerLoginSyncShared";
import { createTakeover } from "./providerLoginTakeover";
import { createWhere } from "./providerLoginWhere";
import { createWhereActions } from "./providerLoginWhereActions";
import { createWrites } from "./providerLoginWrites";

export type {
  CloudAccessState,
  ProviderLoginSettings,
  ProviderLoginSyncDeps,
  ProviderLoginVault,
} from "./providerLoginSyncShared";

/** How long "look now" waits for the account before its pass runs on what is here (a reader waits 8 s in all). */
const PULL_NOW_LIMIT_MS = 5_000;

export function createProviderLoginSync(deps: ProviderLoginSyncDeps) {
  const s = createSyncShared(deps);
  const { bundleMemos, localStates, metaMemo, settleMs, settleTimers, ticks } = s;
  const releases: Array<() => void> = [];

  const capture = createCapture(s);
  const { status } = createStatus(s);
  const { saveSetting, writes } = createWrites(s);
  const apply = createApplyPass(s);
  const { gate } = createGate(s);
  const takeover = createTakeover(s);
  const allow = createAllow(s);
  const access = createAccess(s);
  const where = createWhere(s);
  const codexAccounts = deps.codexAccounts && !deps.cloudComputer ? createCodexAccounts(s) : null;
  // The jobs call each other only when they run, never while they are built.
  const jobs: SyncJobs = {
    ...capture,
    status,
    saveSetting,
    runApply: apply.runApply,
    loadApplied: apply.loadApplied,
    isAppliedBundle: apply.isAppliedBundle,
    ownedPlaceFor: apply.ownedPlaceFor,
    noteOwnedCopy: apply.noteOwnedCopy,
    appliedSourceOf: apply.appliedSourceOf,
    ...takeover,
    ...where.jobs,
    codexAccounts,
    keychainStatus: allow.keychainStatus,
    ghCliStatus: allow.ghCliStatus,
    leaveTicks: access.leaveTicks,
    refreshAccess: access.refreshAccess,
    nextAccessRead: access.nextAccessRead,
  };
  Object.assign(s.jobs, jobs);
  const { pass } = capture;
  const { refreshAccess } = access;

  const whereActions = createWhereActions(s, where.parts);

  /** Pull the vault and the settings once, waiting at most PULL_NOW_LIMIT_MS; never throws. */
  async function pullAccountNow(): Promise<void> {
    const pulls = Promise.all((["vault", "settings"] as const).map((store) =>
      deps[store]()?.sync?.()?.catch((error: unknown) => {
        deps.logger.warn("provider_login.pull_now_failed", { store, name: error instanceof Error ? error.name : "unknown" });
      })));
    // A slow account service: the pass goes ahead on what is here.
    if ((await withTimeout(pulls.then(() => true), PULL_NOW_LIMIT_MS)) === null) {
      deps.logger.warn("provider_login.pull_now_slow", { limitMs: PULL_NOW_LIMIT_MS });
    }
  }

  /** The gate on a person's own computer: nothing runs unless a copy the turn uses is about to end and can be renewed here. */
  function ownComputerGate() {
    const baseEnds = (provider: string): boolean => {
      const copy = takeover.expiringCopy(provider) ?? takeover.takeoverCopy(provider);
      return Boolean(copy && takeover.takeoverHow(copy.entry.provider, copy.entry.source));
    };
    const extraEnds = (provider: string, instanceId?: string | null): boolean =>
      provider === "codex" && instanceId !== "codex" && Boolean(codexAccounts?.expiring(instanceId).length);
    const onBase = (provider: string, instanceId?: string | null): boolean => !instanceId || instanceId === provider;
    return Object.assign(async (provider: string, options?: ProviderLoginGateOptions): Promise<ProviderLoginGateOutcome> => {
      if (extraEnds(provider, options?.instanceId)) await withTimeout(codexAccounts!.ensureFresh(options?.instanceId), SHORT_WAIT_GATE_LIMIT_MS);
      return onBase(provider, options?.instanceId) && baseEnds(provider) ? await gate(provider, options) : { result: "ok" };
    }, {
      applies: (provider: string, options?: ProviderLoginGateOptions) => Boolean(ticks.length)
        && (extraEnds(provider, options?.instanceId) || (onBase(provider, options?.instanceId) && baseEnds(provider))),
    });
  }

  return {
    /**
     * Hear sign-ins on this computer and check the account's ADE Cloud answer
     * once. The vault and settings ticks are joined only while that answer is
     * "ready" (`refreshAccess`). Does nothing when capture can never run here.
     */
    start(): void {
      if (deps.staticOff || releases.length) return;
      releases.push(onProviderLoginChanged((provider) => {
        if (!ticks.length) return;
        const row = PROVIDER_LOGIN_CARRY.find((entry) => entry.provider === provider);
        if (!row || row.carry !== "carried") return;
        clearTimeout(settleTimers.get(provider));
        const timer = setTimeout(() => {
          settleTimers.delete(provider);
          void pass([row.provider]);
        }, settleMs);
        timer.unref?.();
        settleTimers.set(provider, timer);
      }));
      const releaseAccess = deps.onCloudAccessChanged?.(() => void refreshAccess());
      if (releaseAccess) releases.push(releaseAccess);
      // An own computer's turn waits only when its copy of a sign-in is about to end.
      installProviderLoginGate(deps.cloudComputer ? gate : ownComputerGate());
      releases.push(() => installProviderLoginGate(null));
      installSharedSignOut(whereActions.signOutHere);
      releases.push(() => installSharedSignOut(null));
      void refreshAccess();
    },
    stop(): void {
      for (const release of releases.splice(0)) release();
      access.leaveTicks();
      access.clearAccessRecheck();
      for (const timer of settleTimers.values()) clearTimeout(timer);
      settleTimers.clear();
    },
    refreshAccess,
    ...writes,
    setOnComputer: whereActions.setOnComputer,
    chooseComputers: whereActions.chooseComputers,
    signOutEverywhere: whereActions.signOutEverywhere,
    allowKeychain: allow.allowKeychain,
    pass,
    status,
    /**
     * The person's "look now": the account's vault and settings pulled now
     * (not the copy of the last tick, up to a minute old on a cloud computer),
     * one pass (still behind every gate), then the status. A sign-in saved on
     * another computer a moment ago is applied here at once.
     */
    async captureNow(provider?: ProviderLoginProvider | null): Promise<ProviderLoginStatus> {
      if (ticks.length) await pullAccountNow();
      await pass(provider ? [provider] : null);
      return await status(provider);
    },
    /**
     * The provider refused the login on this computer, and a sign-in is about
     * to replace it (agentCliLoginRunner's dead Droid login). When that login
     * is the account's copy, written here by apply and unchanged since, and
     * the account still holds those very bytes, the copy is dead everywhere:
     * it leaves the account (the person's removal, a tombstone every computer
     * hears, and its pick goes), so no computer writes it down again and
     * ADE Cloud stops using it. The fresh login is then captured as the
     * account's copy. Runs before the files move: "unchanged" reads them.
     * Returns the key that left, or null. Throws when the account is off.
     */
    async retireDeadCopy(provider: ProviderLoginProvider): Promise<string | null> {
      const accountUserId = deps.accountUserId();
      const vault = deps.vault();
      if (deps.staticOff || !accountUserId || !vault) return null;
      const state = await apply.loadApplied(accountUserId);
      const rows = vault.list(ACCOUNT_SCOPE_ALL);
      for (const [place, entry] of Object.entries(state.applied)) {
        if (entry.provider !== provider || isSavedKeySource(entry.source) || !entry.files.length || !appliedEntryUnchanged(entry)) continue;
        const row = rows.find((candidate) => candidate.kind === PROVIDER_LOGIN_VAULT_KIND && candidate.key === entry.source && !candidate.deleted);
        if (!row?.readable) continue;
        // The account has a newer copy since (renewed elsewhere): that one may work.
        if (s.metaFor(vault, row)?.contentHash !== entry.contentHash) continue;
        await writes.remove({ key: entry.source });
        deps.logger.info("provider_login.dead_copy_retired", { provider, place });
        return entry.source;
      }
      return null;
    },
    /** On ADE sign-out: drop the marks; the vault purge removes the account copy here. */
    forgetAccount(): void {
      // An apply in flight for this account stops before its next write, and
      // on a cloud computer the account's sign-ins leave with the account.
      apply.forgetApplied();
      void codexAccounts?.forgetOthers(null);
      bundleMemos.clear();
      localStates.clear();
      // The next account's settings are pulled again before a turn applies its sign-in.
      s.settingsReady = false;
      metaMemo.clear();
      s.stateCache = null;
      setCopilotCarriedToken(null);
      try {
        removeProviderLoginState(deps.adeDir);
      } catch (error) {
        // Nothing secret is in it; the next account's load starts it over anyway.
        deps.logger.warn("provider_login.state_remove_failed", { code: (error as NodeJS.ErrnoException)?.code ?? null });
      }
    },
  };
}

export type ProviderLoginSync = ReturnType<typeof createProviderLoginSync>;

let processSync: ProviderLoginSync | null = null;

/** The brain installs its one service here at start; the actions read it. */
export function installProviderLoginSync(sync: ProviderLoginSync | null): void {
  processSync?.stop();
  processSync = sync;
  sync?.start();
}

export function providerLoginSync(): ProviderLoginSync | null {
  return processSync;
}

export const PROVIDER_LOGIN_NOT_THIS_RUNTIME = OFF_MESSAGES.not_this_runtime;
