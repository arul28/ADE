import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sceneThreePlugin } from "./vite.sceneThree";
import { startupReport } from "./vite.startupReport";
import { phosphorPrunePlugin } from "./vite.phosphorPrune";
import { webclientBootChunks } from "./vite.webclientBootChunks";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appBootChunks = webclientBootChunks();

/**
 * Cloudflare Pages serves the site from the outDir root: the entry must be
 * index.html, and _headers/_redirects (CSP + SPA fallback) must sit beside it,
 * with _worker.js/_routes.json (a 404 for a removed `/assets/*` file).
 * The entry html lives at src/renderer/webclient.html (sibling of the desktop
 * renderer's index.html), so rename it and copy the Pages config on close.
 */
function cloudflarePagesOutput(): Plugin {
  const outDir = path.resolve(__dirname, "dist/web-client");
  const pagesDir = path.resolve(__dirname, "src/renderer/webclient/public");
  return {
    name: "ade-cloudflare-pages-output",
    apply: "build",
    closeBundle() {
      const entry = path.join(outDir, "webclient.html");
      if (fs.existsSync(entry)) fs.renameSync(entry, path.join(outDir, "index.html"));
      for (const name of ["_headers", "_redirects", "_routes.json", "_worker.js"]) {
        const source = path.join(pagesDir, name);
        if (fs.existsSync(source)) fs.copyFileSync(source, path.join(outDir, name));
      }
    }
  };
}

/**
 * Dev only: a test sign-in for agents that check the web client on screen.
 * When `ADE_DEV_TEST_SESSION_FILE` names a Clerk client session file
 * (`{ clientAuth, sessionId }`), `GET /__ade_dev/session-token` mints a fresh
 * session token for that account here in Node. The web client reads it only
 * in a dev build (`account/devTestSession.ts`). The route answers loopback
 * callers only, and never logs the token. `vite build` never has it.
 */
function devTestSession(): Plugin | null {
  const file = process.env.ADE_DEV_TEST_SESSION_FILE?.trim();
  if (!file) return null;
  const fapiBase = (() => {
    const key = process.env.CLERK_PROD_PUBLISHABLE_KEY?.trim();
    if (key) {
      try {
        const host = Buffer.from(key.replace(/^pk_(live|test)_/, ""), "base64").toString("utf8").replace(/\$$/, "");
        if (/^[a-z0-9.-]+$/i.test(host)) return `https://${host}`;
      } catch {
        // Fall back to the production Clerk host.
      }
    }
    return "https://clerk.ade-app.dev";
  })();
  let kept: { token: string; expiresAtMs: number } | null = null;
  const expiresAtOf = (token: string): number => {
    try {
      const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as { exp?: unknown };
      return typeof claims.exp === "number" ? claims.exp * 1000 : Date.now() + 30_000;
    } catch {
      return Date.now() + 30_000;
    }
  };
  const mint = async (): Promise<string> => {
    if (kept && kept.expiresAtMs - Date.now() > 15_000) return kept.token;
    const session = JSON.parse(fs.readFileSync(file, "utf8")) as { clientAuth?: unknown; sessionId?: unknown };
    if (typeof session.clientAuth !== "string" || typeof session.sessionId !== "string" || !/^sess_[A-Za-z0-9]+$/.test(session.sessionId)) {
      throw new Error("The test session file has no client session. Run testaccount.mjs token once.");
    }
    const response = await fetch(`${fapiBase}/v1/client/sessions/${session.sessionId}/tokens?_is_native=1`, {
      method: "POST",
      headers: { authorization: session.clientAuth },
    });
    const body = await response.json().catch(() => null) as { jwt?: unknown } | null;
    if (!response.ok || typeof body?.jwt !== "string") {
      throw new Error(`Clerk did not give a session token (${response.status}). Run testaccount.mjs token once.`);
    }
    kept = { token: body.jwt, expiresAtMs: expiresAtOf(body.jwt) };
    return body.jwt;
  };
  return {
    name: "ade-web-client-dev-test-session",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__ade_dev/session-token", (req, res) => {
        const remote = req.socket.remoteAddress ?? "";
        const send = (status: number, value: unknown) => {
          res.statusCode = status;
          res.setHeader("content-type", "application/json");
          res.setHeader("cache-control", "no-store");
          res.end(JSON.stringify(value));
        };
        if (remote !== "127.0.0.1" && remote !== "::1" && remote !== "::ffff:127.0.0.1") {
          send(403, { error: "loopback only" });
          return;
        }
        if (req.method !== "GET") {
          send(405, { error: "GET only" });
          return;
        }
        void mint().then(
          (token) => send(200, { token }),
          (error: unknown) => send(503, { error: error instanceof Error ? error.message : "no token" }),
        );
      });
    },
  };
}

/**
 * In dev, Vite's root (src/renderer) also contains the desktop renderer's
 * index.html, which would otherwise be served at `/` and `/work` (the desktop
 * app + browserMock), shadowing the web client. Rewrite every HTML navigation
 * request to webclient.html so dev matches the production SPA fallback: any
 * deep route (/, /work, /pair, …) loads the web client, and its router takes
 * over. Asset requests (with a file extension) are left untouched.
 */
function webClientDevEntry(): Plugin {
  return {
    name: "ade-web-client-dev-entry",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const url = req.url ?? "/";
        const pathname = url.split("?")[0];
        const accepts = String(req.headers.accept ?? "");
        const isNavigation = accepts.includes("text/html");
        const isAsset = pathname.includes(".") && !pathname.endsWith(".html");
        // The scene frame is a real page of its own (public/scene-frame.html).
        // So is the link page's status frame, which Pages serves at
        // `/link-status` from link-status.html.
        if (pathname === "/link-status") {
          req.url = "/link-status.html";
          next();
          return;
        }
        if (
          isNavigation
          && !isAsset
          && pathname !== "/webclient.html"
          && pathname !== "/scene-frame.html"
          && pathname !== "/link-status.html"
        ) {
          req.url = "/webclient.html";
        }
        next();
      });
    }
  };
}

/**
 * Local dev against the real account directory.
 *
 * The directory Worker answers a browser only from the one hosted origin it is
 * configured with (https://app.ade-app.dev) and 403s any other `Origin` — but
 * it treats a request with no `Origin` at all as a native/daemon caller, which
 * is how the desktop app and the CLI reach it. So the dev server proxies the
 * account routes and strips `Origin` on the way out: the browser sees a
 * same-origin request (no CORS at all), the Worker sees a native caller, and
 * nothing about production config changes. `server.proxy` exists only on the
 * dev server, so builds are untouched.
 *
 * Recipe — the hosted client uses production Clerk, so dev must too, or the
 * production directory rejects the token:
 *
 *   VITE_ADE_ACCOUNT_DIRECTORY_URL=http://localhost:5174 \
 *   VITE_ADE_CLERK_ISSUER=https://clerk.ade-app.dev \
 *   VITE_ADE_CLERK_OAUTH_CLIENT_ID=Az7TbviBocyXjZk1 \ (public client id — gitleaks:allow)
 *   npm --prefix apps/desktop run dev:webclient
 *
 * `http://localhost:5174` is accepted as a directory base because
 * `parseTrustedAccountDirectoryBaseUrl` allows loopback HTTP; the client then
 * requests `/account/machines` on it, which lands here. Signing in also needs
 * `http://localhost:5174/account/callback` registered as a redirect URI on that
 * Clerk OAuth client. Point somewhere else (the development Worker, a `wrangler
 * dev` instance) with ADE_DEV_DIRECTORY_PROXY_TARGET.
 */
const DEV_DIRECTORY_PROXY_TARGET =
  process.env.ADE_DEV_DIRECTORY_PROXY_TARGET?.trim()
  || "https://ade-account-directory-production.arulsharma1028.workers.dev";

/**
 * The directory's routes the web client calls: the account routes (machines
 * and the project list), ADE Cloud (`/cloud/…`: launches, computers,
 * sign-ins, models) and the GitHub reads (`/github/…`). Not the whole
 * `/account` prefix: `/account/callback` is the OAuth landing route owned by
 * the web client's own router, so proxying it would send sign-in returns to
 * the Worker.
 */
const DEV_DIRECTORY_PROXY_ROUTE = "^/(?:account/(?:machines|projects|lanes)|cloud|github)(?:[/?]|$)";

/**
 * Same treatment for the push relay, which the Activity surface calls straight
 * from the browser and which applies the same browser-origin gate as the
 * directory. Without this a dev origin is rejected at CORS PREFLIGHT, so the
 * failure never even reaches the response handler — it surfaces as an endless
 * "preflight 403" in the console.
 *
 * Recipe mirrors the directory one:
 *
 *   VITE_ADE_PUSH_RELAY_URL=http://localhost:5174 \
 *   VITE_ADE_ACCOUNT_DIRECTORY_URL=http://localhost:5174 \
 *   npm --prefix apps/desktop run dev:webclient
 */
const DEV_PUSH_RELAY_PROXY_TARGET =
  process.env.ADE_DEV_PUSH_RELAY_PROXY_TARGET?.trim()
  || "https://ade-push-relay.arulsharma1028.workers.dev";

// Matches `/attention`, `/attention?…` and any `/attention/…` path, but not a
// sibling like `/attentionfoo`. The previous pattern required a trailing slash
// followed by another character, so a bare `/attention` request was not proxied.
const DEV_PUSH_RELAY_PROXY_ROUTE = "^/attention(?:[/?]|$)";

// The deploy passes the tag-derived version (deploy-web.yml); package.json's
// version is a placeholder that releases never bump.
const desktopPackageVersion = process.env.ADE_WEB_VERSION?.trim()
  || (JSON.parse(fs.readFileSync(path.resolve(__dirname, "package.json"), "utf8")) as { version?: string }).version
  || "";

// The pre-connect analytics token (src/renderer/webclient/preConnectAnalytics.ts)
// ships in the bundle, so only a public project token may be set.
const posthogProjectToken = process.env.VITE_POSTHOG_PROJECT_TOKEN?.trim() ?? "";
if (posthogProjectToken && !/^phc_[A-Za-z0-9_-]{8,}$/.test(posthogProjectToken)) {
  throw new Error("VITE_POSTHOG_PROJECT_TOKEN must be a public PostHog project token (phc_…).");
}

export default defineConfig({
  root: "src/renderer",
  base: "/",
  plugins: [
    react({
      babel: {
        plugins: [
          ["babel-plugin-react-compiler", { target: "18" }],
        ],
      },
    }),
    webClientDevEntry(),
    devTestSession(),
    cloudflarePagesOutput(),
    sceneThreePlugin(),
    phosphorPrunePlugin([
      path.resolve(__dirname, "src/renderer"),
      path.resolve(__dirname, "src/shared"),
    ]),
    appBootChunks.plugin,
    startupReport({
      entryHtml: path.resolve(__dirname, "src/renderer/webclient.html"),
      reportFile: path.resolve(__dirname, "dist/web-client-startup.json"),
      repoRoot: path.resolve(__dirname, "../.."),
    }),
  ],
  server: {
    host: true,
    port: 5174,
    strictPort: true,
    fs: {
      allow: [path.resolve(__dirname), path.resolve(__dirname, "src")]
    },
    proxy: {
      [DEV_DIRECTORY_PROXY_ROUTE]: {
        target: DEV_DIRECTORY_PROXY_TARGET,
        changeOrigin: true,
        // The whole point: no Origin reaches the Worker, so its browser-origin
        // gate never fires. Vite's `headers` option can only add or overwrite,
        // never delete, so remove it on the outgoing request itself.
        configure(proxy) {
          proxy.on("proxyReq", (proxyReq) => {
            proxyReq.removeHeader("origin");
            proxyReq.removeHeader("referer");
          });
        }
      },
      [DEV_PUSH_RELAY_PROXY_ROUTE]: {
        target: DEV_PUSH_RELAY_PROXY_TARGET,
        changeOrigin: true,
        configure(proxy) {
          proxy.on("proxyReq", (proxyReq) => {
            proxyReq.removeHeader("origin");
            proxyReq.removeHeader("referer");
          });
        }
      }
    }
  },
  define: {
    // Sentry's release name: the desktop version this client was built from.
    __ADE_WEB_VERSION__: JSON.stringify(desktopPackageVersion),
  },
  build: {
    outDir: "../../dist/web-client",
    emptyOutDir: true,
    // Hidden maps for Sentry: written only when the release pipeline asks,
    // uploaded, then deleted before deploy (see deploy-web.yml).
    sourcemap: process.env.ADE_BUILD_SOURCEMAPS === "1" ? "hidden" : false,
    cssMinify: "lightningcss",
    rolldownOptions: {
      input: {
        index: path.resolve(__dirname, "src/renderer/webclient.html"),
        // Framed by ade-app.dev/open; its own small entry (see webclient/linkStatus).
        "link-status": path.resolve(__dirname, "src/renderer/link-status.html"),
      },
      output: {
        // Coalesce micro-chunks by layer without pulling lazy workspace code
        // into the signed-out startup bundle. Without this, Rolldown emits
        // hundreds of <5 KB chunks (160+ individual icon files, ~30 Radix
        // primitives, ~40 markdown helpers, ~25 boot helpers).
        codeSplitting: {
          groups: [
            {
              // Keep Rolldown's CJS/ESM runtime helpers in a tiny shared chunk
              // rather than letting them land inside a lazy vendor group like
              // `vendor-router`, which would force every chunk to import it.
              name: "runtime-helpers",
              priority: 70,
              test: /^\0/,
            },
            {
              name: "vendor-react",
              priority: 60,
              test: (id) => {
                const norm = id.replace(/\\/g, "/");
                return (
                  /\/node_modules\/(react|react-dom|scheduler)\//.test(norm)
                  && !/react-dom[-/]server|react-dom[-/]static|server\.browser/.test(norm)
                );
              },
            },
            {
              name: "vendor-icons-gate",
              priority: 55,
              test: (id) => {
                const norm = id.replace(/\\/g, "/");
                if (!norm.includes("/node_modules/@phosphor-icons/react/")) return false;
                return (
                  norm.includes("/dist/lib/")
                  || /(AppleLogo|ArrowRight|CircleNotch|GithubLogo|WarningCircle|IconBase|IconContext)\./.test(norm)
                );
              },
            },
            {
              name: "vendor-radix",
              priority: 50,
              test: /[\\/]node_modules[\\/]@radix-ui[\\/]/,
            },
            {
              name: "vendor-router",
              priority: 50,
              test: /[\\/]node_modules[\\/](react-router|react-router-dom|@remix-run[\\/]router)[\\/]/,
            },
            {
              name: "vendor-state",
              priority: 50,
              test: /[\\/]node_modules[\\/](zustand|use-sync-external-store)[\\/]/,
            },
            {
              name: "vendor-tanstack",
              priority: 50,
              test: /[\\/]node_modules[\\/]@tanstack[\\/]/,
            },
            {
              name: "vendor-markdown",
              priority: 50,
              test: /[\\/]node_modules[\\/](react-markdown|remark-|rehype-|unified|unist-|mdast-|hast-|micromark|vfile|property-information|comma-separated-tokens|space-separated-tokens|trim-lines|decode-named-character-reference|character-entities|bail|trough|is-plain-obj|devlop|ccount|escape-string-regexp|markdown-table|longest-streak|zwitch)[\\/]/,
            },
            {
              // Coalesce Phosphor icon leaf modules by the exact set of entries
              // that import them so each page only downloads the icons it uses
              // without firing 100+ tiny per-icon HTTP requests.
              name: "vendor-icons",
              priority: 45,
              entriesAware: true,
              entriesAwareMergeThreshold: 40_000,
              test: /[\\/]node_modules[\\/]@phosphor-icons[\\/]react[\\/]dist[\\/](csr|defs)[\\/]/,
            },
            {
              name: "webclient-boot",
              priority: 40,
              test: (id) => {
                const norm = id.replace(/\\/g, "/");
                return (
                  /\/src\/renderer\/webclient\/(account\/(client|sessionStore|devTestSession)|preConnectAnalytics|sync\/envStore|shell\/(ScreenShell|shellTokens|cloudPlanLink|pendingTarget|linkStash)|adapter\/account)\.tsx?$/.test(norm)
                  || /\/src\/shared\/(brand|packageChannel|accountDirectory|codedError|expectedError|webClientPaths|latestByTrack|cloudClientHeaders|clientUpdateGate|sentry\/(capture|logBridge|guardrails|expectedFailure|scrub))\.tsx?$/.test(norm)
                  || /\/src\/renderer\/lib\/(webClientMode|adeAvailability|scrollingIndicator|animationPhaseAlignment|staleChunkReload)\.tsx?$/.test(norm)
                  || /\/apps\/account-directory\/src\/(clientMinimumContract|latestReleasesContract|cloud\/(billingPaths|errorCodes|pricingHeader))\.ts$/.test(norm)
                );
              },
            },
            {
              // Coalesce the signed-out sign-in screen's ~25 small shared chunks
              // (backdrop, scene, appearance, Clerk sign-in) into one chunk so
              // first paint does not pay 25+ extra HTTP round trips.
              name: "webclient-gate",
              priority: 38,
              test: (id) => {
                const norm = id.replace(/\\/g, "/");
                return (
                  /\/src\/renderer\/components\/onboarding\/(WebSignInGate|GlassSignInCard|ClerkSignInPanel|GateBackdrop|useSignInFlow)\.tsx?$/.test(norm)
                  || /\/src\/renderer\/components\/app\/AppearanceRoot\.tsx?$/.test(norm)
                  || /\/src\/renderer\/components\/ui\/AdeWordmark\.tsx?$/.test(norm)
                  || /\/src\/renderer\/components\/terminals\/(WorkToolPickerBackdrop|workToolPickerBackdropRenderer|workToolPickerBackdropShader|backdropCanvasPool)\.tsx?$/.test(norm)
                  || /\/src\/renderer\/scene\/(useScene|scenePalette|SceneImageLayer|scenePreferences|sceneLibrary|sceneMedia|sceneResolver|sceneStorage)\.tsx?$/.test(norm)
                  || /\/src\/renderer\/webclient\/account\/(clerkFrontendApi|clerkCaptcha|useClerkSignIn)\.tsx?$/.test(norm)
                  || /\/src\/renderer\/lib\/(account|accountLogin|platform|format|formatting)\.tsx?$/.test(norm)
                  || /\/src\/renderer\/state\/appearanceStore\.tsx?$/.test(norm)
                  || /\/src\/shared\/theme\.ts$/.test(norm)
                );
              },
            },
            {
              // Coalesce the signed-in web client sync/workspace/adapter layer
              // into one chunk (excluding the boot modules above and `shell/`)
              // so signed-in startup does not make 70+ small HTTP requests.
              name: "webclient-sync",
              priority: 35,
              test: (id) => {
                const norm = id.replace(/\\/g, "/");
                if (/\/src\/renderer\/webclient\/(sync\/envStore|adapter\/account)\.ts$/.test(norm)) return false;
                return (
                  /\/src\/renderer\/webclient\/(sync|workspace|adapter)\//.test(norm)
                  || /\/src\/renderer\/webclient\/account\/(cloudApi|leaseMonitor)\.ts$/.test(norm)
                );
              },
            },
            {
              // Merge remaining small third-party libraries strictly by exact
              // entry set (`entriesAwareMergeThreshold: 0`) so signed-out never
              // pulls workspace libraries while shared pages avoid micro-chunks.
              name: "vendor-misc",
              priority: 30,
              entriesAware: true,
              entriesAwareMergeThreshold: 0,
              test: /[\\/]node_modules[\\/]/,
            },
            ...appBootChunks.groups,
          ],
        },
      },
    }
  }
});
