#!/usr/bin/env node
/**
 * Ratcheted test-hygiene check enforcing the mechanically checkable rules
 * from "Writing tests" (formerly copied across AGENTS.md, CLAUDE.md, and
 * .agents/skills/test/SKILL.md):
 *
 *   1. `no-source-file-read`: tests must not read source/config files
 *      (`.ts`, `.tsx`, `.swift`, `.css`, `.yml`) via readFileSync/readFile
 *      to assert on code text (change-detector tests).
 *   2. `no-over-mocked-test`: a test file must not have more `vi.mock(`
 *      declarations than `expect(` assertions.
 *
 * Existing counts are recorded in `scripts/test-hygiene-baseline.json` and may
 * only stay flat or decrease. Run `--update` to rewrite the baseline.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_ROOT = process.cwd();
const DEFAULT_BASELINE = path.join(DEFAULT_ROOT, "scripts", "test-hygiene-baseline.json");

const TEST_ROOTS = ["apps/desktop/src", "apps/ade-cli/src"];
const TEST_FILE_RE = /\.test\.tsx?$/;

// Matches readFileSync/readFile targeting a source/style/workflow file extension.
const SOURCE_READ_RE =
  /\b(?:readFileSync|readFile)\s*\([^)\n;]{0,240}?\.(?:ts|tsx|swift|css|ya?ml)\b/g;

export function analyzeTestSource(source) {
  const counts = {};
  const sourceReads = source.match(SOURCE_READ_RE)?.length ?? 0;
  if (sourceReads > 0) {
    counts["no-source-file-read"] = sourceReads;
  }

  const mockCount = (source.match(/\bvi\.mock\s*\(/g) ?? []).length;
  const expectCount = (source.match(/\bexpect\s*\(/g) ?? []).length;
  if (mockCount > 0 && mockCount > expectCount) {
    counts["no-over-mocked-test"] = 1;
  }

  return counts;
}

function listTestFiles(root) {
  const found = [];
  const walk = (relDir) => {
    const abs = path.join(root, relDir);
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const rel = `${relDir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "generated") continue;
        walk(rel);
      } else if (entry.isFile() && TEST_FILE_RE.test(entry.name)) {
        found.push(rel);
      }
    }
  };
  for (const dir of TEST_ROOTS) walk(dir);
  return found.sort();
}

export function scanTestHygiene(root = DEFAULT_ROOT) {
  const counts = {};
  for (const rel of listTestFiles(root)) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    const fileCounts = analyzeTestSource(src);
    if (Object.keys(fileCounts).length > 0) {
      counts[rel] = fileCounts;
    }
  }
  return counts;
}

export function compareHygieneCounts(baseline, current) {
  const grown = [];
  let dropped = 0;
  for (const [file, rules] of Object.entries(current)) {
    for (const [rule, after] of Object.entries(rules)) {
      const before = baseline[file]?.[rule] ?? 0;
      if (after > before) grown.push({ file, rule, before, after });
    }
  }
  for (const [file, rules] of Object.entries(baseline)) {
    for (const [rule, before] of Object.entries(rules)) {
      const after = current[file]?.[rule] ?? 0;
      if (after < before) dropped += before - after;
    }
  }
  grown.sort((a, b) => a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule));
  return { grown, dropped };
}

const isDirectRun = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isDirectRun) {
  const update = process.argv.includes("--update");
  const current = scanTestHygiene(DEFAULT_ROOT);
  if (update) {
    fs.writeFileSync(DEFAULT_BASELINE, `${JSON.stringify({ version: 1, files: current }, null, 2)}\n`, "utf8");
    const total = Object.values(current).reduce(
      (sum, r) => sum + Object.values(r).reduce((a, b) => a + b, 0),
      0,
    );
    console.log(`Updated ${path.relative(DEFAULT_ROOT, DEFAULT_BASELINE)} (${Object.keys(current).length} files, ${total} items).`);
    process.exit(0);
  }
  const baseline = JSON.parse(fs.readFileSync(DEFAULT_BASELINE, "utf8")).files ?? {};
  const { grown, dropped } = compareHygieneCounts(baseline, current);
  if (grown.length > 0) {
    console.error("Test hygiene ratchet failed (new change-detector or over-mocked tests):");
    for (const g of grown) {
      console.error(`- ${g.file} [${g.rule}]: ${g.before} -> ${g.after}`);
    }
    process.exit(1);
  }
  console.log(
    `Test hygiene ratchet passed${dropped > 0 ? ` (${dropped} fewer violation(s); run --update to tighten baseline)` : ""}.`,
  );
}
