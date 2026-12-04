import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildUniversalSwiftProduct, exitIfCachedHelper } from "./native-helper-cache.mjs";

/**
 * Build the macOS notch helper (docs/plans/daex-notch.md): the black shape the
 * quick prompt drops out of on a Mac with a notch. macOS only; elsewhere there
 * is no notch and nothing to build.
 */

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(scriptDir, "..");
const packageRoot = path.join(desktopRoot, "native", "ADENotchHelper");
const outputPath = path.join(desktopRoot, "resources", "native", "ade-notch-helper");

exitIfCachedHelper(outputPath);

if (process.platform !== "darwin") {
  console.log("[notch-helper] Skipping the notch helper build outside macOS.");
  process.exit(0);
}

if (process.env.ADE_SKIP_NOTCH_HELPER_BUILD === "1") {
  console.log("[notch-helper] Skipping the notch helper build (ADE_SKIP_NOTCH_HELPER_BUILD=1).");
  process.exit(0);
}

buildUniversalSwiftProduct({
  packageRoot,
  product: "ade-notch-helper",
  outputPath,
  archsEnv: "ADE_NOTCH_HELPER_ARCHS",
  tag: "notch-helper",
  // The package's `platforms:` (Observation and SwiftUI's spring API).
  macosVersion: "14.0",
});
