import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isEmbeddedAdeRuntime } from "../../../desktop/src/main/services/shared/processExecution";
import type { SdkWorkerName } from "../../../desktop/src/main/services/chat/sdkWorkerRuntime";

const SDK_WORKER_BUNDLE_FILES: Record<SdkWorkerName, string> = {
  copilot: "copilotSdkWorker.cjs",
  cursor: "cursorSdkWorker.cjs",
  droid: "droidSdkWorker.cjs",
  pi: "piSdkWorker.cjs",
};

const SDK_WORKER_SOURCE_FILES: Record<SdkWorkerName, string> = {
  copilot: "copilotSdkWorker.ts",
  cursor: "cursorSdkWorker.ts",
  droid: "droidSdkWorker.ts",
  pi: "piSdkWorker.ts",
};

function readSeaWorkerAsset(assetName: string): string | null {
  try {
    const sea = (process as NodeJS.Process & {
      getBuiltinModule?: (id: string) => unknown;
    }).getBuiltinModule?.("node:sea") as {
      isSea?: () => boolean;
      getAsset?: (key: string, encoding: string) => string;
    } | undefined;
    if (sea?.isSea && !sea.isSea()) return null;
    return sea?.getAsset?.(assetName, "utf8") ?? null;
  } catch {
    return null;
  }
}

function executeCjsBundleSource(source: string, assetName: string, bundleRequire: NodeRequire): unknown {
  const filename = path.join(path.dirname(process.execPath), assetName);
  const dirname = path.dirname(filename);
  const mod: { exports: Record<string, unknown> } = { exports: {} };
  const wrapper = new Function(
    "exports",
    "require",
    "module",
    "__filename",
    "__dirname",
    source,
  ) as (
    exports: Record<string, unknown>,
    req: NodeRequire,
    moduleObj: { exports: Record<string, unknown> },
    file: string,
    dir: string,
  ) => void;
  wrapper(mod.exports, bundleRequire, mod, filename, dirname);
  return mod.exports;
}

/**
 * Loads one of the isolated SDK worker bundles (`droidSdkWorker.cjs`,
 * `copilotSdkWorker.cjs`, `cursorSdkWorker.cjs`, `piSdkWorker.cjs`) on demand
 * without inlining their megabytes of provider SDKs (`@factory/droid-sdk`,
 * `libsodium-sumo`, `@microsoft/copilot-sdk`, etc.) into `cli.cjs`.
 *
 * Resolution order:
 * 1. Standalone Node SEA runtime: read the worker bundle from SEA assets
 *    (`build-static.mjs` embeds each worker `.cjs` as an SEA asset so V8 never
 *    parses or retains it on normal CLI/brain runs) and evaluate with the
 *    SEA-patched `require`.
 * 2. Built CJS distribution (`dist/cli.cjs` in dev, packaged Electron app, or
 *    npm CLI): load the sibling `dist/<worker>SdkWorker.cjs` via `createRequire`.
 * 3. Unbundled source (`tsx` / `vitest`): dynamically import the `.ts` worker
 *    source using a computed URL so esbuild never statically bundles it.
 */
export async function loadSdkWorkerModule(worker: SdkWorkerName, bundleRequire?: NodeRequire): Promise<unknown> {
  const assetName = SDK_WORKER_BUNDLE_FILES[worker];
  if (isEmbeddedAdeRuntime()) {
    const source = readSeaWorkerAsset(assetName);
    if (!source) {
      throw new Error(`Missing SEA asset '${assetName}' for '${worker}' SDK worker.`);
    }
    const activeRequire = bundleRequire
      ?? (typeof require === "function" ? require : createRequire(process.execPath));
    return executeCjsBundleSource(source, assetName, activeRequire);
  }

  const currentFile = typeof __filename === "string" ? __filename : fileURLToPath(import.meta.url);
  const currentDir = path.dirname(currentFile);
  const siblingCjsPath = path.join(currentDir, assetName);
  if (fs.existsSync(siblingCjsPath)) {
    const req = createRequire(currentFile);
    return req(siblingCjsPath);
  }

  const sourcePath = path.resolve(
    currentDir,
    "..",
    "..",
    "..",
    "desktop",
    "src",
    "main",
    "services",
    "chat",
    SDK_WORKER_SOURCE_FILES[worker],
  );
  if (fs.existsSync(sourcePath)) {
    return await import(pathToFileURL(sourcePath).href);
  }
  // Fallback when invoked from `apps/ade-cli/src/cli.ts` directly.
  const cliSiblingSourcePath = path.resolve(
    currentDir,
    "..",
    "..",
    "desktop",
    "src",
    "main",
    "services",
    "chat",
    SDK_WORKER_SOURCE_FILES[worker],
  );
  if (fs.existsSync(cliSiblingSourcePath)) {
    return await import(pathToFileURL(cliSiblingSourcePath).href);
  }
  throw new Error(`Unable to locate '${worker}' SDK worker bundle ('${assetName}').`);
}
