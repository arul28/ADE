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
    // Best effort: finding a feature never fails the action that found it.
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
 * one). A write the store refuses (signed out) is simply tried again the next
 * time.
 */
export function createFeatureFoundRecorder(args: {
  store: SettingsStore;
  getDeviceId: () => string | null;
  /** Told after a new find was filed, so open windows can read it now rather than at the next pull. */
  onFound?: (id: FoundFeatureId) => void;
  now?: () => number;
}): FoundSink {
  const now = args.now ?? Date.now;
  return (id) => {
    const key = foundFeaturesKey("machine", args.getDeviceId());
    if (!key) return;
    const at = now();
    const found = readFoundFeatures(args.store.get(ACCOUNT_SCOPE_ALL, key), at);
    if (found[id] !== undefined) return;
    if (joinFoundFeatures(args.store.list(ACCOUNT_SCOPE_ALL), at)[id] !== undefined) return;
    const value: FoundFeaturesRecord = { v: 1, found: { ...found, [id]: at } };
    if (args.store.set(ACCOUNT_SCOPE_ALL, key, value)) args.onFound?.(id);
  };
}
