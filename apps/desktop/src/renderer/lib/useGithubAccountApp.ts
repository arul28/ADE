import { useCallback, useEffect, useState } from "react";
import type { GitHubAccountAppAccountStatus } from "../../shared/types";
import { markFoundHere } from "../onboarding/foundFeatures";
import { registerAccountOwnedCache } from "../state/accountOwnedCaches";
import { BRAND } from "../../shared/brand";

/**
 * The ADE account's GitHub App sign-in, as Settings shows it.
 *
 * Account-scoped: the sign-in lives in the account directory, not on a
 * machine, so there is one state for the window, whichever machine a Settings
 * page shows. The calls take no pin (see `registerGithubAccountAppIpc.ts`).
 *
 * A connect opens GitHub in the browser and reads how it ended every two
 * seconds until the server says it ended (see `SIGN_IN_MAX_MS`). The reads
 * stop on their own; no timer runs while nothing is pending.
 */

const SIGN_IN_POLL_MS = 2_000;
/**
 * How long Settings follows a sign-in. The server decides when it ends: the
 * read says `expired` once GitHub's leg (10 minutes) or the confirm page's
 * own 10 minutes run out, so Settings keeps reading until the read is no
 * longer pending, up to both legs plus a minute.
 */
const SIGN_IN_MAX_MS = 21 * 60_000;
/**
 * A usable answer older than this is read again when a page that shows it
 * opens. Another computer can disconnect, or connect a different GitHub user,
 * and this window hears of it only by asking.
 */
const STATUS_STALE_AFTER_MS = 30_000;

export type GithubAccountAppSignInPhase =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "waiting"; signInId: string; until: number }
  | { kind: "done"; githubLogin: string | null }
  | {
    kind: "failed";
    /**
     * - `denied`: the person cancelled on GitHub.
     * - `refused`: GitHub ended the sign-in with an error after it started.
     * - `expired`: the link ran out, or ten minutes passed.
     * - `error`: the sign-in could not start.
     */
    reason: "denied" | "refused" | "expired" | "error" | "unsupported" | "signed_out" | "rate_limited";
    message: string | null;
  };

type Store = {
  status: GitHubAccountAppAccountStatus | null;
  loaded: boolean;
  /** Epoch ms of the last answer (0 before the first). */
  loadedAt: number;
  /** Bumped on account changes so an older account's in-flight read cannot land. */
  generation: number;
  inFlight: Promise<GitHubAccountAppAccountStatus | null> | null;
  phase: GithubAccountAppSignInPhase;
  pollTimer: number | null;
  listeners: Set<() => void>;
};

const store: Store = {
  status: null,
  loaded: false,
  loadedAt: 0,
  generation: 0,
  inFlight: null,
  phase: { kind: "idle" },
  pollTimer: null,
  listeners: new Set(),
};

function emit(): void {
  for (const listener of store.listeners) listener();
}

/** The account App calls this window has; null on an older ADE. */
function accountAppApi() {
  const github = window.ade?.github;
  if (!github?.getAccountAppStatus || !github.startAccountAppSignIn || !github.readAccountAppSignIn || !github.signOutAccountApp) return null;
  return {
    getStatus: github.getAccountAppStatus,
    start: github.startAccountAppSignIn,
    read: github.readAccountAppSignIn,
    signOut: github.signOutAccountApp,
  };
}

export function refreshGithubAccountApp(): Promise<GitHubAccountAppAccountStatus | null> {
  const api = accountAppApi();
  if (!api) {
    store.loaded = true;
    emit();
    return Promise.resolve(null);
  }
  if (store.inFlight) return store.inFlight;
  const generation = store.generation;
  const pending = api.getStatus()
    .then((status) => {
      if (store.generation !== generation) return null;
      store.status = status;
      store.loadedAt = Date.now();
      return status;
    }, () => (store.generation === generation ? store.status : null))
    .finally(() => {
      if (store.generation !== generation) return;
      store.loaded = true;
      if (store.inFlight === pending) store.inFlight = null;
      emit();
    });
  store.inFlight = pending;
  return pending;
}

function setPhase(phase: GithubAccountAppSignInPhase): void {
  store.phase = phase;
  emit();
}

function stopPolling(): void {
  if (store.pollTimer != null) window.clearTimeout(store.pollTimer);
  store.pollTimer = null;
}

function schedulePoll(signInId: string, until: number, onDone: () => void, generation: number): void {
  stopPolling();
  store.pollTimer = window.setTimeout(async () => {
    store.pollTimer = null;
    const api = accountAppApi();
    if (!api || store.generation !== generation || store.phase.kind !== "waiting" || store.phase.signInId !== signInId) return;
    const result = await api.read({ signInId }).catch(() => null);
    if (store.generation !== generation || store.phase.kind !== "waiting" || store.phase.signInId !== signInId) return;
    if (result?.ok && result.status === "done") {
      setPhase({ kind: "done", githubLogin: result.githubLogin });
      // GitHub, the tracker this page connects, is connected to the account.
      markFoundHere("issues");
      await refreshGithubAccountApp();
      if (store.generation !== generation) return;
      onDone();
      return;
    }
    if (result?.ok && (result.status === "failed" || result.status === "expired")) {
      setPhase({
        kind: "failed",
        reason: result.status === "expired" ? "expired" : result.resultCode === "denied" ? "denied" : "refused",
        message: null,
      });
      return;
    }
    // The server no longer knows the sign-in (it ran out), or this window
    // left the ADE account: polling longer cannot end differently.
    if (result && !result.ok && (result.error === "not_found" || result.error === "signed_out")) {
      setPhase({ kind: "failed", reason: result.error === "not_found" ? "expired" : "signed_out", message: null });
      return;
    }
    if (Date.now() >= until) {
      setPhase({ kind: "failed", reason: "expired", message: null });
      return;
    }
    schedulePoll(signInId, until, onDone, generation);
  }, SIGN_IN_POLL_MS);
}

/** Opens GitHub's sign-in in the browser and follows it until it ends. */
export async function startGithubAccountAppSignIn(onDone: () => void): Promise<void> {
  const api = accountAppApi();
  if (!api || store.phase.kind === "starting" || store.phase.kind === "waiting") return;
  const generation = store.generation;
  setPhase({ kind: "starting" });
  const result = await api.start().catch(() => ({ ok: false as const, error: "unavailable", message: null }));
  if (store.generation !== generation) return;
  if (!result.ok) {
    const reason = result.error === "unsupported" || result.error === "signed_out" || result.error === "rate_limited"
      ? result.error
      : "error";
    setPhase({ kind: "failed", reason, message: result.message });
    return;
  }
  const until = Date.now() + SIGN_IN_MAX_MS;
  setPhase({ kind: "waiting", signInId: result.signInId, until });
  schedulePoll(result.signInId, until, onDone, generation);
}

/** Stops following a sign-in (the person closed the browser tab and gave up). */
export function cancelGithubAccountAppSignIn(): void {
  stopPolling();
  setPhase({ kind: "idle" });
}

/** Disconnects GitHub from the ADE account; every machine of the account stops using it. */
export async function signOutGithubAccountApp(): Promise<{ ok: boolean; deletedAtGitHub: boolean; revokeAtGitHubUrl: string | null }> {
  const api = accountAppApi();
  if (!api) return { ok: false, deletedAtGitHub: false, revokeAtGitHubUrl: null };
  const generation = store.generation;
  const result = await api.signOut().catch(() => ({ ok: false as const, error: "unavailable" }));
  if (store.generation !== generation) {
    return { ok: false, deletedAtGitHub: false, revokeAtGitHubUrl: null };
  }
  stopPolling();
  setPhase({ kind: "idle" });
  await refreshGithubAccountApp();
  return result.ok
    ? { ok: true, deletedAtGitHub: result.deletedAtGitHub, revokeAtGitHubUrl: result.revokeAtGitHubUrl }
    : { ok: false, deletedAtGitHub: false, revokeAtGitHubUrl: null };
}

export function useGithubAccountApp() {
  const [, setVersion] = useState(0);
  useEffect(() => {
    const listener = () => setVersion((value) => value + 1);
    store.listeners.add(listener);
    // Read again on each open while the last answer said "not available"
    // (signed out, the server not answering): a later sign-in must show the
    // Connect flow without a window reload. A usable answer is kept for a short
    // time only: a disconnect or a new connect on another computer must show
    // here too. The old answer stays on screen until the new one arrives.
    const stale = !store.loaded
      || !store.status?.available
      || Date.now() - store.loadedAt > STATUS_STALE_AFTER_MS;
    if (stale && !store.inFlight) void refreshGithubAccountApp();
    return () => {
      store.listeners.delete(listener);
    };
  }, []);
  const refresh = useCallback(() => refreshGithubAccountApp(), []);
  const status = store.status;
  return {
    /** Whether this host exposes the account-directory GitHub App API. */
    hasApi: accountAppApi() !== null,
    /** The account directory answered and has the GitHub App sign-in. */
    supported: Boolean(status?.available),
    loaded: store.loaded,
    status,
    connected: Boolean(status?.available && status.connected && status.state === "active"),
    needsReauth: Boolean(status?.available && status.connected && status.state === "needs_reauth"),
    phase: store.phase,
    refresh,
  };
}

/** Drops cached account App status on sign-out or account change, and re-reads for mounted views. */
registerAccountOwnedCache("githubAccountApp", () => {
  stopPolling();
  store.generation += 1;
  store.status = null;
  store.loaded = false;
  store.loadedAt = 0;
  store.inFlight = null;
  store.phase = { kind: "idle" };
  emit();
  if (store.listeners.size > 0 && accountAppApi()) {
    void refreshGithubAccountApp();
  }
});

/** Drops module-level state so one test cannot leak into the next. */
export function resetGithubAccountAppForTests(): void {
  stopPolling();
  store.generation += 1;
  store.status = null;
  store.loaded = false;
  store.loadedAt = 0;
  store.inFlight = null;
  store.phase = { kind: "idle" };
  store.listeners.clear();
}

/** Why a GitHub sign-in that failed didn't finish, and what to do next. */
export function githubSignInFailureDetail(phase: Extract<GithubAccountAppSignInPhase, { kind: "failed" }>): string {
  return phase.reason === "denied"
    ? "The sign-in was cancelled on GitHub, so nothing changed. Connect again to try once more."
    : phase.reason === "refused"
      ? "GitHub didn't finish the sign-in, so nothing changed. Connect again to try once more."
    : phase.reason === "expired"
      ? "The sign-in link ran out before it was finished. Connect again to start a new one."
      : phase.reason === "rate_limited"
        ? "Too many sign-ins in a short time. Wait a few minutes, then connect again."
        : phase.reason === "signed_out"
          ? `Sign in to your ${BRAND.NAME} account first.`
          : phase.reason === "unsupported"
            ? `Your ${BRAND.NAME} account can't hold a GitHub sign-in yet.`
            : phase.message ?? `${BRAND.NAME} couldn't start the GitHub sign-in. Check your connection and try again.`;
}
