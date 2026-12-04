import type { HtmlTagDescriptor, Plugin } from "vite";

/*
 * Puts the renderer's startup code in two chunks instead of about 410.
 *
 * Automatic chunking gives each set of modules that the same lazy entries
 * share a chunk of its own. The startup path (`rendererBoot.tsx` and what it
 * imports) shares small modules with hundreds of lazy chunks, so the first
 * load requested about 410 files for 4.3 MB, most under 4 KB, each one a
 * separate module request (and one more pass through main's response hook).
 *
 * The `app-boot` group takes the app's own modules that `rendererBoot.tsx`
 * imports. Rolldown adds the packages they use (only the imports that stay
 * after tree-shaking), so the group holds the code that startup loaded
 * before, and no more. The import graph is not used for packages: through
 * their index files it reaches code that tree-shaking drops (katex, dayjs,
 * stylis), and a group that named those modules would load them at startup.
 *
 * Every lazy chunk that needs a startup module now imports the boot chunk,
 * which is always loaded by then, so no lazy page loads code that it did not
 * load before, and no module is in two chunks.
 *
 * `browserMock.ts` runs before `rendererBoot.tsx` when there is no Electron
 * preload. It must not load the boot chunk, which runs the app. The modules
 * it shares with startup go in `app-boot-shared`, which both load, and the
 * modules it shares with lazy code stay in automatic chunks. `generateBundle`
 * checks that neither the entry nor the mock reaches the boot chunk.
 *
 * `rendererBoot.tsx` itself stays out of the group, in a small chunk of its
 * own: its body starts the app, and the quick prompt pop-up's page
 * (`quickPrompt/quickPromptPopupBoot.tsx`) loads `app-boot` for the modules
 * it shares (the stores, the Work box) without starting a second app in
 * that window. `generateBundle` checks that the pop-up never reaches it.
 *
 * The built `index.html` names the boot chunks and their CSS as preloads.
 * Without them the page asks for those files only when `main.tsx` runs
 * `import("./rendererBoot")`, after the entry chunk has loaded and run; with
 * them the fetch (and the compile, for a module preload) runs beside the
 * entry. A preload does not run a module, so the entry still decides whether
 * the mock loads first. The preload helper skips a file a link already names
 * (it compares `link.href`), so the boot import adds no second link.
 *
 * The Work page (`TerminalsPage`, about 145 more chunks) is not grouped: its
 * modules are shared with other pages in many combinations, and one group
 * made every page (the project welcome page too) load 3.5 MB of Work code.
 */

const BOOT_ROOT = "/src/renderer/rendererBoot.tsx";
const MOCK_ROOT = "/src/renderer/browserMock.ts";
const POPUP_ROOT = "/src/renderer/quickPrompt/quickPromptPopupBoot.tsx";

type ModuleGraph = { getModuleInfo(id: string): { importedIds: readonly string[] } | null };
type GroupName = (id: string) => string | null;

const normalize = (id: string): string => id.replace(/\\/g, "/");
/** The app's own modules: the import graph is accurate for these. */
const isAppModule = (id: string): boolean => !id.startsWith("\0") && !normalize(id).includes("/node_modules/");

function staticClosure(graph: ModuleGraph, root: string | undefined): Set<string> {
  const seen = new Set<string>();
  const stack = root ? [root] : [];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    const info = graph.getModuleInfo(id);
    if (!info) continue;
    seen.add(id);
    for (const imported of info.importedIds) stack.push(imported);
  }
  return seen;
}

export function bootChunks(): { groups: Array<{ name: GroupName; priority: number }>; plugin: Plugin } {
  let boot = new Set<string>();
  let shared = new Set<string>();
  let bootRoot: string | undefined;
  let base = "./";

  const plugin: Plugin = {
    name: "ade-boot-chunks",
    apply: "build",
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx): HtmlTagDescriptor[] | undefined {
        const bundle = ctx.bundle;
        if (!bundle || !bootRoot) return undefined;
        type Chunk = { fileName: string; imports: string[]; moduleIds: string[]; facadeModuleId: string | null; viteMetadata?: { importedCss: Set<string> } };
        const chunks = new Map<string, Chunk>();
        for (const output of Object.values(bundle)) if (output.type === "chunk") chunks.set(output.fileName, output);
        const root = [...chunks.values()].find((chunk) => chunk.facadeModuleId != null && normalize(chunk.facadeModuleId).endsWith(BOOT_ROOT))
          ?? [...chunks.values()].find((chunk) => bootRoot != null && chunk.moduleIds.includes(bootRoot));
        if (!root) return undefined;
        // The entry and the chunks it imports already have their tags.
        const named = new Set<string>();
        const entryStack = ctx.chunk ? [ctx.chunk.fileName] : [];
        while (entryStack.length > 0) {
          const fileName = entryStack.pop()!;
          if (named.has(fileName)) continue;
          named.add(fileName);
          entryStack.push(...(chunks.get(fileName)?.imports ?? []));
        }
        const scripts: string[] = [];
        const styles = new Set<string>();
        const queue = [root.fileName];
        const seen = new Set<string>();
        while (queue.length > 0) {
          const fileName = queue.shift()!;
          if (seen.has(fileName)) continue;
          seen.add(fileName);
          const chunk = chunks.get(fileName);
          if (!chunk) continue;
          if (!named.has(fileName)) scripts.push(fileName);
          for (const css of chunk.viteMetadata?.importedCss ?? []) styles.add(css);
          queue.push(...chunk.imports);
        }
        return [
          ...scripts.map((fileName): HtmlTagDescriptor => ({
            tag: "link",
            attrs: { rel: "modulepreload", crossorigin: true, href: `${base}${fileName}` },
            injectTo: "head",
          })),
          // `as="style"` fetches without holding the first paint; the boot
          // import's stylesheet link then takes the file from the cache.
          ...[...styles].map((fileName): HtmlTagDescriptor => ({
            tag: "link",
            attrs: { rel: "preload", as: "style", crossorigin: true, href: `${base}${fileName}` },
            injectTo: "head",
          })),
        ];
      },
    },
    buildEnd(error) {
      boot = new Set();
      shared = new Set();
      bootRoot = undefined;
      if (error) return;
      const ids = [...this.getModuleIds()];
      bootRoot = ids.find((id) => normalize(id).endsWith(BOOT_ROOT));
      if (!bootRoot) {
        this.warn(`ade-boot-chunks: ${BOOT_ROOT} is not in the build; startup keeps automatic chunks.`);
        return;
      }
      const mock = staticClosure(this, ids.find((id) => normalize(id).endsWith(MOCK_ROOT)));
      for (const id of staticClosure(this, bootRoot)) {
        if (!isAppModule(id) || id === bootRoot) continue;
        (mock.has(id) ? shared : boot).add(id);
      }
    },
    generateBundle(_options, bundle) {
      const chunks = new Map<string, { imports: string[]; moduleIds: string[]; isEntry: boolean; facadeModuleId: string | null }>();
      for (const output of Object.values(bundle)) if (output.type === "chunk") chunks.set(output.fileName, output);
      const reachesBoot = (start: string): boolean => {
        const seen = new Set<string>();
        const stack = [start];
        while (stack.length > 0) {
          const fileName = stack.pop()!;
          if (seen.has(fileName)) continue;
          seen.add(fileName);
          const chunk = chunks.get(fileName);
          if (!chunk) continue;
          // The group chunk holds rendererBoot's own code; its facade only imports it.
          if (bootRoot && chunk.moduleIds.includes(bootRoot)) return true;
          stack.push(...chunk.imports);
        }
        return false;
      };
      const reachesHeavyLazyVendor = (start: string): string | null => {
        const seen = new Set<string>();
        const stack = [start];
        while (stack.length > 0) {
          const fileName = stack.pop()!;
          if (seen.has(fileName)) continue;
          seen.add(fileName);
          if (/(?:^|\/)vendor-(?:markdown|monaco|terminal)-/.test(fileName)) return fileName;
          const chunk = chunks.get(fileName);
          if (!chunk) continue;
          stack.push(...chunk.imports);
        }
        return null;
      };
      for (const [fileName, chunk] of chunks) {
        const facade = chunk.facadeModuleId ? normalize(chunk.facadeModuleId) : "";
        // The entry decides whether the mock loads; the boot chunk would run the app first.
        if (chunk.isEntry && reachesBoot(fileName)) {
          this.error(`ade-boot-chunks: the entry ${fileName} statically imports the boot chunk, so the app would start before main.tsx checks for the preload.`);
        }
        if (facade.endsWith(BOOT_ROOT)) {
          const leaked = reachesHeavyLazyVendor(fileName);
          if (leaked) {
            this.error(`ade-boot-chunks: startup ${fileName} statically imports heavy lazy vendor chunk ${leaked}. Keep markdown, monaco, and terminal out of desktop boot.`);
          }
        }
        if (facade.endsWith(POPUP_ROOT) && reachesBoot(fileName)) {
          this.error(`ade-boot-chunks: the quick prompt pop-up's ${fileName} imports rendererBoot, so the pop-up would start the whole app in its window.`);
        }
        if (facade.endsWith(MOCK_ROOT) && reachesBoot(fileName)) {
          this.warn(`ade-boot-chunks: ${fileName} imports the boot chunk, so the browser preview starts the app before its mock is in place.`);
        }
      }
    },
  };

  return {
    groups: [
      { name: (id) => (shared.has(id) ? "app-boot-shared" : null), priority: 2 },
      { name: (id) => (boot.has(id) ? "app-boot" : null), priority: 1 },
    ],
    plugin,
  };
}
