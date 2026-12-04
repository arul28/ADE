import { defineConfig } from "tsup";
import type { Plugin } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { asciiBundleSource } from "../../scripts/build/asciiBundleSource";
import { sharedNodeBuiltins } from "../../scripts/build/sharedNodeBuiltins";

const external = [
  "@anthropic-ai/claude-agent-sdk",
  "@cursor/sdk",
  "chokidar",
  "node-pty",
  // `node:sqlite` is not listed: sharedNodeBuiltins makes every `node:`
  // import external (tsup's own plugin did before), and a listed name would
  // reach tsup's external check first and keep its prefix.
  "sqlite3",
];
const ZOD_IMPORT = /^zod(?:\/.*)?$/;
const DROID_SDK_FILE = /[\\/]node_modules[\\/]@factory[\\/]droid-sdk[\\/]/;

/**
 * ADE's own `zod` (v4) stays external. The inlined Droid SDK (0.10+) is
 * written against the zod 3 it ships nested beside itself and breaks on v4
 * (`.superRefine(...).innerType()` is v3-only), so its zod imports resolve
 * normally and that copy is bundled. tsup's external check runs before any
 * user plugin and matches by name alone, so `zod` sits in `noExternal` and
 * this plugin makes the per-importer call.
 */
const droidSdkOwnZod: Plugin = {
  name: "droid-sdk-own-zod",
  setup(build) {
    build.onResolve({ filter: ZOD_IMPORT }, (args) => (
      DROID_SDK_FILE.test(args.importer) ? undefined : { path: args.path, external: true }
    ));
  },
};
const packageRoot = path.dirname(fileURLToPath(import.meta.url));
const cliNodeModules = path.join(packageRoot, "node_modules");
const packageJson = JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8")) as { version?: string };
const version = process.env.ADE_CLI_VERSION?.trim() || packageJson.version || "0.0.0";
// Only the release workflows build a release: they set `ADE_RELEASE_BUILD=1`
// (`.github/workflows/release-core.yml`), and an Alpha package
// (`scripts/package-channel.mjs`) is a release of its own channel. Anything
// else is a development build wherever it runs or is copied to, whatever its
// version says: the dev launcher stamps the desktop's source version
// (`1.0.0-beta.1`) and says so with `ADE_CLI_DEV_BUILD=1`, and a plain
// `npm run build` keeps `0.0.0`. A development bundle's Sentry client stays
// off and its PostHog `release_channel` is `development`.
const releaseBuild = process.env.ADE_RELEASE_BUILD === "1"
  || process.env.ADE_PACKAGE_CHANNEL?.trim().toLowerCase() === "alpha";
const unreleasedVersion = !releaseBuild || version === "0.0.0" || process.env.ADE_CLI_DEV_BUILD === "1";
const minifyBundle = process.env.ADE_BUILD_MINIFY !== "0";
const posthogProjectToken = process.env.ADE_POSTHOG_PROJECT_TOKEN?.trim() ?? "";
if (posthogProjectToken && !/^phc_[A-Za-z0-9_-]{8,}$/.test(posthogProjectToken)) {
  throw new Error("ADE_POSTHOG_PROJECT_TOKEN must be a public phc_ project token; personal API keys must never be bundled.");
}

export default defineConfig([
  {
    entry: {
      cli: "src/cli.ts",
      watchdogCheck: "src/watchdogCheckEntry.ts",
      bootstrap: "src/bootstrap.ts",
      adeRpcServer: "src/adeRpcServer.ts",
      ptyHostWorker: "../desktop/src/main/services/pty/ptyHostWorker.ts",
      cursorSdkWorker: "../desktop/src/main/services/chat/cursorSdkWorker.ts",
      droidSdkWorker: "../desktop/src/main/services/chat/droidSdkWorker.ts",
      copilotSdkWorker: "../desktop/src/main/services/chat/copilotSdkWorker.ts",
      piSdkWorker: "../desktop/src/main/services/chat/piSdkWorker.ts",
      usageLedgerWorker: "../desktop/src/main/services/usage/usageLedgerWorkerEntry.ts",
      providerInlineImageWorker: "../desktop/src/main/services/chat/providerInlineImageWorkerEntry.ts"
    },
    format: ["cjs"],
    platform: "node",
    target: "node22",
    outDir: "dist",
    sourcemap: true,
    // esbuild's record of what each bundle inlined and left external, which
    // verify-built-cli.mjs checks against this package's own installs
    // (scripts/bundle-packages-gate.mjs). Not shipped: the packaged app and the
    // static runtime take named bundles only.
    metafile: true,
    // V8 keeps every loaded script's source in the heap for the life of the
    // process, so a minified bundle is about half the memory of a readable
    // one. `keepNames` keeps function and class names in stack traces and in
    // `.name`; the source maps beside each bundle map frames back to the
    // source. `ADE_BUILD_MINIFY=0` turns minify off.
    minify: minifyBundle,
    keepNames: minifyBundle,
    clean: true,
    // @opencode/client is ESM-only (no "require" export); force-inline it so
    // the CJS runtime bundle does not emit a bare require() that packaged
    // Electron-as-node cannot resolve. @muse-code/sdk is ESM-only (zero deps)
    // and inlined for the same reason.
    // string-width: cli.ts reaches it at module scope through
    // lib/displayWidth (table formatters); the packaged CLI resolves
    // externals through NODE_PATH into apps/desktop's production tree, which
    // does not ship it (v1.2.75 release smoke). verify-built-cli.mjs guards
    // this class.
    // @sentry/*: inlined so the brain loads one file instead of a few hundred
    // small ones, which costs most of a second on Windows (Defender scans each).
    noExternal: [
      "@factory/droid-sdk",
      "@microsoft/copilot-sdk",
      /^@opencode\/client(?:\/.*)?$/,
      /^@muse-code\/sdk(?:\/.*)?$/,
      "yaml",
      "string-width",
      /^@sentry\//,
      ZOD_IMPORT,
    ],
    outExtension: () => ({
      js: ".cjs"
    }),
    external,
    // One import wrapper per Node built-in instead of one per importing module
    // (scripts/build/sharedNodeBuiltins.ts). The plugin strips `node:` itself,
    // because tsup's own plugin would run first and claim those imports.
    esbuildPlugins: [droidSdkOwnZod, sharedNodeBuiltins()],
    removeNodeProtocol: false,
    plugins: [asciiBundleSource()],
    esbuildOptions(options) {
      options.nodePaths = Array.from(new Set([cliNodeModules, ...(options.nodePaths ?? [])]));
      options.define = {
        ...(options.define ?? {}),
        __ADE_VERSION__: JSON.stringify(version),
        __ADE_UNRELEASED_VERSION__: JSON.stringify(unreleasedVersion),
        __ADE_POSTHOG_PROJECT_TOKEN__: JSON.stringify(posthogProjectToken),
        __ADE_POSTHOG_HOST__: JSON.stringify(process.env.ADE_POSTHOG_HOST?.trim() ?? ""),
      };
      options.alias = {
        ...(options.alias ?? {}),
        sqlite: "node:sqlite",
        electron: path.join(packageRoot, "src", "electronUnavailableStub.cjs"),
        // Deduplicate `yaml`: cli.ts resolves apps/ade-cli/node_modules/yaml
        // while shared/githubIssueTemplates.ts resolved apps/desktop/node_modules/yaml,
        // bundling 118 KB / 72 files twice into cli.cjs.
        yaml: path.join(cliNodeModules, "yaml"),
      };
    },
  },
]);
