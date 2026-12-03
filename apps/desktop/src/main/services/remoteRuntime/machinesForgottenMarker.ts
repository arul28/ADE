import fs from "node:fs";
import path from "node:path";
import { resolveMachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { writeFileAtomic } from "../state/durableFile";

/**
 * When a real sign-out last forgot every saved machine on this computer.
 *
 * The brain and the desktop share the saved-machine files, but the desktop's
 * recent projects live in its own state. A sign-out the brain handles while
 * the desktop is closed (`daex logout`, the account removing this computer)
 * leaves those recents behind; the desktop reads this on launch and drops its
 * remote recents when a sign-out happened since it last did.
 */
const MARKER_FILE = "machines-forgotten-at.json";

function markerPath(secretsDir?: string): string {
  return path.join(secretsDir ?? resolveMachineAdeLayout().secretsDir, MARKER_FILE);
}

/** Best effort: a marker that cannot be written only leaves stale recents. */
export function recordMachinesForgotten(nowMs = Date.now(), secretsDir?: string): void {
  try {
    const file = markerPath(secretsDir);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileAtomic(file, `${JSON.stringify({ forgottenAt: nowMs })}\n`, { mode: 0o600, renameOnly: true });
  } catch {
    // Non-fatal.
  }
}

export function readMachinesForgottenAt(secretsDir?: string): number | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(markerPath(secretsDir), "utf8")) as { forgottenAt?: unknown };
    return typeof parsed.forgottenAt === "number" && Number.isFinite(parsed.forgottenAt) ? parsed.forgottenAt : null;
  } catch {
    return null;
  }
}
