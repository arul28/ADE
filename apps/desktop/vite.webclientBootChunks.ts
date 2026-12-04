import type { Plugin } from "vite";

/*
 * Consolidates the signed-in web client's workspace boot app modules into one
 * chunk (`webclient-app-boot`) instead of ~220 tiny shared chunks (< 4 KB each).
 *
 * Mirrors Electron's `vite.bootChunks.ts` static-closure pattern:
 * - Only app modules (`!id.startsWith("\0")` and not `node_modules`) are
 *   grouped, so third-party package tree-shaking stays untouched.
 * - Any module statically reachable from the signed-out entry (`main.tsx`),
 *   the sign-in screen (`WebSignInGate.tsx`), the link-status iframe
 *   (`linkStatus.ts`), or `sentry.ts` is excluded so signed-out startup never
 *   pulls a single byte of workspace code.
 * - `generateBundle` enforces that invariant on every build.
 */

const ENTRY_ROOT = "/src/renderer/webclient/main.tsx";
const LINK_STATUS_ROOT = "/src/renderer/webclient/linkStatus.ts";
const GATE_ROOT = "/src/renderer/components/onboarding/WebSignInGate.tsx";
const SENTRY_ROOT = "/src/renderer/webclient/sentry.ts";
const WORKSPACE_ROOT = "/src/renderer/webclient/shell/WebClientRoot.tsx";
const APP_ROOT = "/src/renderer/components/app/App.tsx";

type ModuleGraph = { getModuleInfo(id: string): { importedIds: readonly string[] } | null };
type GroupName = (id: string) => string | null;

const normalize = (id: string): string => id.replace(/\\/g, "/");
const isAppModule = (id: string): boolean => !id.startsWith("\0") && !normalize(id).includes("/node_modules/");

function staticAppClosure(graph: ModuleGraph, roots: readonly (string | undefined)[]): Set<string> {
  const seen = new Set<string>();
  const stack = roots.filter((r): r is string => typeof r === "string");
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    const info = graph.getModuleInfo(id);
    if (!info) continue;
    seen.add(id);
    for (const imported of info.importedIds) {
      if (isAppModule(imported)) stack.push(imported);
    }
  }
  return seen;
}

export function webclientBootChunks(): {
  groups: Array<{ name: GroupName; priority: number }>;
  plugin: Plugin;
} {
  let appBoot = new Set<string>();
  let signedOutShared = new Set<string>();

  const plugin: Plugin = {
    name: "ade-webclient-boot-chunks",
    apply: "build",
    buildEnd(error) {
      appBoot = new Set();
      signedOutShared = new Set();
      if (error) return;
      const ids = [...this.getModuleIds()];
      const findRoot = (suffix: string) => ids.find((id) => normalize(id).endsWith(suffix));
      const entryRoot = findRoot(ENTRY_ROOT);
      const linkStatusRoot = findRoot(LINK_STATUS_ROOT);
      const gateRoot = findRoot(GATE_ROOT);
      const sentryRoot = findRoot(SENTRY_ROOT);
      const wsRoot = findRoot(WORKSPACE_ROOT);
      const appRoot = findRoot(APP_ROOT);
      if (!wsRoot && !appRoot) return;

      const signedOut = staticAppClosure(this, [entryRoot, linkStatusRoot, gateRoot, sentryRoot]);
      const signedIn = staticAppClosure(this, [wsRoot, appRoot]);

      for (const id of signedIn) {
        if (!isAppModule(id)) continue;
        if (id === wsRoot || id === appRoot) continue;
        // Modules shared with signed-out / sentry stay in a higher-priority
        // group so Rolldown's `includeDependenciesRecursively` never pulls
        // them into `webclient-app-boot`.
        if (signedOut.has(id)) {
          signedOutShared.add(id);
        } else {
          appBoot.add(id);
        }
      }
    },
    generateBundle(_options, bundle) {
      const chunks = new Map<string, { imports: string[]; isEntry: boolean; facadeModuleId: string | null }>();
      let appBootChunkName: string | null = null;
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        chunks.set(output.fileName, output);
        if (output.name === "webclient-app-boot") appBootChunkName = output.fileName;
      }
      if (!appBootChunkName) return;

      const findPathToAppBoot = (start: string): string[] | null => {
        const seen = new Set<string>();
        const queue: Array<{ fileName: string; trail: string[] }> = [{ fileName: start, trail: [start] }];
        while (queue.length > 0) {
          const { fileName, trail } = queue.shift()!;
          if (fileName === appBootChunkName) return trail;
          if (seen.has(fileName)) continue;
          seen.add(fileName);
          const chunk = chunks.get(fileName);
          if (!chunk) continue;
          for (const imp of chunk.imports) {
            if (!seen.has(imp)) queue.push({ fileName: imp, trail: [...trail, imp] });
          }
        }
        return null;
      };

      for (const [fileName, chunk] of chunks) {
        const facade = chunk.facadeModuleId ? normalize(chunk.facadeModuleId) : "";
        if (chunk.isEntry) {
          const trail = findPathToAppBoot(fileName);
          if (trail) {
            this.error(`ade-webclient-boot-chunks: entry ${fileName} statically reaches ${appBootChunkName} via ${trail.join(" -> ")}`);
          }
        }
        if (facade.endsWith(GATE_ROOT) || facade.endsWith(SENTRY_ROOT)) {
          const trail = findPathToAppBoot(fileName);
          if (trail) {
            this.error(`ade-webclient-boot-chunks: signed-out chunk ${fileName} statically reaches ${appBootChunkName} via ${trail.join(" -> ")}`);
          }
        }
      }
    },
  };

  return {
    groups: [
      {
        name: (id) => (signedOutShared.has(id) ? "webclient-signedout-shared" : null),
        priority: 26,
      },
      {
        name: (id) => (appBoot.has(id) ? "webclient-app-boot" : null),
        priority: 25,
      },
    ],
    plugin,
  };
}
