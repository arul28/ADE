/**
 * The few seams between the sign-in sync (one per brain process) and the
 * services of each project runtime. Kept in a module whose only runtime
 * imports are the SDK-free Sentry capture and `withTimeout`, so the chat service reads the gate without loading the sync
 * service, and a process with no sync (the desktop main, a dev brain) pays
 * one null check.
 *
 * P6 (the Claude pass) builds on these seams: a check before a Claude turn
 * (`providerLoginGate.register`), a hook on each pass (`onProviderLoginPass`),
 * a part of the status (`registerProviderLoginStatusPart`), and a restart
 * limited to some accounts (`restartProviderRuntimesWhenIdle` with
 * `instanceIds`).
 *
 * A failure in one seam never stops the caller; it goes to Sentry (handled)
 * with the seam's name, so a broken gate or hook does not hide.
 */

import { captureError } from "../../../shared/sentry/capture";
import { withTimeout } from "../shared/withTimeout";
import type {
  ProviderLoginGateOptions,
  ProviderLoginGateOutcome,
  ProviderLoginProvider,
  ProviderLoginStatusParts,
} from "../../../shared/types/providerLogins";

type Gate = (provider: string) => Promise<void>;
/** The sync's own gate: what it found, for a caller that shows the person why a turn waits or fails. */
type BaseGate = {
  (provider: string, options?: ProviderLoginGateOptions): Promise<ProviderLoginGateOutcome | void>;
  /** An own computer's gate: false when no turn of this provider has to wait now, so nothing runs. */
  applies?: (provider: string, options?: ProviderLoginGateOptions) => boolean;
};

let gate: BaseGate | null = null;

/** A seam's failure: reported, never thrown. No value of the sign-in goes in, only names. */
function reportSeamFailure(seam: string, error: unknown, provider?: string | null): void {
  captureError(error, {
    level: "warning",
    handled: true,
    tags: { area: "provider_logins", seam, ...(provider ? { provider } : {}) },
    fingerprint: ["provider-login-seam", seam],
  });
}
/** Checks before a turn for a provider the carry table does not handle (P6: Claude). */
const beforeTurnChecks = new Map<string, Set<Gate>>();

/** How long a cloud computer's boot holds turns for the sync's gate (its install loads a few modules). */
export const PROVIDER_LOGIN_GATE_HOLD_MS = 30_000;

/** The boot's hold, until the sync installs its gate or the boot gives up on it. */
let held: { gate: BaseGate; release: () => void } | null = null;

/** The sync installs the gate: on a cloud computer for every turn, on a person's own computer only for a copy that is about to end. */
export function installProviderLoginGate(next: BaseGate | null): void {
  const hold = held;
  held = null;
  gate = next;
  hold?.release();
}

/**
 * A cloud computer's boot, before the sign-in sync is installed (its install
 * runs off the boot path): a turn or a CLI start waits for the sync's gate,
 * at most `limitMs` from now, instead of going on with no sign-in written.
 * The install (`installProviderLoginGate`) ends the hold; so does a failed
 * install, which installs null. Never call it where the sync stays off.
 */
export function holdProviderLoginGate(limitMs = PROVIDER_LOGIN_GATE_HOLD_MS): void {
  if (gate) return;
  let release!: () => void;
  const installed = new Promise<void>((resolve) => { release = resolve; });
  // No gate came: later turns pay nothing again.
  const timer = setTimeout(endProviderLoginGateHold, limitMs);
  timer.unref?.();
  const holdGate: BaseGate = async (provider, options) => {
    await installed;
    return gate && gate !== holdGate ? await gate(provider, options) : undefined;
  };
  held = { gate: holdGate, release: () => { clearTimeout(timer); release(); } };
  gate = holdGate;
}

/** The boot gave up on the sync (its install failed): held turns go on, and no gate stays. A gate installed already stays. */
export function endProviderLoginGateHold(): void {
  if (held && gate === held.gate) installProviderLoginGate(null);
}

/**
 * Add a check that runs before each turn and each CLI start of `provider`,
 * after the sign-in sync's own gate, and only where that gate is installed (a
 * cloud computer with the sync on). The check owns its time limit; a
 * rejection is swallowed, so a check can never stop a turn. Returns the call
 * that removes it. Also reachable as `providerLoginGate.register`.
 */
export function registerProviderLoginGate(provider: string, beforeTurn: Gate): () => void {
  const id = provider.trim().toLowerCase();
  let checks = beforeTurnChecks.get(id);
  if (!checks) {
    checks = new Set();
    beforeTurnChecks.set(id, checks);
  }
  checks.add(beforeTurn);
  return () => {
    const current = beforeTurnChecks.get(id);
    current?.delete(beforeTurn);
    if (current && !current.size) beforeTurnChecks.delete(id);
  };
}

async function runGate(
  provider: string,
  base: BaseGate,
  options: ProviderLoginGateOptions | undefined,
): Promise<ProviderLoginGateOutcome | null> {
  // The turn goes ahead either way; a failed gate is reported, so it does not read as "nothing to do".
  const outcome = await base(provider, options).catch((error: unknown) => {
    reportSeamFailure("gate", error, provider);
    return undefined;
  });
  // Read after the gate: a check registered while a boot's turn waited runs too.
  for (const check of [...(beforeTurnChecks.get(provider.trim().toLowerCase()) ?? [])]) {
    await check(provider).catch((error: unknown) => reportSeamFailure("before_turn_check", error, provider));
  }
  return outcome ?? null;
}

/**
 * Before a provider starts or resumes a turn, or a CLI session starts: a
 * promise when a gate or a registered check applies, else null, so the caller
 * does not even await. It never throws. The promise holds the sync's outcome
 * (`owner_off` names the computer that did not renew in time); a caller may
 * ignore it, and the turn goes ahead either way. `options.onWait` hears the
 * line to show while the turn waits for a fresh sign-in.
 */
export const providerLoginGate = Object.assign(
  (provider: string, options?: ProviderLoginGateOptions): Promise<ProviderLoginGateOutcome | null> | null => {
    // No installed gate (every computer but a cloud computer with the sync on): nothing runs, not even a registered check.
    if (!gate || (gate.applies && !gate.applies(provider, options))) return null;
    return runGate(provider, gate, options);
  },
  { register: registerProviderLoginGate },
);

/** The most a CLI start waits for the gate; a phone's request budget is 30 s. */
export const CLI_PROVIDER_LOGIN_WAIT_MS = 20_000;

/**
 * The gate before a CLI process starts (a launch, a resume, a reattach):
 * `providerLoginGate` with a limit of CLI_PROVIDER_LOGIN_WAIT_MS, so a phone's
 * request does not time out. Past it the CLI starts and the gate keeps
 * applying the sign-in in the background. A terminal has no card, so the
 * lines a chat would show are logged as `event`. Null gate: no await.
 */
export async function awaitCliProviderLogin(
  provider: string | null | undefined,
  log: { event: string; logger?: { info(event: string, data?: Record<string, unknown>): void } | null },
): Promise<void> {
  if (!provider || provider === "shell") return;
  const loginGate = providerLoginGate(provider);
  if (!loginGate) return;
  const outcome = await withTimeout(loginGate, CLI_PROVIDER_LOGIN_WAIT_MS);
  if (outcome && outcome.result === "ok" && !outcome.notices?.length) return;
  log.logger?.info(log.event, {
    provider,
    result: outcome?.result ?? "start_wait_ended",
    notices: (outcome?.notices ?? []).map((notice) => notice.providerLogin.kind),
  });
}

export type ProviderLoginRestartOptions = {
  /**
   * Only the chats whose resolved provider account id is in this list (Claude
   * and Codex accounts). Pooled processes, which belong to no account, are
   * left alone. Without it, every chat of the provider and its pooled
   * processes.
   */
  instanceIds?: readonly string[];
  /**
   * ADE Cloud's pick for this provider changed (not a renewal of the same
   * sign-in): each open chat of the provider says "Switched to <to.label>."
   * one time (step 3d). `key`: a vault key name or `"key"`, never a token.
   */
  switched?: {
    from: { key: string | null; label: string } | null;
    to: { key: string; label: string };
  };
};

export type ProviderLoginRuntimeHooks = {
  /** End the provider's idle processes now and busy ones after their turn (`agentChatService`). */
  restartProviderRuntimesWhenIdle(provider: string, options?: ProviderLoginRestartOptions): void;
  /** Tell this runtime's clients the sign-ins changed (`provider_logins_changed`). */
  notifyChanged(): void;
  /** Chats with a turn running and live CLI sessions of this provider; with `instanceIds`, only those accounts' chats. */
  countInUse?(provider: string, instanceIds?: readonly string[]): number;
};

const runtimes = new Set<ProviderLoginRuntimeHooks>();

/** Each project runtime of the brain registers once; the returned call unregisters it. */
export function registerProviderLoginRuntime(hooks: ProviderLoginRuntimeHooks): () => void {
  runtimes.add(hooks);
  return () => {
    runtimes.delete(hooks);
  };
}

export function restartProviderRuntimesWhenIdle(provider: string, options?: ProviderLoginRestartOptions): void {
  for (const hooks of [...runtimes]) {
    try {
      hooks.restartProviderRuntimesWhenIdle(provider, options);
    } catch (error) {
      // One runtime's failure must not keep the others on the old login.
      reportSeamFailure("restart_when_idle", error, provider);
    }
  }
}

/** How many chats and terminals use the provider's login here now, over every project. */
export function countProviderLoginInUse(provider: string, instanceIds?: readonly string[]): number {
  let count = 0;
  for (const hooks of [...runtimes]) {
    try {
      count += hooks.countInUse?.(provider, instanceIds) ?? 0;
    } catch (error) {
      reportSeamFailure("count_in_use", error, provider);
    }
  }
  return count;
}

/** Signs a Codex account out of this computer only, when its login is one the account's computers share; false when it isn't. */
type SharedSignOut = (instanceId: string) => Promise<boolean>;
let sharedSignOut: SharedSignOut | null = null;

export function installSharedSignOut(next: SharedSignOut | null): void {
  sharedSignOut = next;
}

/** Before a Codex logout, which ends the login on every computer that has a copy. Rejects when the copy here could not go. */
export async function signOutOfSharedLogin(instanceId: string): Promise<boolean> {
  return sharedSignOut ? await sharedSignOut(instanceId) : false;
}

export function notifyProviderLoginsChanged(): void {
  for (const hooks of [...runtimes]) {
    try {
      hooks.notifyChanged();
    } catch (error) {
      // A client that misses one event reads the status again on its next open.
      reportSeamFailure("notify_changed", error);
    }
  }
}

// ── each pass of the process-wide sync ──────────────────────────────────

export type ProviderLoginPassInfo = {
  accountUserId: string;
  cloudComputer: boolean;
  /** The providers this pass looked at, or null for all. */
  providers: ProviderLoginProvider[] | null;
  /** "all_off" when the off switch for all is on: nothing was captured (apply still ran on cloud). */
  captureOff: "all_off" | null;
};

type PassListener = (info: ProviderLoginPassInfo) => void | Promise<void>;
const passListeners = new Set<PassListener>();

/**
 * Hear the end of each pass of the brain's sign-in sync. A pass runs only
 * for a signed-in account with ADE Cloud (no ADE Cloud, no tick, no pass
 * here): on each vault tick (30 s) that reads "ready", when ADE Cloud access
 * starts, on a person's write, and in the gate before a turn. The listener
 * is not awaited, and its failure is its own.
 */
export function onProviderLoginPass(listener: PassListener): () => void {
  passListeners.add(listener);
  return () => {
    passListeners.delete(listener);
  };
}

export function notifyProviderLoginPass(info: ProviderLoginPassInfo): void {
  for (const listener of [...passListeners]) {
    try {
      void Promise.resolve(listener(info)).catch((error: unknown) => reportSeamFailure("pass_listener", error));
    } catch (error) {
      // A listener's failure never stops the pass or the other listeners.
      reportSeamFailure("pass_listener", error);
    }
  }
}

// ── parts of the status that other packages add (P6: `claudePasses`) ────

type StatusPart = (args: { provider: ProviderLoginProvider | null }) => ProviderLoginStatusParts | Promise<ProviderLoginStatusParts>;
const statusParts = new Set<StatusPart>();

/** Add fields to every `provider_logins.status` answer. Returns the call that removes it. */
export function registerProviderLoginStatusPart(part: StatusPart): () => void {
  statusParts.add(part);
  return () => {
    statusParts.delete(part);
  };
}

/** The fields every registered part adds. A part that fails adds nothing. */
export async function readProviderLoginStatusParts(provider: ProviderLoginProvider | null): Promise<ProviderLoginStatusParts> {
  let merged: ProviderLoginStatusParts = {};
  for (const part of [...statusParts]) {
    try {
      merged = { ...merged, ...(await part({ provider })) };
    } catch (error) {
      // The rest of the status still answers.
      reportSeamFailure("status_part", error, provider);
    }
  }
  return merged;
}
