import type { GitHubAppInstallationStatus, OpenProjectBinding } from "../../shared/types";
import { cacheScopeKey } from "./tabBindingKey";

/**
 * Lightweight broadcast for fresh GitHub App installation status reads so
 * Settings (`GitHubAppInstallPanel`) and app-shell banners (`IntegrationBanners`)
 * stay in lockstep on the same machine copy without duplicating network calls.
 */
type Listener = (status: GitHubAppInstallationStatus) => void;

const UNPINNED_KEY = "\u0000unpinned";
const listenersByScope = new Map<string, Set<Listener>>();

function scopeKey(pin: OpenProjectBinding | null | undefined): string {
  return cacheScopeKey(pin) ?? UNPINNED_KEY;
}

export function publishGithubAppInstallationStatus(
  pin: OpenProjectBinding | null | undefined,
  status: GitHubAppInstallationStatus,
): void {
  const listeners = listenersByScope.get(scopeKey(pin));
  if (!listeners || listeners.size === 0) return;
  for (const listener of [...listeners]) {
    listener(status);
  }
}

export function subscribeGithubAppInstallationStatus(
  pin: OpenProjectBinding | null | undefined,
  listener: Listener,
): () => void {
  const key = scopeKey(pin);
  let set = listenersByScope.get(key);
  if (!set) {
    set = new Set();
    listenersByScope.set(key, set);
  }
  set.add(listener);
  return () => {
    const current = listenersByScope.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) listenersByScope.delete(key);
  };
}

export function resetGithubAppInstallationSyncForTests(): void {
  listenersByScope.clear();
}
