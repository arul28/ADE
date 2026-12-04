import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

/*
 * Writes which modules and packages the page loads at startup, how big each one
 * is, and the imports that bring it in. `scripts/check-webclient-entry.mjs` prints the
 * largest when startup is over its limit, so the failure names what to load
 * later. The file stays beside the output directory and is never deployed.
 */

const MAX_ROWS = 15;
const normalize = (id: string): string => id.replace(/\\/g, "/");
/** The npm package a module is in, or null for the app's own modules. */
const packageOf = (id: string): string | null => /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(normalize(id))?.[1] ?? null;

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
      const page = entry?.facadeModuleId;
      if (!entry || !page) return;

      // The entry chunk and every chunk it imports, which is what index.html preloads.
      const startup = new Set([entry.fileName]);
      for (const fileName of startup) for (const imported of chunks.get(fileName)?.imports ?? []) startup.add(imported);

      // The shortest chain of imports from the page to each module.
      const importer = new Map<string, string | null>([[page, null]]);
      for (const id of importer.keys()) {
        for (const imported of this.getModuleInfo(id)?.importedIds ?? []) if (!importer.has(imported)) importer.set(imported, id);
      }
      const importedBy = (id: string): string[] => {
        const chain: string[] = [];
        for (let next = importer.get(id); next && next !== page; next = importer.get(next)) {
          if (!packageOf(next)) chain.push(readable(next));
        }
        return chain;
      };

      // An app module is a row of its own; a package's modules share one.
      const rows = new Map<string, { module: string; bytes: number; importedBy: string[] }>();
      for (const fileName of startup) {
        const chunk = chunks.get(fileName);
        if (!chunk) continue;
        // Module lengths are from before minification; scale them to the file's real size.
        const rendered = Object.values(chunk.modules).reduce((total, module) => total + module.renderedLength, 0);
        const scale = rendered > 0 ? Buffer.byteLength(chunk.code) / rendered : 0;
        for (const [id, module] of Object.entries(chunk.modules)) {
          if (id.startsWith("\0")) continue;
          const name = packageOf(id) ?? readable(id);
          const row = rows.get(name) ?? { module: name, bytes: 0, importedBy: importedBy(id) };
          row.bytes += Math.round(module.renderedLength * scale);
          rows.set(name, row);
        }
      }
      const largest = [...rows.values()].sort((a, b) => b.bytes - a.bytes).slice(0, MAX_ROWS);
      fs.mkdirSync(path.dirname(options.reportFile), { recursive: true });
      fs.writeFileSync(options.reportFile, `${JSON.stringify(largest, null, 2)}\n`);
    },
  };
}
