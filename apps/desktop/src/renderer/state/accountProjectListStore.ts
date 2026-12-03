/**
 * The account's project list as the client last published it, and this
 * computer's account machine key. A leaf module (React and shared code only):
 * `useRepositoryCopies` re-exports it, and state modules that the copies code
 * itself imports (the Work union, DAEX Cloud saved chats) read it from here, so
 * no import cycle runs back through them.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import type { AccountProjectView } from "../../shared/accountProject";
import { sameRepository } from "../../shared/repositoryAliases";
import { captureError } from "../../shared/sentry/capture";

// ── The account project list (injected) ────────────────────────────────────

export type AccountProjectListState = {
  /** `unknown` until something publishes; `signed_out` when there is no account. */
  state: "unknown" | "signed_out" | "ready";
  /** Live projects (removed and merged rows left out), with their copies on every machine. */
  projects: readonly AccountProjectView[];
  /** Machine names by account machine key, for copies on machines with no saved connection. */
  machineNames?: Readonly<Record<string, string>>;
};

const UNKNOWN_LIST: AccountProjectListState = { state: "unknown", projects: [] };
let accountProjectList: AccountProjectListState = UNKNOWN_LIST;
const accountProjectListListeners = new Set<() => void>();

/**
 * Replaces the account's project list that every copies hook reads. The
 * client's account list (and its offline cache) calls this; pass null to clear
 * it (sign-out, account switch).
 */
export function publishAccountProjectList(next: AccountProjectListState | null): void {
  accountProjectList = next ?? UNKNOWN_LIST;
  for (const listener of accountProjectListListeners) listener();
}

/** Calls `listener` whenever the list is published again. Returns the unsubscribe. */
export function subscribeAccountProjectList(listener: () => void): () => void {
  accountProjectListListeners.add(listener);
  return () => accountProjectListListeners.delete(listener);
}

/** The account's project list now, for a callback that must not re-render on its changes. */
export const readAccountProjectList = (): AccountProjectListState => accountProjectList;

/**
 * `sameRepository` with the account's list as last published (exact match
 * while there is none: signed out, not read yet). A component that must
 * follow list changes reads `useAccountProjectList` and passes its projects.
 */
export function sameRepositoryNow(left: string | null | undefined, right: string | null | undefined): boolean {
  return sameRepository(left, right, accountProjectList.state === "ready" ? accountProjectList.projects : null);
}

/** The account's project list as last published. */
export function useAccountProjectList(): AccountProjectListState {
  return useSyncExternalStore(subscribeAccountProjectList, readAccountProjectList, readAccountProjectList);
}

// ── This computer's account machine key ─────────────────────────────────────

let thisMachineKeyCache: string | null = null;
let thisMachineKeyRead: Promise<string | null> | null = null;

export function readThisMachineKey(): Promise<string | null> {
  if (thisMachineKeyCache) return Promise.resolve(thisMachineKeyCache);
  thisMachineKeyRead ??= Promise.resolve(window.ade?.account?.getLocalMachineIdentity?.())
    .then((identity) => {
      thisMachineKeyCache = identity?.machineKey?.trim() || null;
      return thisMachineKeyCache;
    })
    .catch((error: unknown) => {
      // Without the key, this computer's account copies read as another
      // computer's until the next read; say so instead of hiding it.
      captureError(error, { fingerprint: ["repository-copies", "machine-identity-read"], level: "warning", handled: true });
      return null;
    })
    .finally(() => { thisMachineKeyRead = null; });
  return thisMachineKeyRead;
}

/**
 * This computer's account machine key while `enabled`: read once per app
 * session (`readThisMachineKey`), so a surface that mounts again starts with
 * it and does not render twice. Null in the hosted web client.
 */
export function useThisMachineKey(enabled: boolean): string | null {
  const [machineKey, setMachineKey] = useState<string | null>(thisMachineKeyCache);
  useEffect(() => {
    if (!enabled) return undefined;
    // Another reader can fill the cache before this hook is enabled.
    if (thisMachineKeyCache) {
      setMachineKey(thisMachineKeyCache);
      return undefined;
    }
    let cancelled = false;
    void readThisMachineKey().then((key) => {
      if (!cancelled && key) setMachineKey(key);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  return machineKey;
}

/** This computer's account machine key if a read already found it, else null. */
export function thisMachineKeyNow(): string | null {
  return thisMachineKeyCache;
}
