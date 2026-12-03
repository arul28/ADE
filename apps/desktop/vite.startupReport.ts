import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

/*
 * Writes which modules the page loads at startup, how big each one is, and the
 * imports that bring it in. `scripts/check-webclient-entry.mjs` prints the
 * largest when startup is over its limit, so the failure names what to load
 * later. The file stays beside the output directory and is never deployed.
 */

const MAX_MODULES = 15;
const normalize = (id: string): string => id.replace(/\\/g, "/");
const isPackage = (id: string): boolean => id.startsWith("\0") || normalize(id).includes("/node_modules/");

export function startupReport(options: { entryHtml: string; reportFile: string; repoRoot: string }): Plugin {
  const readable = (id: string): string => normalize(path.relative(options.repoRoot, id));
  return {
    name: "ade-startup-report",
    apply: "build",
    generateBundle(_options, bundle) {
      const chunks = new Map(Object.values(bundle).flatMap((output) => (output.type === "chunk" ? [[output.fileName, output] as const] : [])));
      const entry = [...chunks.values()].find((chunk) => (
        chunk.isEntry && chunk.facadeModuleId != null && normalize(chunk.facadeModuleId) === normalize(options.entryHtml)
      ));
      if (!entry) return;

      // The entry chunk and every chunk it imports, which is what index.html preloads.
      const startup = new Set([entry.fileName]);
      for (const fileName of startup) for (const imported of chunks.get(fileName)?.imports ?? []) startup.add(imported);

      // The shortest chain of imports from the page to each module.
      const importer = new Map<string, string | null>([[entry.facadeModuleId!, null]]);
      for (const id of importer.keys()) {
        for (const imported of this.getModuleInfo(id)?.importedIds ?? []) if (!importer.has(imported)) importer.set(imported, id);
      }
      const importedBy = (id: string): string[] => {
        const chain: string[] = [];
        for (let next = importer.get(id); next && next !== entry.facadeModuleId; next = importer.get(next)) chain.push(readable(next));
        return chain;
      };

      const modules = [...startup].flatMap((fileName) => {
        const chunk = chunks.get(fileName);
        if (!chunk) return [];
        // Module lengths are from before minification; scale them to the file's real size.
        const rendered = Object.values(chunk.modules).reduce((total, module) => total + module.renderedLength, 0);
        const scale = rendered > 0 ? Buffer.byteLength(chunk.code) / rendered : 0;
        return Object.entries(chunk.modules).map(([id, module]) => ({ id, bytes: Math.round(module.renderedLength * scale) }));
      });
      const largest = modules
        .filter(({ id }) => !isPackage(id))
        .sort((a, b) => b.bytes - a.bytes)
        .slice(0, MAX_MODULES)
        .map(({ id, bytes }) => ({ module: readable(id), bytes, importedBy: importedBy(id) }));
      fs.mkdirSync(path.dirname(options.reportFile), { recursive: true });
      fs.writeFileSync(options.reportFile, `${JSON.stringify(largest, null, 2)}\n`);
    },
  };
}
