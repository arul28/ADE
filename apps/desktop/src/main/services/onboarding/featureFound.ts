import { ACCOUNT_SCOPE_ALL } from "../../../shared/accountSettingsScope";
import {
  foundFeaturesKey,
  joinFoundFeatures,
  readFoundFeatures,
  type FoundFeatureId,
  type FoundFeaturesRecord,
} from "../../../shared/foundFeatures";

/**
 * "This feature just did its job": the brain side of found features
 * (`shared/foundFeatures.ts`). Services call `markFeatureFound` at the moment
 * an action succeeds; the brain registers the recorder that files it on the
 * account under this machine's own key. With no recorder registered (a test,
 * a brain with no account store) a call does nothing, and a call never throws
 * into the action that made it.
 *
 * It runs where the action runs, the lane's or chat's machine, so a feature
 * used from the phone, ADE Web or the `daex` CLI counts the same as one used
 * from this window.
 */

type FoundSink = (id: FoundFeatureId) => void;

/**
 * The recorders brains on this process installed, newest last. Each project a
 * brain serves installs one over the same machine store; a project torn down
 * removes only its own, so the others keep recording.
 */
const sinks: FoundSink[] = [];

export function markFeatureFound(id: FoundFeatureId): void {
  const sink = sinks.at(-1);
  if (!sink) return;
  try {
    sink(id);
  } catch {
    // Never fails the action that found it. The recorder logs its own
    // failures; this only guards a sink that does not.
  }
}

/** Installs a recorder; the returned function removes that one again. */
export function addFeatureFoundSink(next: FoundSink): () => void {
  sinks.push(next);
  return () => {
    const index = sinks.lastIndexOf(next);
    if (index >= 0) sinks.splice(index, 1);
  };
}

type SettingsStore = {
  get(scope: string, key: string): unknown;
  set(scope: string, key: string, value: unknown): boolean;
  list(scope?: string): Array<{ key: string; value: unknown }>;
};

/**
 * Files a found feature under `features.found.m-<device id>`. Only this
 * machine writes that key, so a read-modify-write here cannot drop another
 * machine's finds. Already found, here or on any machine the store has heard
 * from: nothing is written, so a machine only gets a key once it finds
 * something new (every DAEX Cloud lane is its own machine; most never need
 * one).
 *
 * Signed out (local-only, or after a sign-out) it does nothing at all: the
 * store would only refuse the write. Ids already settled for the signed-in
 * account are remembered, so a feature used all day costs one Set lookup.
 */
export function createFeatureFoundRecorder(args: {
  store: SettingsStore;
  getDeviceId: () => string | null;
  /** The signed-in account, or null when signed out. */
  getAccountUserId: () => string | null;
  /** Told after a new find was filed, so open windows can read it now rather than at the next pull. */
  onFound?: (id: FoundFeatureId) => void;
  logger?: { warn: (event: string, fields?: Record<string, unknown>) => void };
  now?: () => number;
}): FoundSink {
  const now = args.now ?? Date.now;
  let account: string | null = null;
  let deviceId: string | null = null;
  /** Ids found for `account` (filed here or seen from another machine). */
  const settled = new Set<FoundFeatureId>();
  let warned = false;
  return (id) => {
    try {
      const userId = args.getAccountUserId();
      if (!userId) return;
      if (userId !== account) {
        account = userId;
        deviceId = null;
        settled.clear();
      }
      if (settled.has(id)) return;
      deviceId ??= args.getDeviceId();
      const key = foundFeaturesKey("machine", deviceId);
      if (!key) return;
      const at = now();
      if (joinFoundFeatures(args.store.list(ACCOUNT_SCOPE_ALL), at)[id] !== undefined) {
        settled.add(id);
        return;
      }
      const found = readFoundFeatures(args.store.get(ACCOUNT_SCOPE_ALL, key), at);
      const value: FoundFeaturesRecord = { v: 1, found: { ...found, [id]: at } };
      if (!args.store.set(ACCOUNT_SCOPE_ALL, key, value)) return;
      settled.add(id);
      args.onFound?.(id);
    } catch (error) {
      if (warned) return;
      warned = true;
      args.logger?.warn("feature_found.record_failed", { id, error: error instanceof Error ? error.message : String(error) });
    }
  };
}
