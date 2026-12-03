import fs from "node:fs";
import path from "node:path";
import {
  MACHINE_WIPE_DESKTOP_FILE,
  MACHINE_WIPE_MARKER_FILE,
  readMachineWipeDesktopRecord,
  type MachineWipeDesktopRecord,
  type MachineWipeMarker,
} from "../../../shared/machineWipe";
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
 * One attempt, ever, per wipe: a later launch may come after the person
 * signed back in, and clearing then would remove their new sign-ins. The
 * attempt and whether it cleared everything are recorded in the marker (a
 * failure is reported with the receipt). The app relaunches only after that
 * record is written, so a file it cannot write never loops it.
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
      return parsed?.version === 2 ? parsed : null;
    } catch {
      return null;
    }
  };

  const handle = async (): Promise<void> => {
    if (handling || attempted || disposed) return;
    const marker = readMarker();
    if (!marker || readMachineWipeDesktopRecord(args.adeHome, marker.nonce, (file) => fs.readFileSync(file, "utf8"))) return;
    handling = true;
    attempted = true;
    args.logger.warn("desktop.machine_wipe_clearing", { wipedAt: marker.wipedAt });
    let cleared = true;
    try {
      await args.clearWindowData();
    } catch (error) {
      // Reported with the receipt; never tried again.
      cleared = false;
      args.logger.warn("desktop.machine_wipe_clear_failed", { error: error instanceof Error ? error.message : String(error) });
    }
    // Its own file: the brain's marker is never written here, so its progress
    // (`finalSweepDone`) can never be overwritten by this one.
    const record: MachineWipeDesktopRecord = { version: 1, nonce: marker.nonce, cleared };
    try {
      writeTextAtomic(path.join(args.adeHome, MACHINE_WIPE_DESKTOP_FILE), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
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
