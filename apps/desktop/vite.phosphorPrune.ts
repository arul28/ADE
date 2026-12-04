import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

const PRUNABLE_WEIGHTS = ["light", "thin"] as const;
type PrunableWeight = (typeof PRUNABLE_WEIGHTS)[number];

const PHOSPHOR_IMPORT_RE =
  /import\s*(?:type\s*)?\{([\s\S]*?)\}\s*from\s*["']@phosphor-icons\/react["']/g;
const PHOSPHOR_DEFS_RE = /\/node_modules\/@phosphor-icons\/react\/dist\/defs\/([^/]+)\.es\.js$/;
const PHOSPHOR_ICON_BASE_RE = /\/node_modules\/@phosphor-icons\/react\/dist\/lib\/IconBase\.es\.js$/;

export type KeptPhosphorWeights = {
  keepLight: Set<string>;
  keepThin: Set<string>;
  keepAllLight: boolean;
  keepAllThin: boolean;
};

function walkSourceFiles(dir: string, out: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "__tests__" || entry.name.startsWith(".")) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (
      entry.isFile()
      && /\.(ts|tsx)$/.test(entry.name)
      && !/\.test\.(ts|tsx)$/.test(entry.name)
      && !entry.name.endsWith(".d.ts")
    ) {
      out.push(full);
    }
  }
}

function extractImportedPhosphorDefs(source: string): string[] {
  const names: string[] = [];
  PHOSPHOR_IMPORT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PHOSPHOR_IMPORT_RE.exec(source)) !== null) {
    const specifiers = match[1].split(",");
    for (const raw of specifiers) {
      const cleaned = raw.trim().replace(/^type\s+/, "");
      if (!cleaned) continue;
      const original = cleaned.split(/\s+as\s+/)[0]?.trim();
      if (!original || !/^[A-Z][A-Za-z0-9]*$/.test(original)) continue;
      names.push(original);
      if (original.endsWith("Icon") && original.length > 4) {
        names.push(original.slice(0, -4));
      }
    }
  }
  return names;
}

/**
 * Scans renderer/shared sources for any `@phosphor-icons/react` usage that
 * asks for `light` or `thin` weights. Only icons imported in files referencing
 * those weights retain those SVG paths; every other icon keeps the four
 * everyday weights (`bold`, `duotone`, `fill`, `regular`).
 */
export function scanKeptPhosphorWeights(roots: readonly string[]): KeptPhosphorWeights {
  const keepLight = new Set<string>();
  const keepThin = new Set<string>();
  let keepAllLight = false;
  let keepAllThin = false;

  const files: string[] = [];
  for (const root of roots) walkSourceFiles(root, files);

  for (const file of files) {
    const source = fs.readFileSync(file, "utf8");
    const hasThinWeight = /weight[\s\S]{0,80}["']thin["']/.test(source);
    const hasLightWeight = /weight[\s\S]{0,80}["']light["']/.test(source);
    if (!hasThinWeight && !hasLightWeight) continue;

    if (source.includes("IconContext")) {
      if (hasThinWeight) keepAllThin = true;
      if (hasLightWeight) keepAllLight = true;
      continue;
    }

    if (!source.includes("@phosphor-icons/react")) continue;
    const imported = extractImportedPhosphorDefs(source);
    for (const name of imported) {
      if (hasThinWeight) keepThin.add(name);
      if (hasLightWeight) keepLight.add(name);
    }
  }

  return { keepLight, keepThin, keepAllLight, keepAllThin };
}

/**
 * Parses the top-level `[weight, element]` entries inside a Phosphor
 * `dist/defs/*.es.js` `new Map([ ... ])` literal and removes entries whose
 * weight key is in `dropWeights`. Returns `code` unchanged if the file does
 * not match the expected structure.
 */
export function prunePhosphorDefCode(
  code: string,
  dropWeights: ReadonlySet<PrunableWeight>,
): string {
  if (dropWeights.size === 0) return code;
  const mapMatch = /new\s+Map\s*\(\s*\[/.exec(code);
  if (!mapMatch) return code;
  const arrayStart = mapMatch.index + mapMatch[0].length - 1; // index of '['

  // Find matching ']' for the outer array using quote/comment-aware scan.
  let depth = 0;
  let arrayEnd = -1;
  let quote: string | null = null;
  let inLineComment = false;
  let inBlockComment = false;
  const entries: Array<{ start: number; end: number }> = [];
  let entryStart = -1;

  for (let i = arrayStart; i < code.length; i += 1) {
    const ch = code[i];
    const next = code[i + 1];
    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "\"" || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "[") {
      depth += 1;
      if (depth === 2) entryStart = i;
    } else if (ch === "]") {
      if (depth === 2 && entryStart >= 0) {
        entries.push({ start: entryStart, end: i + 1 });
        entryStart = -1;
      }
      depth -= 1;
      if (depth === 0) {
        arrayEnd = i;
        break;
      }
    }
  }

  if (arrayEnd < 0 || entries.length === 0) return code;

  const kept: string[] = [];
  let droppedAny = false;
  for (const entry of entries) {
    const slice = code.slice(entry.start, entry.end);
    const keyMatch = /^\[\s*["'](bold|duotone|fill|light|regular|thin)["']\s*,/.exec(slice);
    if (keyMatch && dropWeights.has(keyMatch[1] as PrunableWeight)) {
      droppedAny = true;
      continue;
    }
    kept.push(slice);
  }

  if (!droppedAny || kept.length === 0) return code;
  return `${code.slice(0, arrayStart)}[\n  ${kept.join(",\n  ")}\n]${code.slice(arrayEnd + 1)}`;
}

/**
 * Strips unused `light` and `thin` SVG path variants from
 * `@phosphor-icons/react/dist/defs/*.es.js` during production builds (~350 KB
 * across desktop and web) while preserving every icon weight referenced in
 * source and adding a `regular` fallback in `IconBase`.
 */
export function phosphorPrunePlugin(sourceRoots: readonly string[]): Plugin {
  let kept: KeptPhosphorWeights = {
    keepLight: new Set(),
    keepThin: new Set(),
    keepAllLight: false,
    keepAllThin: false,
  };

  return {
    name: "ade-phosphor-weight-prune",
    apply: "build",
    buildStart() {
      kept = scanKeptPhosphorWeights(sourceRoots);
    },
    transform(code, id) {
      const norm = id.replace(/\\/g, "/");
      if (PHOSPHOR_ICON_BASE_RE.test(norm)) {
        const target = "m.get(o != null ? o : f)";
        if (!code.includes(target)) return null;
        return {
          code: code.replace(target, `(m.get(o != null ? o : f) ?? m.get("regular") ?? m.values().next().value)`),
          map: null,
        };
      }
      const defMatch = PHOSPHOR_DEFS_RE.exec(norm);
      if (!defMatch) return null;
      const iconName = defMatch[1];
      const drop = new Set<PrunableWeight>();
      if (!kept.keepAllLight && !kept.keepLight.has(iconName)) drop.add("light");
      if (!kept.keepAllThin && !kept.keepThin.has(iconName)) drop.add("thin");
      if (drop.size === 0) return null;
      const next = prunePhosphorDefCode(code, drop);
      if (next === code) return null;
      return { code: next, map: null };
    },
  };
}
