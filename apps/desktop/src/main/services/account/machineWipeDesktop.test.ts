import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startMachineWipeWatch } from "./machineWipeDesktop";

/**
 * The desktop app's half of a wipe. Two processes share the DAEX home: the
 * brain alone writes the wipe marker, the app alone writes its own record.
 * If the app rewrote the marker it could put back state the brain had moved
 * on from (`finalSweepDone`), and a later start would sweep again.
 */

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const quiet = { info: () => {}, warn: () => {} };

function home(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "daex-wipe-desktop-"));
  roots.push(root);
  return root;
}

describe("startMachineWipeWatch", () => {
  it("records its one attempt in its own file and never writes the brain's marker", async () => {
    const adeHome = home();
    const markerPath = path.join(adeHome, "machine-wiped.json");
    const brainMarker = `${JSON.stringify({ version: 2, nonce: "n0nce", wipedAt: 1, finalSweepDone: false })}\n`;
    fs.writeFileSync(markerPath, brainMarker);
    const brainSaved = `${JSON.stringify({ version: 2, nonce: "n0nce", wipedAt: 1, finalSweepDone: true })}\n`;
    let clears = 0;
    let relaunched!: () => void;
    const relaunch = new Promise<void>((resolve) => { relaunched = resolve; });
    const stop = startMachineWipeWatch({
      adeHome,
      logger: quiet,
      clearWindowData: async () => {
        clears += 1;
        // The brain saves its progress while the app is clearing.
        fs.writeFileSync(markerPath, brainSaved);
      },
      relaunch: () => relaunched(),
    });
    try {
      await Promise.race([relaunch, new Promise((_, reject) => setTimeout(() => reject(new Error("no relaunch")), 10_000))]);
    } finally {
      stop();
    }
    expect(clears).toBe(1);
    // Byte for byte what the brain last wrote: the app never writes this file.
    expect(fs.readFileSync(markerPath, "utf8")).toBe(brainSaved);
    expect(JSON.parse(fs.readFileSync(path.join(adeHome, "machine-wiped-desktop.json"), "utf8"))).toEqual({ version: 1, nonce: "n0nce", cleared: true });

    // A later launch for the same wipe does not clear again (the person may have signed back in).
    let laterClears = 0;
    const stopLater = startMachineWipeWatch({ adeHome, logger: quiet, clearWindowData: async () => { laterClears += 1; }, relaunch: () => {} });
    stopLater();
    expect(laterClears).toBe(0);
  });
});
