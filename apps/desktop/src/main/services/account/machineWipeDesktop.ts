import fs from "node:fs";
import path from "node:path";
import { MACHINE_WIPE_MARKER_FILE, type MachineWipeMarker } from "../../../shared/machineWipe";
import { writeTextAtomic } from "../shared/utils";

/**
 * The desktop app's half of "Sign out and wipe" on THIS computer.
 *
 * The brain runs the wipe (`apps/ade-cli/src/services/account/machineWipe.ts`)
 * and leaves `machine-wiped.json` in the DAEX home. What it cannot reach is the
 * app's own window data: local storage and caches of the account's screens,
 * and the in-app browser's cookies (the sites the person signed in to). This
 * clears those, notes it in the marker, and relaunches the app signed out.
 *
 * Event driven: one `fs.watch` on the home folder (no timer), plus one read
 * at start for a wipe that ran while the app was closed.
 *
 * Done is recorded only when every clear worked and the marker says so; a
 * failure leaves it unfinished for the next launch, and the app relaunches
 * only after a successful write, so a file it cannot write never loops it.
 * One attempt per launch.
 */
export function startMachineWipeWatch(args: {
  adeHome: string;
  clearWindowData: () => Promise<void>;
  relaunch: () => void;
  logger: { info(event: string, meta?: Record<string, unknown>): void; warn(event: string, meta?: Record<string, unknown>): void };
}): () => void {
  const markerPath = path.join(args.adeHome, MACHINE_WIPE_MARKER_FILE);
  let handling = false;
  let attempted = false;
  let disposed = false;

  const readMarker = (): MachineWipeMarker | null => {
    try {
      const parsed = JSON.parse(fs.readFileSync(markerPath, "utf8")) as MachineWipeMarker;
      return parsed?.version === 1 ? parsed : null;
    } catch {
      return null;
    }
  };

  const handle = async (): Promise<void> => {
    if (handling || attempted || disposed) return;
    const marker = readMarker();
    if (!marker || marker.desktopCleared) return;
    handling = true;
    attempted = true;
    args.logger.warn("desktop.machine_wipe_clearing", { wipedAt: marker.wipedAt });
    try {
      await args.clearWindowData();
    } catch (error) {
      // Left unfinished: the next launch clears again.
      args.logger.warn("desktop.machine_wipe_clear_failed", { error: error instanceof Error ? error.message : String(error) });
      handling = false;
      return;
    }
    // Re-read: the brain may have rewritten the marker (its receipt) meanwhile.
    const latest = readMarker() ?? marker;
    try {
      writeTextAtomic(markerPath, `${JSON.stringify({ ...latest, desktopCleared: true }, null, 2)}\n`, { mode: 0o600 });
    } catch (error) {
      // Cleared, but unrecorded: relaunching would clear and relaunch forever.
      args.logger.warn("desktop.machine_wipe_marker_write_failed", { error: error instanceof Error ? error.message : String(error) });
      handling = false;
      return;
    }
    handling = false;
    if (!disposed) args.relaunch();
  };

  void handle();
  let watcher: fs.FSWatcher | null = null;
  try {
    watcher = fs.watch(args.adeHome, { persistent: false }, (_event, filename) => {
      if (String(filename ?? "") === MACHINE_WIPE_MARKER_FILE) void handle();
    });
    watcher.on("error", () => undefined);
  } catch {
    // No home folder yet: nothing has been wiped. The start read covers the next launch.
  }
  return () => {
    disposed = true;
    watcher?.close();
  };
}
