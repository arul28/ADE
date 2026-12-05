#!/usr/bin/env node
/**
 * Mechanically enforces repository invariants previously documented only in
 * AGENTS.md / CLAUDE.md prose:
 *
 *   1. No sub-app self-install (`"ade": "file:..."` in apps/* or packages/*
 *      package.json, caused by running `npm --prefix apps/<app> install`).
 *   2. No committed implementation plans or known-gaps files (outside the
 *      shrinking legacy allowlist of code-referenced plan docs).
 *   3. Root agent instruction hygiene: CLAUDE.md must import `@AGENTS.md`
 *      rather than duplicating AGENTS.md sections, and root instruction files
 *      must stay within their byte budget.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_ROOT = process.cwd();

/**
 * Legacy docs/plans/*.md files still referenced by code comments/scripts.
 * Never add to this list; shrink it as references are retired.
 */
export const LEGACY_REFERENCED_PLANS = new Set([
  "docs/plans/android-emulator.md",
  "docs/plans/apple-device-env-contracts.md",
  "docs/plans/apple-device-env.md",
  "docs/plans/beta-track.md",
  "docs/plans/daex-notch.md",
]);

/** Max combined bytes for AGENTS.md + CLAUDE.md + GEMINI.md. */
export const ROOT_INSTRUCTIONS_BYTE_BUDGET = 2_500;

export function checkNoSubAppSelfInstall(root = DEFAULT_ROOT) {
  const errors = [];
  for (const top of ["apps", "packages"]) {
    const dir = path.join(root, top);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = path.join(dir, entry.name, "package.json");
      if (!fs.existsSync(pkgPath)) continue;
      let pkg;
      try {
        pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      } catch (err) {
        errors.push(`${top}/${entry.name}/package.json: invalid JSON (${err.message})`);
        continue;
      }
      for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
        const val = pkg[field]?.ade;
        if (typeof val === "string" && val.startsWith("file:")) {
          errors.push(
            `${top}/${entry.name}/package.json: "${field}.ade" points to "${val}". ` +
              `This comes from running \`npm --prefix ${top}/${entry.name} install\` from repo root. ` +
              `Use \`npm run install:apps\` or \`cd ${top}/${entry.name} && npm install\` instead.`,
          );
        }
      }
    }
  }
  return errors;
}

export function checkWorkArtifacts(root = DEFAULT_ROOT, trackedFiles = null) {
  const errors = [];
  const files = trackedFiles ?? listTrackedOrPresentPlanFiles(root);
  for (const rel of files) {
    if (rel.startsWith(".cursor/plans/")) {
      errors.push(`${rel}: committed Cursor plan file is forbidden; keep plans out of the repo.`);
    } else if (rel.startsWith("docs/plans/") && rel.endsWith(".md") && !LEGACY_REFERENCED_PLANS.has(rel)) {
      errors.push(`${rel}: committed plan under docs/plans/ is forbidden; track future work in Linear.`);
    } else if (rel.startsWith("docs/") && /(?:^|\/)known-gaps\.md$/i.test(rel)) {
      errors.push(`${rel}: committed known-gaps/TODO doc is forbidden; track gaps in Linear.`);
    }
  }
  return errors;
}

function listTrackedOrPresentPlanFiles(root) {
  const out = [];
  const walk = (relDir) => {
    const abs = path.join(root, relDir);
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        walk(rel);
      } else if (entry.isFile()) {
        out.push(rel);
      }
    }
  };
  walk("docs");
  walk(".cursor/plans");
  return out;
}

export function checkRootInstructions(root = DEFAULT_ROOT, { enforceBudget = true } = {}) {
  const errors = [];
  const agentsPath = path.join(root, "AGENTS.md");
  const claudePath = path.join(root, "CLAUDE.md");
  const geminiPath = path.join(root, "GEMINI.md");

  let totalBytes = 0;
  for (const [name, p] of [
    ["AGENTS.md", agentsPath],
    ["CLAUDE.md", claudePath],
    ["GEMINI.md", geminiPath],
  ]) {
    if (fs.existsSync(p)) {
      totalBytes += fs.statSync(p).size;
    } else if (name === "AGENTS.md") {
      errors.push("AGENTS.md is missing.");
    }
  }

  if (fs.existsSync(claudePath)) {
    const claude = fs.readFileSync(claudePath, "utf8");
    if (!/(?:^|\n)@AGENTS\.md(?:\s|$)/.test(claude)) {
      errors.push(
        "CLAUDE.md must import `@AGENTS.md` instead of copying AGENTS.md sections (Claude Code supports `@path` imports natively).",
      );
    }
    if (/Claude Code does not load `AGENTS\.md`/i.test(claude)) {
      errors.push("CLAUDE.md contains stale duplication boilerplate; use `@AGENTS.md` instead.");
    }
  }

  if (enforceBudget && totalBytes > ROOT_INSTRUCTIONS_BYTE_BUDGET) {
    errors.push(
      `Root agent instructions (AGENTS.md + CLAUDE.md + GEMINI.md) total ${totalBytes} bytes, exceeding the ${ROOT_INSTRUCTIONS_BYTE_BUDGET}-byte budget. Move enforceable rules into lints/tests rather than growing root prose.`,
    );
  }

  return errors;
}

export function runRepoInvariantsCheck(root = DEFAULT_ROOT, options = {}) {
  return [
    ...checkNoSubAppSelfInstall(root),
    ...checkWorkArtifacts(root, options.trackedFiles ?? null),
    ...checkRootInstructions(root, options),
  ];
}

const isDirectRun = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isDirectRun) {
  const enforceBudget = !process.argv.includes("--no-budget");
  // When run in a git checkout, check only tracked files for work-artifact bans
  // so local untracked scratch plans do not break local runs.
  let trackedFiles = null;
  try {
    const { execFileSync } = await import("node:child_process");
    trackedFiles = execFileSync("git", ["ls-files", "docs", ".cursor/plans"], {
      cwd: DEFAULT_ROOT,
      encoding: "utf8",
    })
      .split(/\r?\n/)
      .filter((rel) => Boolean(rel) && fs.existsSync(path.join(DEFAULT_ROOT, rel)));
  } catch {
    trackedFiles = null;
  }
  const errors = runRepoInvariantsCheck(DEFAULT_ROOT, { enforceBudget, trackedFiles });
  if (errors.length > 0) {
    console.error("Repository invariant check failed:");
    for (const err of errors) console.error(`- ${err}`);
    process.exit(1);
  }
  console.log("Repository invariant checks passed.");
}
