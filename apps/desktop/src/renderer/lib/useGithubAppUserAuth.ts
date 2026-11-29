import { useCallback, useEffect, useState } from "react";
import type { GitHubAppUserAuthStatus, OpenProjectBinding } from "../../shared/types";
import { cacheScopeKey } from "./tabBindingKey";
import { isAccountOwnedCopyKey, registerAccountOwnedCache } from "../state/accountOwnedCaches";

/**
 * The ADE GitHub App account status, shared by every surface that renders it.
 *
 * There is exactly one such credential per machine, and two surfaces show it:
 * the install panel, where it is authorized and disconnected, and the Settings
 * connection ladder right above it. With a fetch and a piece of state per
 * component, disconnecting in the panel left the ladder badge reporting an
 * authorization that had just been removed one card away.
 *
 * Module-level state rather than context: the two consumers are not siblings
 * under a common provider, and the panel is also mounted on its own during
 * onboarding.
 */
type MachineAuthState = {
  cachedStatus: GitHubAppUserAuthStatus | null;
  inFlight: Promise<GitHubAppUserAuthStatus | null> | null;
  /**
   * Only the newest-started read may publish.
   *
   * A forced read runs BESIDE the older one it exists to replace, and completion
   * order is not guaranteed. Without this, the older read settles last and
   * publishes the state from before the action — the exact staleness `force` was
   * added to avoid.
   */
  readSeq: number;
  /** Zero until the first status lands, which is not the same as "no token". */
  publishedSeq: number;
  /**
   * The last read dropped by an account change: no read numbered at or below
   * it may publish, so an answer read for the previous account never lands.
   */
  droppedSeq: number;
  /** The machine this slot reads, for the read again after an account change. */
  pin: OpenProjectBinding | null;
  /** `loaded` false: the slot has no answer (yet, or any more), so show loading. */
  listeners: Set<(status: GitHubAppUserAuthStatus | null, loaded: boolean) => void>;
};

/**
 * One state per machine: each machine has its own credential, and Settings
 * shows a page per machine, so one machine's status never shows on another's
 * page. Unpinned callers share the key of the copy the tab is bound to now.
 */
const UNPINNED_KEY = "\u0000unpinned";
const machines = new Map<string, MachineAuthState>();

function machineKey(pin: OpenProjectBinding | null | undefined): string {
  return cacheScopeKey(pin) ?? UNPINNED_KEY;
}

/** The copy a slot key names: the key itself, or none for the unpinned slot with no tab copy. */
function copyKeyOf(slotKey: string): string | null {
  return slotKey === UNPINNED_KEY ? null : slotKey;
}

function machineState(key: string): MachineAuthState {
  let state = machines.get(key);
  if (!state) {
    state = {
      cachedStatus: null,
      inFlight: null,
      readSeq: 0,
      publishedSeq: 0,
      droppedSeq: 0,
      pin: null,
      listeners: new Set(),
    };
    machines.set(key, state);
  }
  return state;
}

function publish(state: MachineAuthState, status: GitHubAppUserAuthStatus | null, seq: number): void {
  if (seq < state.publishedSeq || seq <= state.droppedSeq) return;
  state.publishedSeq = seq;
  state.cachedStatus = status;
  for (const listener of state.listeners) listener(status, true);
}

/**
 * A failed read is not kept. A machine that has never answered stays unread, so
 * the pages on screen stop waiting but the next page that mounts asks again
 * instead of showing a briefly unreachable machine as signed out. A machine
 * that has answered keeps its last status.
 */
function publishFailedRead(state: MachineAuthState, seq: number): void {
  if (state.publishedSeq > 0 || seq <= state.droppedSeq) return;
  for (const listener of state.listeners) listener(null, true);
}

export type RefreshGithubAppUserAuthOptions = {
  /**
   * Starts a new read even when one is already running.
   *
   * The shared read is deduped, and a caller that reads AFTER an action it just
   * performed needs the read to have started after it. Joining a read that was
   * already in flight answers with the state from before the action — which is
   * how a panel that re-reads the account right after the installation check
   * kept showing the credential the check had just replaced.
   */
  force?: boolean;
  /** The machine to read. Absent or null reads through the tab's own binding. */
  pin?: OpenProjectBinding | null;
};

/** Re-reads the status from the machine's host and tells every consumer of it. */
export function refreshGithubAppUserAuth(
  options: RefreshGithubAppUserAuthOptions = {},
): Promise<GitHubAppUserAuthStatus | null> {
  const pin = options.pin ?? null;
  const state = machineState(machineKey(pin));
  state.pin = pin;
  if (state.inFlight && !options.force) return state.inFlight;
  const seq = ++state.readSeq;
  const read = window.ade?.github?.getAppUserAuthStatus;
  if (!read) {
    publish(state, null, seq);
    return Promise.resolve(null);
  }
  const pending: Promise<GitHubAppUserAuthStatus | null> = read(pin)
    .then(
      (status) => {
        publish(state, status ?? null, seq);
        return status ?? null;
      },
      () => {
        publishFailedRead(state, seq);
        return null;
      },
    )
    .finally(() => {
      // Only this read may clear the slot: a forced read runs beside an earlier
      // one, and whichever finishes first must not orphan the other.
      if (state.inFlight === pending) state.inFlight = null;
    });
  state.inFlight = pending;
  return pending;
}

/** Drops every machine's status so one test cannot leak into the next. */
export function resetGithubAppUserAuthForTests(): void {
  machines.clear();
}

export type UseGithubAppUserAuthResult = {
  appAuth: GitHubAppUserAuthStatus | null;
  /** False until the first read lands, which is not the same as "no token". */
  loaded: boolean;
  refresh: (
    options?: RefreshGithubAppUserAuthOptions,
  ) => Promise<GitHubAppUserAuthStatus | null>;
  /** Publishes a status an action already returned, without a second read. */
  set: (status: GitHubAppUserAuthStatus | null) => void;
};

export function useGithubAppUserAuth(pin: OpenProjectBinding | null = null): UseGithubAppUserAuthResult {
  const key = machineKey(pin);
  const [appAuth, setAppAuth] = useState<GitHubAppUserAuthStatus | null>(() => machineState(key).cachedStatus);
  const [loaded, setLoaded] = useState<boolean>(() => machineState(key).publishedSeq > 0);

  useEffect(() => {
    const state = machineState(key);
    const listener = (status: GitHubAppUserAuthStatus | null, statusLoaded: boolean): void => {
      setAppAuth(status);
      setLoaded(statusLoaded);
    };
    state.listeners.add(listener);
    if (state.publishedSeq === 0) {
      // Another machine's answer must not stay on screen while this one loads.
      setAppAuth(null);
      setLoaded(false);
      void refreshGithubAppUserAuth({ pin });
    } else {
      listener(state.cachedStatus, true);
    }
    return () => {
      state.listeners.delete(listener);
    };
  }, [key, pin]);

  // A new identity when the machine changes, so a caller that loads on
  // `refresh` reloads with the page's machine. Settings pins keep their
  // identity while their key is unchanged.
  const refresh = useCallback(
    (options: RefreshGithubAppUserAuthOptions = {}) =>
      refreshGithubAppUserAuth({ ...options, pin }),
    [pin],
  );

  const set = useCallback((status: GitHubAppUserAuthStatus | null) => {
    // Claims a sequence of its own: an action's result is newer than every read
    // that started before it, so a read still in flight must not overwrite it.
    const state = machineState(key);
    publish(state, status, ++state.readSeq);
  }, [key]);

  return { appAuth, loaded, refresh, set };
}

/**
 * A sign-out or another account: each other machine's status is forgotten in
 * place (its pages keep listening). A dropped slot is unread, not answered:
 * its pages show loading, a page that mounts later reads, and a read started
 * before the change cannot publish (`droppedSeq`). A slot a page still shows
 * reads again at once, under the new account.
 */
registerAccountOwnedCache("githubAppUserAuth", () => {
  const readAgain: Array<OpenProjectBinding | null> = [];
  for (const [key, state] of machines) {
    if (!isAccountOwnedCopyKey(copyKeyOf(key))) continue;
    state.readSeq += 1;
    state.droppedSeq = state.readSeq;
    state.publishedSeq = 0;
    state.cachedStatus = null;
    state.inFlight = null;
    for (const listener of state.listeners) listener(null, false);
    if (state.listeners.size > 0) readAgain.push(state.pin);
  }
  // After the loop: a read can add a slot to the map being walked.
  for (const pin of readAgain) void refreshGithubAppUserAuth({ pin });
});
