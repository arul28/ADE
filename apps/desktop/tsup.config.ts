import fs from "node:fs/promises";
import path from "node:path";
import { defineConfig } from "tsup";
import { assertPublicPostHogToken } from "../../scripts/posthog/publicPostHogToken";
import { asciiBundleSource } from "../../scripts/build/asciiBundleSource";
import { sharedNodeBuiltins } from "../../scripts/build/sharedNodeBuiltins";

const posthogProjectToken = process.env.ADE_POSTHOG_PROJECT_TOKEN?.trim() ?? "";
const devMainReadyMarker = process.env.ADE_DEV_MAIN_READY_MARKER?.trim() ?? "";
// Set by the release workflows (`.github/workflows/release-core.yml`); an Alpha
// package is a release of its own channel. A package built anywhere else is a
// development build to Sentry and PostHog (`main/sentry/releaseBuild.ts`).
const releaseBuild = process.env.ADE_RELEASE_BUILD === "1"
  || process.env.ADE_PACKAGE_CHANNEL?.trim().toLowerCase() === "alpha";
assertPublicPostHogToken(posthogProjectToken, "ADE_POSTHOG_PROJECT_TOKEN");
// V8 keeps every loaded script's source in the heap for the life of the
// process, so a minified bundle is about half the memory of a readable one.
// `keepNames` keeps function and class names in stack traces and in `.name`;
// release source maps still map each frame back to the source. The dev watch
// build stays readable (it has no source maps), and `ADE_BUILD_MINIFY=0` turns
// minify off for any build.
const minifyBundle = !devMainReadyMarker && process.env.ADE_BUILD_MINIFY !== "0";
// The in-process project runtime (tests and the ADE_ENABLE_DESKTOP_SYNC_HOST
// diagnostics host) stays in the dev watch build only, or with
// `ADE_BUILD_IN_PROCESS_RUNTIME=1`. Every other main hands projects to the
// brain, and dropping that graph makes main.cjs about 7 MB smaller.
const inProcessProjectRuntime = Boolean(devMainReadyMarker) || process.env.ADE_BUILD_IN_PROCESS_RUNTIME === "1";

export default defineConfig({
  entry: {
    "main/main": "src/main/main.ts",
    "main/cursorSdkWorker": "src/main/services/chat/cursorSdkWorker.ts",
    "main/droidSdkWorker": "src/main/services/chat/droidSdkWorker.ts",
    "main/copilotSdkWorker": "src/main/services/chat/copilotSdkWorker.ts",
    "main/piSdkWorker": "src/main/services/chat/piSdkWorker.ts",
    "main/ptyHostWorker": "src/main/services/pty/ptyHostWorker.ts",
    "main/usageLedgerWorker": "src/main/services/usage/usageLedgerWorkerEntry.ts",
    "main/providerInlineImageWorker": "src/main/services/chat/providerInlineImageWorkerEntry.ts",
    "main/loginImportReadWorker":
      "src/main/services/builtInBrowser/loginImport/loginImportReadWorkerEntry.ts",
    "main/messagesReadWorker": "src/main/services/messages/messagesReadWorkerEntry.ts",
    "main/onboardingDiscoveryWorker":
      "src/main/services/onboarding/onboardingDiscoveryWorkerEntry.ts",
    "main/packagedRuntimeSmoke": "src/main/packagedRuntimeSmoke.ts",
    "preload/preload": "src/preload/preload.ts",
    "preload/browserMedia": "src/preload/browserMedia.ts",
    "preload/startupRecovery": "src/preload/startupRecoveryPreload.ts",
    "preload/quickPrompt": "src/preload/quickPromptPreload.ts"
  },
  format: ["cjs"],
  platform: "node",
  target: "node18",
  // Electron provides the "electron" module at runtime; bundling the npm package breaks it.
  // node-pty is native and must be resolved at runtime for Electron.
  external: ["electron", "node-pty", "@cursor/sdk", "@factory/droid-sdk", "@microsoft/copilot-sdk"],
  // @opencode/client is ESM-only (no "require" export); force-inline it so
  // the CJS bundle doesn't emit a bare require() that Node/Electron can't resolve.
  // It is a devDependency, so neither it nor its `effect` dependency ships.
  // @muse-code/sdk is ESM-only and zero-dependency for the same reason: a
  // devDependency, force-inlined, never shipped as a package.
  // @sentry/*: the preload half runs in the sandboxed preload, which can only
  // require "electron", and main loads one file instead of a few hundred small
  // ones, which costs most of a second on Windows (Defender scans each).
  noExternal: [/^@opencode\/client(?:\/.*)?$/, /^@muse-code\/sdk(?:\/.*)?$/, /^@sentry\//],
  outDir: "dist",
  sourcemap: process.env.ADE_BUILD_SOURCEMAPS === "1",
  minify: minifyBundle,
  keepNames: minifyBundle,
  // Preserve Vite's dist/renderer output during main/preload watch rebuilds in dev.
  clean: ["dist/main", "dist/preload"],
  // The dev launcher must not infer build completion from main.cjs appearing:
  // tsup creates that file before every entry has finished. Signal only after
  // the complete build succeeds so Electron never starts against a partial
  // bundle, and use the same signal for safe watch-mode restarts.
  onSuccess: devMainReadyMarker
    ? async () => {
        await fs.mkdir(path.dirname(devMainReadyMarker), { recursive: true });
        await fs.writeFile(
          devMainReadyMarker,
          `${process.pid}:${Date.now()}:${Math.random()}\n`,
          "utf8",
        );
      }
    : undefined,
  // Keeps the bundle's source pure ASCII, which V8 stores at one byte per character; see the plugin.
  plugins: [asciiBundleSource()],
  // One import wrapper per Node built-in instead of one per importing module; see the plugin.
  esbuildPlugins: [sharedNodeBuiltins()],
  // The plugin strips `node:` itself; tsup's own plugin would run first and claim those imports.
  removeNodeProtocol: false,
  // Inline build-time env variables so they're available in the packaged app.
  define: {
    "process.env.ADE_LINEAR_CLIENT_ID": JSON.stringify(process.env.ADE_LINEAR_CLIENT_ID ?? ""),
    __ADE_POSTHOG_PROJECT_TOKEN__: JSON.stringify(posthogProjectToken),
    __ADE_POSTHOG_HOST__: JSON.stringify(process.env.ADE_POSTHOG_HOST?.trim() ?? ""),
    __ADE_RELEASE_BUILD__: JSON.stringify(releaseBuild),
    __ADE_IN_PROCESS_PROJECT_RUNTIME__: JSON.stringify(inProcessProjectRuntime),
  },
});
