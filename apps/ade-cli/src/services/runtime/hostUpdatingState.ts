import { machineUpdateDisconnectMaskMs } from "../../../../desktop/src/shared/machineUpdating";
import type { SyncHostUpdating } from "../../../../desktop/src/shared/types/sync";

/**
 * "This brain is stopping to install an update", held for the one process
 * that is about to stop.
 *
 * Set by `machine.reportUpdateTransition` (the desktop app right before its
 * installer runs, or `daex brain update` right before it stops the service),
 * read by the sync host (`hello_ok.hostHealth.updating` and a `host_health`
 * push to every device) and by the account publisher (`updateState:
 * "installing"`). A new brain starts with nothing here, so the first thing it
 * says anywhere is "not updating".
 *
 * Fails closed: the read expires after the platform's limit
 * (`machineUpdateDisconnectMaskMs`), so an install that aborted without
 * saying so never keeps a machine reading as "updating".
 */

const MAX_TARGET_VERSION_CHARS = 64;

type HostUpdatingRecord = { targetVersion: string | null; startedAtMs: number };

let current: HostUpdatingRecord | null = null;
const listeners = new Set<() => void>();

function cleanTargetVersion(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= MAX_TARGET_VERSION_CHARS ? trimmed : null;
}

function notify(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // A listener's failure must never stop the install or the other listeners.
    }
  }
}

/** Starts (or, with null, ends) this brain's update announcement. Tells every listener. */
export function setHostUpdatingState(
  next: { targetVersion: string | null } | null,
  nowMs: number = Date.now(),
): void {
  if (next == null) {
    if (current == null) return;
    current = null;
    notify();
    return;
  }
  current = { targetVersion: cleanTargetVersion(next.targetVersion), startedAtMs: nowMs };
  notify();
}

/** What every device and the directory are told, or null when no install is under way. */
export function readHostUpdatingState(nowMs: number = Date.now()): SyncHostUpdating | null {
  if (!current) return null;
  const startedAgoMs = Math.max(0, nowMs - current.startedAtMs);
  if (startedAgoMs >= machineUpdateDisconnectMaskMs(process.platform)) {
    // Expired without a stop: the install did not happen. No notify here (a
    // read must stay a read); the next push or heartbeat already says null.
    current = null;
    return null;
  }
  return {
    targetVersion: current.targetVersion,
    startedAgoMs,
    platform: process.platform,
  };
}

export function onHostUpdatingChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
