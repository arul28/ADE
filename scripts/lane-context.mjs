#!/usr/bin/env node
/**
 * Universal, zero-dependency lane context resolver for every agent harness
 * (Claude, Codex, Antigravity, Cursor, Droid, OpenCode, Pi, Gemini).
 *
 * Parses `.agents/skills/context/references/doc-map.md` (single source of
 * truth), matches either the current lane's changed/untracked files or
 * explicit keywords, and prints a concise ~10-line pointer to ONLY the
 * relevant docs and perf skills — instead of loading 100+ KB of baseline docs.
 *
 * Usage:
 *   node scripts/lane-context.mjs                 # auto-detect from git diff + status
 *   node scripts/lane-context.mjs prs lanes       # match explicit keywords
 *   node scripts/lane-context.mjs --check         # CI: verify all doc-map paths exist
 *   node scripts/lane-context.mjs --json          # machine-readable output
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_ROOT = process.cwd();
const DOC_MAP_REL = ".agents/skills/context/references/doc-map.md";

/** Parse markdown table rows from doc-map.md into structured matcher rules. */
export function parseDocMap(markdown) {
  const rules = [];
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("|") || !line.endsWith("|")) continue;
    const cells = line
      .slice(1, -1)
      .split("|")
      .map((c) => c.trim());
    if (cells.length < 2) continue;
    if (/^[-:\s]+$/.test(cells[0] ?? "") || /^Path pattern$/i.test(cells[0] ?? "")) continue;

    const patternCell = cells[0] ?? "";
    const docsCell = cells[1] ?? "";
    const perfCell = cells[2] ?? "";

    const pathTokens = [...patternCell.matchAll(/`([^`]+)`/g)]
      .map((m) => m[1])
      .filter((t) => t.includes("/") || t.endsWith(".ts") || t.endsWith(".tsx"));
    const kwMatch = /\(keywords:\s*([^)]+)\)/i.exec(patternCell);
    const keywords = kwMatch
      ? kwMatch[1]
          .split(/[,;]/)
          .map((k) => k.replace(/`/g, "").trim().toLowerCase())
          .filter(Boolean)
      : [];

    const docs = [...docsCell.matchAll(/`((?:docs\/|apps\/|packages\/)[^`]+\.md|WINDOWS_PORT\.md)`/g)].map(
      (m) => m[1],
    );
    const perfSkills = [...perfCell.matchAll(/`(ade-perf-[a-z-]+)`/g)].map((m) => m[1]);

    if (docs.length === 0 && perfSkills.length === 0) continue;
    rules.push({ pathTokens, keywords, docs, perfSkills, raw: patternCell });
  }
  return rules;
}

function globTokenMatches(token, filePath) {
  const clean = token.replace(/^\*\*\//, "").replace(/\/\*\*$/, "/").replace(/\*+$/, "");
  if (!clean || clean.includes("<")) return false;
  if (token.startsWith("**/")) {
    return filePath.includes(clean);
  }
  if (clean.endsWith("/")) {
    return filePath.startsWith(clean) || filePath.includes(`/${clean}`);
  }
  if (clean.includes("*")) {
    const escaped = clean
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*/g, ".*")
      .replace(/\*/g, "[^/]*");
    return new RegExp(`^${escaped}$`).test(filePath);
  }
  return filePath === clean || filePath.startsWith(`${clean}/`) || filePath.endsWith(`/${clean}`);
}

export function matchContext({ rules, changedFiles = [], queryKeywords = [] }) {
  const docs = new Set();
  const perfSkills = new Set();
  const normalizedQueries = queryKeywords.map((k) => k.toLowerCase().trim()).filter(Boolean);

  for (const rule of rules) {
    let matched = false;
    for (const file of changedFiles) {
      if (rule.pathTokens.some((tok) => globTokenMatches(tok, file))) {
        matched = true;
        break;
      }
    }
    if (!matched && normalizedQueries.length > 0) {
      const haystack = `${rule.raw} ${rule.docs.join(" ")} ${rule.keywords.join(" ")}`.toLowerCase();
      if (normalizedQueries.some((q) => haystack.includes(q))) {
        matched = true;
      }
    }
    if (matched) {
      for (const d of rule.docs) docs.add(d);
      for (const p of rule.perfSkills) perfSkills.add(p);
    }
  }

  return {
    docs: [...docs].sort(),
    perfSkills: [...perfSkills].sort(),
  };
}

export function validateDocMapPaths(root = DEFAULT_ROOT) {
  const mapPath = path.join(root, DOC_MAP_REL);
  if (!fs.existsSync(mapPath)) return [`Missing ${DOC_MAP_REL}`];
  const rules = parseDocMap(fs.readFileSync(mapPath, "utf8"));
  const errors = [];
  const checked = new Set();
  for (const rule of rules) {
    for (const doc of rule.docs) {
      if (doc.includes("<") || checked.has(doc)) continue;
      checked.add(doc);
      if (!fs.existsSync(path.join(root, doc))) {
        errors.push(`${DOC_MAP_REL}: referenced doc does not exist: ${doc}`);
      }
    }
    for (const skill of rule.perfSkills) {
      const skillFile = `.agents/skills/${skill}/SKILL.md`;
      if (checked.has(skillFile)) continue;
      checked.add(skillFile);
      if (!fs.existsSync(path.join(root, skillFile))) {
        errors.push(`${DOC_MAP_REL}: referenced perf skill does not exist: ${skillFile}`);
      }
    }
  }
  return errors;
}

function gitLines(root, args) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function detectLaneState(root) {
  const branch = gitLines(root, ["branch", "--show-current"])[0] ?? "(detached)";
  const diffMain = gitLines(root, ["diff", "main", "--name-only"]);
  const statusLines = gitLines(root, ["status", "--porcelain"]);
  const statusFiles = statusLines
    .map((line) => line.slice(3).replace(/^.* -> /, "").trim())
    .filter(Boolean);
  const changedFiles = [...new Set([...diffMain, ...statusFiles])].sort();
  const commits = gitLines(root, ["log", "main..HEAD", "--oneline"]).slice(0, 8);
  return { branch, changedFiles, commits };
}

const isDirectRun = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isDirectRun) {
  const args = process.argv.slice(2);
  if (args.includes("--check")) {
    const errors = validateDocMapPaths(DEFAULT_ROOT);
    if (errors.length > 0) {
      console.error("doc-map validation failed:");
      for (const e of errors) console.error(`- ${e}`);
      process.exit(1);
    }
    console.log("doc-map paths validated.");
    process.exit(0);
  }

  const asJson = args.includes("--json");
  const queryKeywords = args.filter((a) => !a.startsWith("--"));
  const rules = parseDocMap(fs.readFileSync(path.join(DEFAULT_ROOT, DOC_MAP_REL), "utf8"));
  const lane = detectLaneState(DEFAULT_ROOT);
  const matched = matchContext({
    rules,
    changedFiles: queryKeywords.length > 0 ? [] : lane.changedFiles,
    queryKeywords,
  });

  if (asJson) {
    console.log(JSON.stringify({ ...lane, ...matched }, null, 2));
    process.exit(0);
  }

  console.log(`Branch: ${lane.branch} | Changed files: ${lane.changedFiles.length}`);
  if (lane.commits.length > 0) {
    console.log(`Commits vs main: ${lane.commits.join(" ; ")}`);
  } else if (lane.changedFiles.length === 0) {
    console.log("In-flight: Fresh lane (no diff vs main). Pass keywords, e.g. `node scripts/lane-context.mjs prs`.");
  }
  console.log(`Relevant docs (${matched.docs.length}): ${matched.docs.length ? matched.docs.join(", ") : "none matched"}`);
  console.log(`Perf skills: ${matched.perfSkills.length ? matched.perfSkills.join(", ") : "none"}`);
  console.log("Enforced automatically by CI: `npm --prefix apps/desktop run lint:ci`, `node scripts/check-repo-invariants.mjs`, `node scripts/check-test-hygiene.mjs`.");
}
