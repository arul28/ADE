import fs from "node:fs";
import path from "node:path";

import type { MachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";

export const MACHINE_TRUST_RESET_MARKER = ".machine-trust-reset-v1";
export const MACHINE_TRUST_RESET_PENDING_MARKER = ".machine-trust-reset-v1.pending";

const RESET_SECRET_FILES = [
  "remote-machines.json",
  "desktop-paired-machines.json",
  "sync-paired-devices.json",
  "sync-paired-devices.json.runtime-host-grants",
] as const;

export type MachineTrustResetResult = {
  didRun: boolean;
  restartRequired: boolean;
  markerPath: string;
  pendingMarkerPath: string;
  removedFiles: string[];
};

/**
 * One-time reset for the pre-account machine trust model (v1.2.28, 2026-07).
 * This intentionally names only connection grants; account sessions, machine
 * identity, pairing PINs, project state, and the user's SSH files are outside
 * this boundary.
 *
 * Only a home an older desktop app used can hold pre-account grants. The CLI
 * never runs this reset or writes its marker, so a home the CLI set up (a
 * server with `install.sh`, then `daex connect`) reached its first desktop
 * launch with no marker, and that launch erased every pairing its brain had
 * made under the account (the person's other computers, the phone) and
 * restarted the brain: their connections broke until each was paired again.
 * Such a home is marked done with its grants kept, and nothing restarts.
 */
export function runMachineTrustResetMigration(
  layout: Pick<MachineAdeLayout, "adeDir" | "secretsDir">,
  options: {
    /**
     * A desktop app finished a launch on this home before (its state
     * migration marker was there) or this desktop has its own saved projects.
     * False for a home only the CLI has used.
     */
    desktopUsedHomeBefore: boolean;
  },
): MachineTrustResetResult {
  const markerPath = path.join(layout.adeDir, MACHINE_TRUST_RESET_MARKER);
  const pendingMarkerPath = path.join(layout.adeDir, MACHINE_TRUST_RESET_PENDING_MARKER);
  if (fs.existsSync(markerPath)) {
    return {
      didRun: false,
      restartRequired: false,
      markerPath,
      pendingMarkerPath,
      removedFiles: [],
    };
  }

  // The files were already cleared, but the background service restart did
  // not finish (or ADE exited before it could be confirmed). Keep retrying the
  // restart without repeatedly erasing pairings the user may have created in
  // the meantime.
  if (fs.existsSync(pendingMarkerPath)) {
    return {
      didRun: false,
      restartRequired: true,
      markerPath,
      pendingMarkerPath,
      removedFiles: [],
    };
  }

  const removedFiles: string[] = [];
  // A home only the CLI has used holds grants of the current model: keep them.
  if (options.desktopUsedHomeBefore) {
    for (const fileName of RESET_SECRET_FILES) {
      const filePath = path.join(layout.secretsDir, fileName);
      if (!fs.existsSync(filePath)) continue;
      fs.rmSync(filePath, { force: true });
      removedFiles.push(fileName);
    }
  }

  fs.mkdirSync(layout.adeDir, { recursive: true, mode: 0o700 });
  // Nothing was removed, so no brain can hold an old grant (a fresh install,
  // a home that never paired, or a home only the CLI has used). The reset is
  // done now: a forced restart would only interrupt a brain that is starting
  // (or the CLI's brain serving the person's other computers), and the window
  // would then show the "background service restarted" banner after launch.
  if (removedFiles.length === 0) {
    fs.writeFileSync(markerPath, `${new Date().toISOString()}\n`, { encoding: "utf8", mode: 0o600 });
    return {
      didRun: true,
      restartRequired: false,
      markerPath,
      pendingMarkerPath,
      removedFiles,
    };
  }
  fs.writeFileSync(pendingMarkerPath, `${new Date().toISOString()}\n`, {
    encoding: "utf8",
    mode: 0o600,
    flag: "wx",
  });
  return {
    didRun: true,
    restartRequired: true,
    markerPath,
    pendingMarkerPath,
    removedFiles,
  };
}

/**
 * Commit the reset only after the forced service restart reports success.
 * Renaming the pending marker makes the transition atomic; if ADE crashes
 * before this point, the next launch retries the restart.
 */
export function markMachineTrustResetComplete(
  layout: Pick<MachineAdeLayout, "adeDir">,
): void {
  const markerPath = path.join(layout.adeDir, MACHINE_TRUST_RESET_MARKER);
  const pendingMarkerPath = path.join(layout.adeDir, MACHINE_TRUST_RESET_PENDING_MARKER);
  if (fs.existsSync(markerPath)) {
    fs.rmSync(pendingMarkerPath, { force: true });
    return;
  }
  if (!fs.existsSync(pendingMarkerPath)) return;
  fs.renameSync(pendingMarkerPath, markerPath);
}
