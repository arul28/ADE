import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sceneThreePlugin } from "./vite.sceneThree";
import { linearPreloadHelperPlugin } from "./vite.preloadHelper";
import { asciiChunksPlugin } from "./vite.asciiChunks";
import { bootChunks } from "./vite.bootChunks";
import { phosphorPrunePlugin } from "./vite.phosphorPrune";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * `browserMock.ts` imports the generated snapshot of the project database
 * (`browser-mock-ade-snapshot.generated.json`, tens of MB when it exists) for
 * the browser preview. The dev app window loads the same modules from this
 * server and never installs the mock, so it gets an empty module instead of a
 * file it would parse and hold for the life of the window. The window marks
 * its user agent (`DEV_APP_WINDOW_USER_AGENT_MARK` in `src/main/main.ts`); a
 * preview in the built-in browser or any other browser has no mark and gets
 * the snapshot. Dev server only; builds are untouched.
 */
function skipBrowserMockSnapshotForAppWindow(): Plugin {
  return {
    name: "ade-skip-browser-mock-snapshot-for-app-window",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? "").split("?")[0];
        const fromAppWindow = String(req.headers["user-agent"] ?? "").includes("ADEDevShell");
        if (fromAppWindow && pathname.endsWith("/browser-mock-ade-snapshot.generated.json")) {
          res.setHeader("Content-Type", "text/javascript");
          res.setHeader("Cache-Control", "no-store");
          res.end("export default null;\n");
          return;
        }
        next();
      });
    },
  };
}

/** The app's named chunk groups; undefined leaves a module to automatic chunking. */
function vendorChunk(id: string): string | undefined {
  const normalized = id.replace(/\\/g, "/");
  // Vite's preload helper is imported by every chunk with a lazy import.
  // Left to the default placement it lands inside a vendor group (it
  // landed in vendor-monaco), and then the entry statically imports
  // that whole group just to reach the helper.
  if (normalized.includes("vite/preload-helper")) return "preload-helper";
  if (!normalized.includes("/node_modules/")) return undefined;
  if (normalized.includes("/node_modules/monaco-editor/")) return "vendor-monaco";
  // The lane graph's library (@xyflow) has no group: grouped with motion,
  // which the shell needs at startup, it was part of every launch, and a
  // group of its own took React's JSX runtime along and every icon with it.
  if (
    normalized.includes("/node_modules/framer-motion/")
    || normalized.includes("/node_modules/motion/")
  ) {
    return "vendor-motion";
  }
  if (
    normalized.includes("/node_modules/@xterm/")
    || normalized.includes("/node_modules/xterm/")
  ) {
    return "vendor-terminal";
  }
  if (
    normalized.includes("/node_modules/react-markdown/")
    || normalized.includes("/node_modules/remark-gfm/")
  ) {
    return "vendor-markdown";
  }
  return undefined;
}

/** The Electron build's startup chunks (`vite.bootChunks.ts`); the demo keeps its own groups. */
const startupChunks = bootChunks();

export default defineConfig(({ mode }) => ({
  root: "src/renderer",
  base: "./",
  plugins: [
    react({
      babel: {
        plugins: [
          ["babel-plugin-react-compiler", { target: "18" }],
        ],
      },
    }),
    skipBrowserMockSnapshotForAppWindow(),
    sceneThreePlugin(),
    phosphorPrunePlugin([
      path.resolve(__dirname, "src/renderer"),
      path.resolve(__dirname, "src/shared"),
    ]),
    // The Electron build only: the website demo (`--mode demo`) keeps Vite's helper.
    // `ADE_VITE_PRELOAD_HELPER=vite` builds with Vite's own helper, for an A/B.
    ...(mode !== "demo" && process.env.ADE_VITE_PRELOAD_HELPER !== "vite" ? [linearPreloadHelperPlugin()] : []),
    ...(mode !== "demo" ? [startupChunks.plugin] : []),
    asciiChunksPlugin(),
  ],
  optimizeDeps: {
    // Loaded lazily by the first terminal, so the dep scan misses it; found at
    // runtime, Vite re-optimizes and the open page's import fails with
    // "504 Outdated Optimize Dep" until a reload, leaving terminals on the
    // DOM renderer.
    include: ["@xterm/addon-webgl"],
  },
  server: {
    // Default `localhost` can bind ::1 only on macOS; then http://127.0.0.1:5173
    // refuses. Listening on all interfaces fixes 127.0.0.1 and "localhost" equally.
    host: true,
    port: 5173,
    strictPort: true,
    proxy: {
      "/ade-dev-rpc": {
        target: "http://127.0.0.1:18765",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/ade-dev-rpc/, ""),
      },
    },
    fs: {
      // Keep Vite's default workspace/node_modules access and additionally allow src/.
      // Monaco's ESM runtime pulls CSS/assets from node_modules at dev-time.
      allow: [path.resolve(__dirname), path.resolve(__dirname, "src")]
    }
  },
  build: {
    outDir: "../../dist/renderer",
    emptyOutDir: true,
    cssMinify: "lightningcss",
    // Hidden maps for Sentry: written only when the release pipeline asks,
    // uploaded, then deleted before electron-builder packs (release-core.yml).
    sourcemap: process.env.ADE_BUILD_SOURCEMAPS === "1" ? "hidden" : false,
    rollupOptions: {
      // `build:demo` (`--mode demo`) builds this renderer as the website's live
      // demo, where every file the demo loads is one request to the website's
      // host. Automatic chunking puts each small module shared by lazy chunks
      // (one per icon) in its own file, hundreds per page view, so the demo
      // keeps the app's groups and merges those small shared modules into one
      // chunk. The Electron build keeps the app's groups and puts the startup
      // modules in two chunks (`vite.bootChunks.ts`).
      output: mode === "demo"
        ? {
            codeSplitting: {
              groups: [
                { name: (id: string) => vendorChunk(id) ?? null, priority: 2 },
                { name: "demo-shared", minShareCount: 2, maxModuleSize: 24 * 1024, priority: 1 },
              ],
            },
          }
        : {
            codeSplitting: {
              groups: [
                {
                  // Keep Rolldown's CJS/ESM runtime helpers out of lazy vendor groups.
                  name: "runtime-helpers",
                  priority: 70,
                  test: /^\0/,
                },
                {
                  // Pin React core out of lazy vendor groups so Rolldown never places
                  // React inside vendor-markdown (which forced 157 KB of markdown
                  // parsers onto every desktop startup).
                  name: "vendor-react",
                  priority: 60,
                  test: (id: string) => {
                    const norm = id.replace(/\\/g, "/");
                    return (
                      /\/node_modules\/(react|react-dom|scheduler)\//.test(norm)
                      && !/react-dom[-/]server|react-dom[-/]static|server\.browser/.test(norm)
                    );
                  },
                },
                { name: (id: string) => vendorChunk(id) ?? null, priority: 3 },
                ...startupChunks.groups,
              ],
            },
          },
    },
  },
}));
